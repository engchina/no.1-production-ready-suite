"""RAG チャットの会話の検索を実 Oracle で確かめる（#7301）。

本人の会話だけを、会話名・質問・回答の語で探す。system_admin も本人の会話だけ（決定 D-3244）、
削除した会話は出さない（決定 D-7300）。
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest

from tests import test_personal_documents_oracle as personal
from tests.test_deleted_conversations_oracle import _write
from tests.test_personal_documents_oracle import World, _Chat, client

pytestmark = pytest.mark.usefixtures("oracle_db")

world = personal.world  # 同じ fixture を使う


def _message(
    chat: _Chat,
    content: str,
    *,
    role: str = "USER",
    status: str = "COMPLETE",
    parent: str | None = None,
    minutes: int = 0,
) -> str:
    message_id = uuid4().hex
    _write(
        "INSERT INTO rag_messages (message_id, conversation_id, role, content, status, "
        "parent_message_id, reply_to_message_id, created_at) VALUES (:id, :conversation, :role, "
        ":content, :status, :parent, :reply, :at)",
        id=message_id,
        conversation=chat.path.rsplit("/", 1)[1],
        role=role,
        content=content,
        status=status,
        parent=parent if role == "USER" else None,
        reply=parent if role == "ASSISTANT" else None,
        at=datetime.now(UTC) + timedelta(minutes=minutes),
    )
    return message_id


def _search(world: World, query: str, who: str = "owner", **params: Any) -> dict[str, Any]:
    response = client.post(
        "/api/chat/conversations/search",
        headers=world.headers[who],
        params=params,
        json={"query": query},
    )
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


def _ids(page: dict[str, Any]) -> list[str]:
    return [item["id"] for item in page["items"]]


def test_finds_title_question_and_answer_with_symbols_as_characters(world: World) -> None:
    word = f"Kw{world.token}"
    titled, asked, answered = (_Chat(world) for _ in range(3))
    renamed = client.patch(titled.path, headers=titled.headers, json={"title": f"{word} の相談"})
    assert renamed.status_code == 200
    question = _message(asked, f"前置き\n\n**{word.upper()}** は 50%_差\\a か")
    _message(answered, "ほかの話")
    reply = _message(
        answered, "あ" * 5000 + f"{word}です", role="ASSISTANT", parent=question, minutes=1
    )
    page = _search(world, word.lower())
    found = {item["id"]: item["match"] for item in page["items"]}
    ids = [chat.path.rsplit("/", 1)[1] for chat in (titled, asked, answered)]
    assert set(found) == set(ids) and page["total"] == 3
    assert found[ids[0]] == {
        "title_ranges": [[0, len(word)]],
        "excerpt": "",
        "excerpt_ranges": [],
        "item_id": None,
    }
    assert (found[ids[1]]["item_id"], found[ids[1]]["excerpt"]) == (
        question,
        f"前置き {word.upper()} は 50%_差\\a か",
    )
    assert found[ids[2]]["item_id"] == reply
    # 記号はただの文字（`%` `_` を任意の文字にしない）。
    for symbols, expected in (("50%_差\\a", [ids[1]]), ("5_%_差", []), ("0%差", [])):
        assert _ids(_search(world, symbols)) == expected
    # 新しい順の 1 件ずつのページ。最後より後のページも件数を返す。
    pages = [_search(world, word, limit=1, offset=offset) for offset in range(4)]
    assert [len(item["items"]) for item in pages] == [1, 1, 1, 0]
    assert sorted(_ids(pages[0]) + _ids(pages[1]) + _ids(pages[2])) == sorted(ids)
    assert {item["total"] for item in pages} == {3}


def test_other_users_and_deleted_conversations_are_not_found(world: World) -> None:
    word = f"kw{world.token}"
    chat = _Chat(world)
    _message(chat, f"{word} を調べる")
    conversation_id = chat.path.rsplit("/", 1)[1]
    assert _ids(_search(world, word)) == [conversation_id]
    assert client.get(chat.path, headers=world.headers["admin"]).status_code == 200
    for who in ("other", "admin"):
        assert _search(world, word, who)["total"] == 0
    assert _search(world, word, search_answer_profile_id="another-profile")["total"] == 0
    # 期間の外の会話も見つかり、開ける。
    _write(
        "UPDATE rag_conversations SET updated_at = :at WHERE conversation_id = :id",
        at=datetime.now(UTC) - timedelta(days=400),
        id=conversation_id,
    )
    listed = client.get("/api/chat/conversations", headers=chat.headers).json()["data"]
    assert conversation_id not in _ids(listed)
    assert _ids(_search(world, word)) == [conversation_id]
    assert client.get(chat.path, headers=chat.headers).status_code == 200
    assert client.delete(chat.path, headers=chat.headers).status_code == 200
    assert _search(world, word)["total"] == 0


def test_only_shown_questions_and_answers_are_searched(world: World) -> None:
    """止めた質問の保存用の文・作成中・失敗・停止の回答・システムの文は探さない。"""
    word = f"kw{world.token}"
    chat = _Chat(world)
    for role, status in (
        ("USER", "ERROR"),
        ("ASSISTANT", "STREAMING"),
        ("ASSISTANT", "ERROR"),
        ("ASSISTANT", "CANCELLED"),
        ("SYSTEM", "COMPLETE"),
    ):
        _message(chat, f"{word} {role} {status}", role=role, status=status)
    assert _search(world, word)["total"] == 0


def test_match_opens_the_branch_that_has_the_word(world: World) -> None:
    """最後に使った分岐に無い語でも見つかり、`item_id` でその分岐が開く。"""
    word = f"kw{world.token}"
    chat = _Chat(world)
    first = _message(chat, f"{word} の質問", parent="root")
    second = _message(chat, "直した質問", parent="root", minutes=1)
    shown = client.get(chat.path, headers=chat.headers).json()["data"]["messages"]
    assert [item["message_id"] for item in shown] == [second]
    [found] = _search(world, word)["items"]
    assert found["match"]["item_id"] == first
    opened = client.get(
        chat.path, headers=chat.headers, params={"message_id": found["match"]["item_id"]}
    ).json()["data"]["messages"]
    assert [item["message_id"] for item in opened] == [first]
