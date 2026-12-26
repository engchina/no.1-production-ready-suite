"""RAG チャットの質問のやり直しと分岐（#7236）。

決定 D-7236（docs/decisions/D-7236-chat-question-retry-branches.md）を確かめる。
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi import HTTPException
from pr_system_settings.auth.visibility import OTHERS_CONTENT_FORBIDDEN_MESSAGE
from pytest import MonkeyPatch

from app.api.routes import chat as chat_route
from app.api.routes import search as search_route
from app.clients.oracle import StoredMessage
from app.config import get_settings
from app.main import app
from app.security.service import set_security_service
from tests.security_support import ProductionAuth, enable_production_auth, login_configured_admin
from tests.support import AsgiTestClient
from tests.test_chat_api import (
    FakeChatOracle,
    _chat_conversation,
    _doc,
    _FakePipeline,
    _stub_stream,
)
from tests.test_chat_visibility import OwnedChatOracle, _user

client = AsgiTestClient(app)
PATH = "/api/chat/conversations/conv-b"


class _Recorder(_FakePipeline):
    """回答の生成に渡した履歴と添付を残す。"""

    calls: list[tuple[list[str], set[str]]] = []
    personal: list[bool] = []

    def __init__(self, *args: object, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._attachments = set(kwargs["attachment_ids"])
        _Recorder.personal.append(kwargs["history_used_personal_documents"])

    async def run(self, *args: Any, **kwargs: Any) -> Any:
        questions = [turn.content for turn in kwargs["history"] if turn.role == "USER"]
        _Recorder.calls.append((questions, self._attachments))
        # 基底の代役の run には型の注記が無い。
        base: Any = super()
        return await base.run(*args, **kwargs)


@pytest.fixture
def fake(monkeypatch: MonkeyPatch) -> FakeChatOracle:
    oracle = FakeChatOracle()
    _chat_conversation(oracle, "conv-b")
    _stub_stream(monkeypatch, oracle, ["m1"])
    monkeypatch.setattr(chat_route, "RagPipeline", _Recorder)
    monkeypatch.setattr(get_settings(), "rag_history_rewrite_enabled", False)
    monkeypatch.setattr(_Recorder, "calls", [])
    monkeypatch.setattr(_Recorder, "personal", [])
    return oracle


def _send(content: str, parent: str | None = None, **extra: Any) -> list[str]:
    """送信し、AI に渡した前の質問を返す。"""
    body = {"content": content, **({"parent_message_id": parent} if parent else {}), **extra}
    response = client.post(f"{PATH}/messages/stream", json=body)
    assert response.status_code == 200 and "event: all_done" in response.text, response.text
    return _Recorder.calls[-1][0]


def _detail(**params: str) -> dict[str, Any]:
    response = client.get(PATH, params=params)
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


def _questions(detail: dict[str, Any]) -> list[str]:
    return [item["content"] for item in detail["messages"] if item["role"] == "USER"]


def _id(fake: FakeChatOracle, content: str) -> str:
    return next(item.id for item in fake.messages["conv-b"] if item.content == content)


def test_retry_uses_only_the_turns_before_the_question(fake: FakeChatOracle) -> None:
    """3 往復の 1 つ目からやり直すと 2・3 つ目が文脈に入らず、元の分岐は戻って続けられる。"""
    _send("質問 1")
    _send("質問 2")
    assert _send("質問 3") == ["質問 1", "質問 2"]

    assert _send("質問 1 の直し", "root") == []
    retried = _detail()
    assert _questions(retried) == ["質問 1 の直し"]
    assert retried["messages"][0]["previous_branch_id"] == _id(fake, "質問 1")
    # 親を省いた続き（前の画面・ほかのクライアント）は、最後に使った分岐に付く。
    assert _send("直しの続き") == ["質問 1 の直し"]

    # 元の分岐へ戻す。その分岐の末端まで開き、開き直しても残る。
    selected = client.post(f"{PATH}/branch", json={"message_id": _id(fake, "質問 1")})
    assert selected.status_code == 200, selected.text
    assert _questions(selected.json()["data"]) == ["質問 1", "質問 2", "質問 3"]
    assert _questions(_detail()) == ["質問 1", "質問 2", "質問 3"]
    assert _send("質問 4") == ["質問 1", "質問 2", "質問 3"]
    # 途中のやり直しは、その前の往復だけを使う。
    assert _send("質問 2 の直し", _id(fake, "質問 1")) == ["質問 1"]


def test_existing_conversation_is_read_as_one_line_and_can_be_retried(fake: FakeChatOracle) -> None:
    """親を持たない前の会話は 1 本の並びとして読み、途中からやり直せる。"""
    for index in range(1, 4):
        question = f"q{index}"
        for role, message_id, reply in (
            ("USER", question, None),
            ("ASSISTANT", f"a{index}", question),
        ):
            fake.messages["conv-b"].append(
                StoredMessage(
                    id=message_id,
                    conversation_id="conv-b",
                    role=role,
                    content=message_id,
                    reply_to_message_id=reply,
                    created_at=datetime(2026, 1, index, tzinfo=UTC),
                )
            )
    fake.excluded_documents["conv-b"] = {"A": "合成 A.md"}

    before = _detail()
    assert _questions(before) == ["q1", "q2", "q3"]
    assert before["excluded_documents"] == [_doc("A")]
    assert _send("q2 の直し", "q1") == ["q1"]
    assert _questions(_detail()) == ["q1", "q2 の直し"]


def test_answer_without_a_question_stays_visible(fake: FakeChatOracle) -> None:
    """前に質問が無い回答だけの会話も、空にせず回答を出す。"""
    fake.messages["conv-b"].append(
        StoredMessage("a0", "conv-b", "ASSISTANT", "回答だけ", created_at=datetime.now(UTC))
    )
    assert [item["content"] for item in _detail()["messages"]] == ["回答だけ"]


def test_turns_added_by_the_previous_version_are_not_hidden(fake: FakeChatOracle) -> None:
    """前の版に戻していた間の往復（親も最後の分岐も書かない）を、会話から隠さない。"""
    _send("質問 1")
    _send("質問 1 の直し", "root")
    fake.messages["conv-b"].append(
        StoredMessage("old", "conv-b", "USER", "前の版の質問", created_at=datetime.now(UTC))
    )
    assert _questions(_detail()) == ["質問 1 の直し", "前の版の質問"]
    assert _send("続き") == ["質問 1 の直し", "前の版の質問"]


def test_opening_a_message_shows_its_branch_without_selecting_it(fake: FakeChatOracle) -> None:
    """評価などから回答を指して開くと、その回答の分岐を出す。最後に使った分岐は変えない。"""
    _send("質問 1")
    _send("質問 2")
    _send("質問 1 の直し", "root")
    answer = next(
        item.id
        for item in fake.messages["conv-b"]
        if item.reply_to_message_id == _id(fake, "質問 1")
    )

    assert _questions(_detail(message_id=answer)) == ["質問 1", "質問 2"]
    assert _questions(_detail()) == ["質問 1 の直し"]
    # 消えた質問を指しても、会話は開ける。
    assert _questions(_detail(message_id="deleted")) == ["質問 1 の直し"]


def test_exclusions_and_attachments_do_not_leak_between_branches(fake: FakeChatOracle) -> None:
    """外した資料と添付は、付けた分岐の続きだけに効く。"""
    _send("質問 1")
    scope = {"method": "mix", "selected": [_doc("A")], "excluded": [_doc("B")]}
    _send("質問 2", file_scope=scope)
    fake.messages["conv-b"][-2].attachments = [
        {
            "attachment_id": "file-1",
            "file_name": "合成.txt",
            "kind": "text",
            "size_bytes": 1,
            "content_sha256": "0" * 64,
        }
    ]
    _send("質問 3")
    assert _Recorder.calls[-1][1] == {"file-1"}
    assert _FakePipeline.filters[-1]["exclude_document_ids"] == '["B"]'

    _send("質問 2 の直し", _id(fake, "質問 1"))
    assert _Recorder.calls[-1][1] == set()
    assert "exclude_document_ids" not in _FakePipeline.filters[-1]
    assert _detail()["excluded_documents"] == []
    # 元の分岐の除外は残り、戻す操作はその分岐の末端にだけ書く。
    original = _id(fake, "質問 3")
    assert _detail(message_id=original)["excluded_documents"] == [_doc("B")]
    restored = client.post(f"{PATH}/excluded-documents/restore", json={"message_id": original})
    assert restored.json()["data"] == []
    assert _detail(message_id=original)["excluded_documents"] == []


def test_personal_documents_used_in_another_branch_mark_the_answer(
    fake: FakeChatOracle, monkeypatch: MonkeyPatch
) -> None:
    """別の分岐でだけ個人用の資料を使っても、同じ会話の回答は共通の資料へ反映させない（D-7274）。"""
    # 代役は範囲の解決を丸ごと置き換えるので、個人用の資料の範囲を決める処理だけは本物を通す。
    stub: Any = vars(chat_route)["_resolve_query_context"]

    async def searchable(_oracle: object) -> bool:
        return True

    async def resolve(request: Any, settings: Any, **kwargs: Any) -> Any:
        oracle: Any = fake
        request = await search_route._with_personal_documents(
            oracle, request, explicit_knowledge_bases=False
        )
        return await stub(request, settings, **kwargs)

    monkeypatch.setattr(search_route, "_has_searchable_personal_documents", searchable)
    monkeypatch.setattr(chat_route, "_resolve_query_context", resolve)

    _send("質問 1", include_personal_documents=False)
    _send("質問 2")
    assert _Recorder.personal == [False, False]

    assert _send("質問 1 の直し", "root", include_personal_documents=False) == []
    assert _Recorder.personal[-1] is True
    # 画面の印は、その質問で検索した範囲だけを示す。
    assert [item["personal_documents"] for item in _detail()["messages"]] == [False, False]
    original = _detail(message_id=_id(fake, "質問 2"))["messages"]
    assert [item["content"] for item in original if item["personal_documents"]] == ["質問 2"]


def test_two_tabs_keep_the_branch_each_one_shows(fake: FakeChatOracle) -> None:
    """別のタブが分岐を変えても、送った画面が出していた往復の後に付く。"""
    _send("質問 1")
    _send("質問 2")
    shown = _id(fake, "質問 2")
    _send("質問 1 の直し", "root")

    assert _send("古いタブの続き", shown) == ["質問 1", "質問 2"]
    # 同じ往復の後に 2 つのタブが送ると、どちらも残る分岐になる。
    assert _send("別のタブの続き", shown) == ["質問 1", "質問 2"]
    last = [item for item in _detail()["messages"] if item["role"] == "USER"][-1]
    assert last["previous_branch_id"] == _id(fake, "古いタブの続き")
    missing = client.post(
        f"{PATH}/messages/stream", json={"content": "続き", "parent_message_id": "missing"}
    )
    assert missing.status_code == 409


def test_question_token_is_bound_to_the_branch(
    fake: FakeChatOracle, monkeypatch: MonkeyPatch
) -> None:
    """送信の前の照会で補った質問は、別の分岐への送信に使えない。"""
    monkeypatch.setattr(get_settings(), "app_service_token_secret", "synthetic-signing-key-" * 3)
    _send("質問 1")
    _send("質問 2")

    async def knowledge(*_args: Any) -> dict[str, Any]:
        return {"schema_version": 1, "terms": []}

    async def view(_id: str) -> None:
        return None

    monkeypatch.setattr(chat_route, "load_runtime_knowledge_payload", knowledge)
    monkeypatch.setattr(chat_route, "_published_guides", knowledge)
    monkeypatch.setattr(chat_route, "_ensure_caller_owns", lambda _conversation: None)
    monkeypatch.setattr(fake, "get_search_answer_profile", view)
    arguments: tuple[Any, ...] = (fake, "conv-b", "bv-1", "続き", get_settings())
    first = _id(fake, "質問 1")

    async def check() -> int:
        _, token = await chat_route.prepare_chat_question(
            *arguments, parent_message_id=first, force_token=True
        )
        assert token
        await chat_route.prepare_chat_question(*arguments, parent_message_id=first, token=token)
        with pytest.raises(HTTPException) as error:
            await chat_route.prepare_chat_question(*arguments, token=token)
        return error.value.status_code

    assert asyncio.run(check()) == 409


@pytest.fixture
def auth(monkeypatch: MonkeyPatch) -> Iterator[ProductionAuth]:
    yield enable_production_auth(monkeypatch)
    set_security_service(None)


def test_only_the_owner_can_retry_or_select_a_branch(
    auth: ProductionAuth, monkeypatch: MonkeyPatch
) -> None:
    """やり直しと分岐の選択は持ち主だけ。system_admin は 403、ほかの利用者は 404（D-3244）。"""
    monkeypatch.setattr(get_settings(), "rag_history_rewrite_enabled", False)
    oracle = OwnedChatOracle()
    _stub_stream(monkeypatch, oracle, ["m1"])
    alice, bob = _user(auth, "branch-alice", "アリス"), _user(auth, "branch-bob", "ボブ")
    created = client.post(
        "/api/chat/conversations", json={"search_answer_profile_id": "bv-1"}, headers=alice
    ).json()["data"]
    path = f"/api/chat/conversations/{created['id']}"
    for body in ({"content": "質問 1"}, {"content": "質問 1 の直し", "parent_message_id": "root"}):
        assert client.post(f"{path}/messages/stream", json=body, headers=alice).status_code == 200
    first, retried = (item for item in oracle.messages[created["id"]] if item.role == "USER")

    admin = login_configured_admin(client)
    retry = {"content": "代わりの質問", "parent_message_id": "root"}
    for headers, status in ((admin, 403), (bob, 404)):
        for route, body in (("messages/stream", retry), ("branch", {"message_id": first.id})):
            refused = client.post(f"{path}/{route}", json=body, headers=headers)
            assert refused.status_code == status, refused.text
            if status == 403:
                assert refused.json()["error_messages"] == [OTHERS_CONTENT_FORBIDDEN_MESSAGE]
    assert oracle.conversations[created["id"]].active_message_id == retried.id
    assert len(oracle.messages[created["id"]]) == 4
    # 閲覧だけの利用者も、別の分岐は見られる（選んだことは残さない）。
    viewed = client.get(path, params={"message_id": first.id}, headers=admin).json()["data"]
    assert _questions(viewed) == ["質問 1"]
    assert oracle.conversations[created["id"]].active_message_id == retried.id
