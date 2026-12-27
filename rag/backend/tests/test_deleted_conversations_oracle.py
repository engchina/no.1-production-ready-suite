"""削除した会話が、本人・管理者のどの操作からも消え、記録として残ることを実 Oracle で確かめる。

決定 D-7300（docs/decisions/D-7300-deleted-conversations-keep-records.md）を確かめる。会話の API は
OpenAPI から全部集めるので、会話の ID を受け取る API を足すと、ここでも確かめる。
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from pr_system_settings.chat_attachments import ChatAttachmentService
from pr_system_settings.chat_attachments.store import OracleChatAttachmentStore

from app.clients import oracle as oracle_module
from app.clients.oracle import OracleClient, StoredMessage
from app.main import app
from app.rag.chat_attachments import set_chat_attachment_service
from tests import test_personal_documents_oracle as personal
from tests.test_personal_documents_oracle import (
    World,
    _Chat,
    _delete_answer_record,
    _feedback,
    _promoted,
    _system_access,
    client,
)

pytestmark = pytest.mark.usefixtures("oracle_db")

world = personal.world  # 同じ fixture を使う

_BODIES: dict[str, dict[str, Any]] = {
    "PATCH /api/chat/conversations/{conversation_id}": {"title": "変更後"},
    "POST /api/chat/conversations/{conversation_id}/messages/stream": {"content": "続き"},
    "POST /api/chat-shares/{conversation_id}/users": {
        "user_uuids": ["00000000-0000-4000-8000-000000000001"],
        "turn_id": "合成",
    },
    "POST /api/chat-shares/{conversation_id}/refresh": {"turn_id": "合成"},
}
# 必須の query。会話のダウンロード（D-7302）は形式、共有の相手の候補（D-7303）は検索の語。
_PARAMS = {"export": {"format": "docx"}, "candidates": {"keyword": "合成"}}


def _rows(statement: str, **binds: Any) -> list[tuple[Any, ...]]:
    def operation(connection: Any) -> list[tuple[Any, ...]]:
        with connection.cursor() as cursor:
            cursor.execute(statement, binds)
            return [tuple(row) for row in cursor.fetchall()]

    return asyncio.run(OracleClient()._run_transaction(operation))


def _write(statement: str, **binds: Any) -> None:
    def operation(connection: Any) -> None:
        with connection.cursor() as cursor:
            cursor.execute(statement, binds)

    asyncio.run(OracleClient()._run_transaction(operation))


def _saved(conversation_id: str) -> tuple[int, int]:
    """DB に残っている（会話, メッセージ）の行数。"""
    [(conversations, messages)] = _rows(
        "SELECT (SELECT COUNT(*) FROM rag_conversations WHERE conversation_id = :id), "
        "(SELECT COUNT(*) FROM rag_messages WHERE conversation_id = :id) FROM dual",
        id=conversation_id,
    )
    return conversations, messages


@pytest.fixture
def attachments(world: World) -> Iterator[ChatAttachmentService]:
    @contextmanager
    def connect() -> Iterator[Any]:
        connection: Any = OracleClient().acquire_connection()
        try:
            yield connection
        finally:
            connection.close()

    service = ChatAttachmentService(
        OracleChatAttachmentStore(connect), product="rag", settings=lambda: SimpleNamespace()
    )
    set_chat_attachment_service(service)
    yield service
    set_chat_attachment_service(None)


def test_deleted_conversation_is_not_found_by_owner_and_admin(
    world: World,
    attachments: ChatAttachmentService,
) -> None:
    """D-7300: 一覧・件数・取得・続き・分岐・名前・添付・評価のどれも 404 か 0 件。行は残る。"""
    chat = _Chat(world)
    _shown, trace, answer = chat.ask()
    chat.ask(include_personal_documents=False)
    conversation_id = chat.path.rsplit("/", 1)[1]
    question = client.get(chat.path, headers=chat.headers).json()["data"]["messages"][0]
    voted = _feedback(world, trace, source_surface="chat", message_id=answer)
    owner: Any = SimpleNamespace(user_uuid=world.uuids["owner"], is_system_admin=False)
    attachment = asyncio.run(
        attachments.upload(owner, file_name="note.md", data=b"# note")
    ).attachment_id
    attachments.attach_to_conversation(
        owner,
        [attachment],
        conversation_id=conversation_id,
        owner_user_uuid=owner.user_uuid,
    )
    assert _saved(conversation_id) == (1, 4)

    assert client.delete(chat.path, headers=chat.headers).status_code == 200

    # 会話とメッセージは残り、添付の行（内容を含む）は消える。
    assert _saved(conversation_id) == (1, 4)
    count = "SELECT COUNT(*) FROM PLATFORM_CHAT_ATTACHMENTS WHERE ATTACHMENT_ID = :id"
    assert _rows(count, id=attachment) == [(0,)]

    operations = [
        (f"{method.upper()} {path}")
        for path, methods in app.openapi()["paths"].items()
        if "{conversation_id}" in path
        for method in methods
    ]
    assert len(operations) >= 10
    for who in ("owner", "admin"):
        headers = world.headers[who]
        for operation in operations:
            method, path = operation.split(" ", 1)
            for name, value in (
                ("conversation_id", conversation_id),
                ("assistant_message_id", answer),
                ("message_id", question["message_id"]),
                ("span_id", "a" * 16),
                ("slot", "input"),
                ("user_uuid", world.uuids["other"]),
            ):
                path = path.replace(f"{{{name}}}", value)
            body = _BODIES.get(operation, {"message_id": question["message_id"]})
            response = client.request(
                method,
                path,
                headers=headers,
                json=None if method == "GET" else body,
                params=_PARAMS.get(path.rsplit("/", 1)[-1]),
            )
            assert response.status_code == 404, (who, operation, response.text)
        for params in ({}, {"search_answer_profile_id": world.profile}):
            listed = client.get("/api/chat/conversations", headers=headers, params=params)
            assert listed.status_code == 200, listed.text
            assert conversation_id not in listed.text
        assert listed.json()["data"]["total"] == 0
        found = client.get(
            "/api/chat-attachments", headers=headers, params={"conversation_id": conversation_id}
        )
        assert found.status_code == 404, found.text
        # 評価（メッセージ ID の無い送信・RAG 検索と偽った送信も）。
        for values in (
            {"source_surface": "chat", "message_id": answer},
            {"source_surface": "chat"},
            {
                "source_surface": "search",
                "content_snapshot": {"question": "合成の質問", "answer": "合成の回答"},
            },
        ):
            sent = client.post(
                "/api/feedback",
                headers=headers,
                json={
                    "trace_id": trace,
                    "search_answer_profile_id": world.profile,
                    "target_type": "answer",
                    "rating": "helpful",
                    **values,
                },
            )
            assert sent.status_code == 404, (who, values, sent.text)
        # 前に送った評価は残り、「会話を開く」の先だけが無くなる。
        saved = client.get(f"/api/feedback/{voted}", headers=headers)
        assert saved.status_code == 200, saved.text
        assert saved.json()["data"]["conversation_id"] is None
        dashboard = client.get("/api/feedback", headers=headers, params={"limit": 100})
        [item] = [
            row for row in dashboard.json()["data"]["items"]["items"] if row["trace_id"] == trace
        ]
        assert item["conversation_id"] is None
        # 実行履歴には残り、会話の持ち主は出ない（画面は本人に「会話を開く」を出さない）。
        run = client.get(f"/api/history/runs/{trace}", headers=headers)
        assert run.status_code == 200, run.text
        assert run.json()["data"]["owned_by_me"] is None

    # 個人用の資料を使った会話の判定（D-7274）は、削除の後も・回答の記録が消えた後も変わらない。
    assert not chat.readable_by("other", trace)
    _delete_answer_record(trace)
    assert not _promoted(world, voted)


def test_deleted_conversations_are_purged_by_the_retention_days(world: World) -> None:
    """D-7300: 削除してから保存期間を過ぎた会話だけを消す。削除していない会話は古くても消さない。"""
    old, recent, alive = (_Chat(world) for _ in range(3))
    ids = [chat.path.rsplit("/", 1)[1] for chat in (old, recent, alive)]
    for chat in (old, recent, alive):
        chat.ask(include_personal_documents=False)
    for chat in (old, recent):
        assert client.delete(chat.path, headers=chat.headers).status_code == 200
    # 会話はどれも古い。日数は削除した時刻から数える。
    for conversation_id in ids:
        _write(
            "UPDATE rag_conversations SET created_at = SYSTIMESTAMP - NUMTODSINTERVAL(36502, 'DAY')"
            ", updated_at = SYSTIMESTAMP - NUMTODSINTERVAL(36502, 'DAY') "
            "WHERE conversation_id = :id",
            id=conversation_id,
        )
    _write(
        "UPDATE rag_conversations SET deleted_at = SYSTIMESTAMP - NUMTODSINTERVAL(36501, 'DAY') "
        "WHERE conversation_id = :id",
        id=ids[0],
    )
    assert asyncio.run(OracleClient().purge_deleted_conversations(0)) == 0
    assert _saved(ids[0]) == (1, 2)
    assert asyncio.run(OracleClient().purge_deleted_conversations(36500)) == 1
    assert [_saved(conversation_id) for conversation_id in ids] == [(0, 0), (1, 2), (1, 2)]


def test_message_is_not_added_when_the_conversation_is_deleted_meanwhile(
    world: World,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-7300: 会話を確かめた後・書く前に削除されても、メッセージを足さない。"""
    chat = _Chat(world)
    conversation_id = chat.path.rsplit("/", 1)[1]
    assert client.delete(chat.path, headers=chat.headers).status_code == 200
    monkeypatch.setattr(oracle_module, "_select_conversation", lambda *_: object())
    message = StoredMessage(
        id=f"late-{world.token}",
        conversation_id=conversation_id,
        role="USER",
        content="合成の質問",
        created_at=datetime.now(UTC),
    )
    with _system_access(), pytest.raises(KeyError):
        asyncio.run(OracleClient().append_message(message))
    assert _saved(conversation_id) == (1, 0)


def test_deleting_a_shared_conversation_ends_the_sharing(world: World) -> None:
    """D-7303: 選んだ人だけが共有した時点まで読め、削除すると共有も消える。"""
    chat = _Chat(world)
    _shown, _trace, answer = chat.ask(include_personal_documents=False)
    conversation_id = chat.path.rsplit("/", 1)[1]
    viewer, reader = world.uuids["other"], world.headers["other"]
    share, shared = f"/api/chat-shares/{conversation_id}", f"/api/shared-chats/{conversation_id}"

    def listed() -> list[str]:
        rows = client.get("/api/shared-chats", headers=reader).json()["data"]["items"]
        return [row["conversation_id"] for row in rows]

    assert client.get(shared, headers=reader).status_code == 404
    question = client.get(chat.path, headers=chat.headers).json()["data"]["messages"][0]
    body = {"user_uuids": [viewer], "turn_id": question["message_id"]}
    added = client.post(f"{share}/users", headers=chat.headers, json=body)
    assert added.status_code == 200, added.text
    chat.ask(include_personal_documents=False)

    opened = client.get(shared, headers=reader)
    assert opened.status_code == 200, opened.text
    assert [item["message_id"] for item in opened.json()["data"]["messages"]] == [
        question["message_id"],
        answer,
    ]
    assert conversation_id in listed()
    shares = world.auth.service.chat_shares
    assert shares.get(conversation_id) is not None
    # 共有された人に、もとの会話の API は開かない。
    assert client.get(chat.path, headers=reader).status_code == 404

    assert client.delete(chat.path, headers=chat.headers).status_code == 200
    assert client.get(shared, headers=reader).status_code == 404
    assert conversation_id not in listed()
    assert shares.get(conversation_id) is None


def test_a_conversation_with_personal_documents_cannot_be_shared(world: World) -> None:
    """D-7303: 個人用の資料を使った会話は、別の分岐で使っただけでも共有できない。"""
    chat = _Chat(world)
    chat.ask()
    chat.ask(include_personal_documents=False, parent_message_id="root")
    question = client.get(chat.path, headers=chat.headers).json()["data"]["messages"][0]
    refused = client.post(
        f"/api/chat-shares/{chat.path.rsplit('/', 1)[1]}/users",
        headers=chat.headers,
        json={"user_uuids": [world.uuids["other"]], "turn_id": question["message_id"]},
    )
    assert refused.status_code == 409, refused.text
