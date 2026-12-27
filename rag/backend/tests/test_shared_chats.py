"""会話の共有（D-7303）: 共有された人に見える中身と、会話のほかの API が閉じたままであること。

相手の候補・上限・取り消しの共通の規則は platform の `test_chat_sharing.py` で確かめる。
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from datetime import UTC, datetime
from typing import Any

import pytest
from pr_system_settings.chat_sharing.masking import SourceNames
from pr_system_settings.chat_sharing.service import SHARED_FAILED_ANSWER
from pytest import MonkeyPatch
from rag_engine.generation.answer_labels import LEGACY_UNVERIFIED_SECTION, answer_labels

from app.api.routes import chat as chat_route
from app.api.routes import shared_chats
from app.clients.oracle import StoredMessage
from app.main import app
from app.rag.personal_documents import PERSONAL_DOCUMENTS_KEY
from app.rag.request_context import user_id_hash_for
from app.rag.source_profile import ACCEPTED_UPLOAD_EXTENSIONS
from app.schemas.chat import ChatMessage
from app.security.permissions import CHAT_SHARE, MENU_CHAT
from app.security.service import set_security_service
from tests.security_support import (
    ProductionAuth,
    enable_production_auth,
    login,
    login_configured_admin,
)
from tests.support import AsgiTestClient
from tests.test_chat_api import _chat_conversation
from tests.test_chat_visibility import OwnedChatOracle

client = AsgiTestClient(app)
ANSWER = (
    "要約。\n根拠：合成 A.pdf p.3\n別の文。\n根拠：合成 B.pdf p.5\n根拠：合成 A.pdf・合成 B.pdf"
)


class _Oracle(OwnedChatOracle):
    async def existing_conversation_ids(self, conversation_ids: Sequence[str]) -> set[str]:
        return set(conversation_ids) & self.conversations.keys()


def _citation(document_id: str, lines: list[int]) -> dict[str, Any]:
    return {
        "document_id": document_id,
        "chunk_id": f"{document_id}-1",
        "text": f"{document_id} の抜粋",
        "score": 1.0,
        "file_name": f"合成 {document_id}.pdf",
        "metadata": {"answer_citation_lines": lines, "evidence_model_used": True},
    }


def _message(message_id: str, role: str, content: str, **values: Any) -> StoredMessage:
    created_at = datetime(2026, 12, 27, 0, int(message_id[1:]), tzinfo=UTC)
    return StoredMessage(message_id, "conv-x", role, content, created_at=created_at, **values)


class _World:
    def __init__(self, auth: ProductionAuth, oracle: _Oracle) -> None:
        self.auth, self.oracle = auth, oracle
        self.users: dict[str, str] = {}
        self.headers: dict[str, dict[str, str]] = {}
        self.add("owner", [CHAT_SHARE])
        self.add("viewer")
        self.add("other")
        self.headers["admin"] = login_configured_admin(client)
        _chat_conversation(oracle, "conv-x")
        conversation = oracle.conversations["conv-x"]
        conversation.user_id_hash = user_id_hash_for(self.users["owner"])
        conversation.active_message_id = "q3"
        conversation.title = "最初の質問"
        oracle.messages["conv-x"] = [
            _message("q1", "USER", "最初の質問"),
            _message(
                "a1",
                "ASSISTANT",
                ANSWER,
                reply_to_message_id="q1",
                trace_id="trace-1",
                citations=[
                    _citation("A", [1, 3]),
                    _citation("B", [2, 3]),
                    _citation("attachment:file-1", []),
                ],
                guardrail_warnings=["内部の注意"],
            ),
            _message("q2", "USER", "やり直す前の質問", parent_message_id="q1"),
            _message("a2", "ASSISTANT", "別の分岐の回答", reply_to_message_id="q2"),
            _message(
                "q3",
                "USER",
                "失敗する質問",
                parent_message_id="q1",
                attachments=[{"attachment_id": "file-1", "file_name": "持ち主の添付.pdf"}],
                file_scope={"method": "only", "selected": ["合成 B.pdf"]},
            ),
            _message(
                "a3", "ASSISTANT", "内部の理由: 合成", reply_to_message_id="q3", status="ERROR"
            ),
        ]

    def add(self, name: str, permissions: Sequence[str] = ()) -> None:
        user = self.auth.user_with_permissions(
            name, [MENU_CHAT, *permissions], search_answer_profile_ids=["bv-1"]
        )
        self.users[name] = user.user_uuid
        self.headers[name] = login(client, name)

    def call(self, user: str, method: str, path: str, **kwargs: Any) -> Any:
        return client.request(method, f"/api{path}", headers=self.headers[user], **kwargs)

    def share(self, turn_id: str = "q3") -> Any:
        return self.call(
            "owner",
            "POST",
            "/chat-shares/conv-x/users",
            json={"user_uuids": [self.users["viewer"]], "turn_id": turn_id},
        )

    def shared(self, user: str = "viewer") -> Any:
        return self.call(user, "GET", "/shared-chats/conv-x")

    def data(self) -> dict[str, Any]:
        response = self.shared()
        assert response.status_code == 200, response.text
        return dict(response.json()["data"])


@pytest.fixture
def world(monkeypatch: MonkeyPatch) -> Iterator[_World]:
    auth = enable_production_auth(monkeypatch)
    oracle = _Oracle()
    monkeypatch.setattr(chat_route, "OracleClient", lambda *a, **k: oracle)
    monkeypatch.setattr(shared_chats, "OracleClient", lambda *a, **k: oracle)
    yield _World(auth, oracle)
    set_security_service(None)


def test_shared_person_sees_only_the_branch_up_to_the_shared_time(world: _World) -> None:
    assert world.shared().status_code == 404
    assert world.share().status_code == 200
    # 共有した後の質問と回答は、「共有を更新」まで出ない。
    world.oracle.messages["conv-x"] += [
        _message("q4", "USER", "後の質問", parent_message_id="q3"),
        _message("a4", "ASSISTANT", "後の回答", reply_to_message_id="q4"),
    ]
    world.oracle.conversations["conv-x"].title = "後で付けた名前"
    data = world.data()
    assert [item["message_id"] for item in data["messages"]] == ["q1", "a1", "q3", "a3"]
    assert (data["title"], data["owned"]) == ("最初の質問", False)
    body = world.shared().text
    for hidden in (
        "やり直す前の質問",
        "別の分岐の回答",
        "後の",
        "内部の",
        "trace-1",
        "file-1",
        "添付",
    ):
        assert hidden not in body, hidden
    assert data["messages"][3]["content"] == SHARED_FAILED_ANSWER

    refreshed = world.call(
        "owner", "POST", "/chat-shares/conv-x/refresh", json={"turn_id": "q4"}
    ).json()["data"]
    assert refreshed["has_updates"] is False
    data = world.data()
    assert [item["message_id"] for item in data["messages"]][-2:] == ["q4", "a4"]
    assert data["title"] == "後で付けた名前"


def test_unfinished_turns_are_not_shared(world: _World) -> None:
    messages = world.oracle.messages["conv-x"]
    messages.append(_message("q4", "USER", "作成中の質問", parent_message_id="q3"))
    messages.append(
        _message("a4", "ASSISTANT", "途中", reply_to_message_id="q4", status="STREAMING")
    )
    assert world.share("q4").json()["data"]["has_updates"] is False
    assert [item["message_id"] for item in world.data()["messages"]] == ["q1", "a1", "q3", "a3"]
    # 答えられた回答が 1 つも無い会話は共有できない。
    world.oracle.messages["conv-x"] = messages[-2:]
    messages[-2].parent_message_id = None
    assert world.share("q4").status_code == 409


def test_automatic_title_of_a_hidden_branch_is_not_shown(world: _World) -> None:
    messages = world.oracle.messages["conv-x"]
    messages.append(_message("q5", "USER", "最初からのやり直し", parent_message_id="root"))
    messages.append(_message("a5", "ASSISTANT", "回答", reply_to_message_id="q5"))
    world.share("q5")
    assert world.data()["title"] == "最初からのやり直し"


def test_evidence_follows_the_permissions_of_the_reader(world: _World) -> None:
    world.share()
    answer = world.data()["messages"][1]
    assert [item["document_id"] for item in answer["citations"]] == ["A", "B"]
    # 持ち主の添付の根拠は、件数だけ。
    assert answer["withheld_evidence_count"] == 1
    assert answer["content"] == ANSWER

    world.oracle.unreadable_documents = {"B"}
    answer = world.data()["messages"][1]
    assert [item["document_id"] for item in answer["citations"]] == ["A"]
    assert answer["withheld_evidence_count"] == 2
    # 見られない資料の名前は、本文の根拠の行からも消える（行の数は変えない）。
    assert answer["content"].split("\n") == [
        "要約。",
        "根拠：合成 A.pdf p.3",
        "別の文。",
        "根拠：（権限の無い根拠 1）",
        "根拠：（権限の無い根拠 2）",
    ]
    assert "合成 B" not in world.shared().text and "B の抜粋" not in world.shared().text


def _add_answer(world: _World, content: str, **values: Any) -> None:
    messages = world.oracle.messages["conv-x"]
    messages.append(_message("q4", "USER", "続きの質問", parent_message_id="q3"))
    messages.append(_message("a4", "ASSISTANT", content, reply_to_message_id="q4", **values))


def test_names_in_a_later_answer_without_evidence_follow_the_reader(world: _World) -> None:
    # 続きの質問の回答は、前の往復の資料の名前を、根拠の記録なしで書くことがある。
    _add_answer(
        world,
        "合成 B.pdf のとおり。\n根拠：合成 B.pdf p.5\n根拠：合成 A.pdf p.3\n根拠：合成 C.pdf p.1",
    )
    world.share("q4")
    world.oracle.unreadable_documents = {"B"}
    answer = world.data()["messages"][-1]
    assert answer["withheld_evidence_count"] == 0
    assert answer["content"].split("\n") == [
        "（権限の無い根拠） のとおり。",
        "根拠：（権限の無い根拠 1）",
        "根拠：（権限の無い根拠 2）",
        "根拠：（権限の無い根拠 3）",
    ]
    # 会話の資料を全部見られる人には残す（会話の根拠に無いファイルの行だけを伏せる）。
    world.oracle.unreadable_documents = set()
    first = world.oracle.messages["conv-x"][1]
    first.citations = [_citation("A", [1, 3]), _citation("B", [2, 3])]
    assert world.data()["messages"][-1]["content"].split("\n") == [
        "合成 B.pdf のとおり。",
        "根拠：合成 B.pdf p.5",
        "根拠：合成 A.pdf p.3",
        "根拠：（権限の無い根拠 1）",
    ]


@pytest.mark.parametrize("label", ["unverified_section", "deadline_section", "legacy", "saved"])
def test_sections_that_list_unread_documents_are_not_shown(world: _World, label: str) -> None:
    heading = {"legacy": LEGACY_UNVERIFIED_SECTION, "saved": "変えた見出し"}.get(label) or getattr(
        answer_labels(), label
    )
    _add_answer(
        world,
        f"要約。\n\n{heading}\n\n・「合成 C.pdf」の「第2章 合成の章」（p.3〜5）は未反映です。"
        "\n・「合成 D.pdf」の全体は未反映です。\n\n業務ガイドの案内\n\n・残る案内",
        answer_format={"unverified_section": heading} if label == "saved" else None,
    )
    world.share("q4")
    assert world.data()["messages"][-1]["content"] == "要約。\n\n業務ガイドの案内\n\n・残る案内"


@pytest.mark.parametrize("extension", sorted(ACCEPTED_UPLOAD_EXTENSIONS))
def test_unknown_document_is_masked_for_every_accepted_format(extension: str) -> None:
    # 会話の資料を全部見られる人にも、根拠に無い資料のファイルの名前は出さない。
    assert not SourceNames.of([], []).keeps_unrecorded_source(f"根拠：知らない資料{extension} p.1")


def test_hidden_sources_keep_the_numbers_of_the_answer_table(world: _World) -> None:
    # 画面は、根拠の行を文字の重複なしに数えて、表の出典の番号 [n] と結ぶ。
    _add_answer(
        world,
        "| 項目 | 出典 |\n|---|---|\n| 値 | [1][2][3] |\n根拠：合成 B.pdf p.1\n根拠：合成 C.pdf p.2"
        "\n根拠：合成 A.pdf p.3\n根拠：合成 B.pdf p.1",
        citations=[_citation("B", [1, 4]), _citation("C", [2]), _citation("A", [3])],
    )
    world.share("q4")
    world.oracle.unreadable_documents = {"B", "C"}
    lines = world.data()["messages"][-1]["content"].split("\n")[3:]
    assert lines == [
        "根拠：（権限の無い根拠 1）",
        "根拠：（権限の無い根拠 2）",
        "根拠：合成 A.pdf p.3",
        "根拠：（権限の無い根拠 1）",
    ]


def test_conversation_that_used_personal_documents_cannot_be_shared(world: _World) -> None:
    personal = {PERSONAL_DOCUMENTS_KEY: True}
    world.share()
    # 共有の後に、続きの質問で使った: 前の範囲は見えたまま、進めることはできない。
    messages = world.oracle.messages["conv-x"]
    messages.append(_message("q4", "USER", "続き", parent_message_id="q3", file_scope=personal))
    messages.append(_message("a4", "ASSISTANT", "個人用の中身", reply_to_message_id="q4"))
    refresh = world.call("owner", "POST", "/chat-shares/conv-x/refresh", json={"turn_id": "q4"})
    assert refresh.status_code == 409
    assert "個人用の中身" not in world.shared().text
    state = world.call("owner", "GET", "/chat-shares/conv-x").json()["data"]
    assert state["blocked"] == "personal_documents"
    # 出していない分岐で使っていても、共有できない。
    assert world.share("q2").status_code == 409
    # 共有した範囲に入っていれば、見えなくする。
    messages[0].file_scope = personal
    assert world.shared().status_code == 404


def test_it_disappears_when_revoked_or_deleted(world: _World) -> None:
    viewer = world.users["viewer"]
    world.share()
    listed = world.call("viewer", "GET", "/shared-chats").json()["data"]["items"]
    assert [item["conversation_id"] for item in listed] == ["conv-x"]
    world.call("owner", "DELETE", f"/chat-shares/conv-x/users/{viewer}")
    assert world.shared().status_code == 404

    world.share()
    assert world.shared().status_code == 200
    assert world.call("owner", "DELETE", "/chat/conversations/conv-x").status_code == 200
    assert world.shared().status_code == 404
    assert world.call("viewer", "GET", "/shared-chats").json()["data"]["items"] == []
    assert world.auth.service.chat_shares.get("conv-x") is None


def test_reader_who_lost_the_profile_or_chat_cannot_open_it(world: _World) -> None:
    world.share()
    user = world.auth.store.users[world.users["viewer"]]
    allowed = list(user.role_ids)
    without_profile = world.auth.create_role([MENU_CHAT])
    without_chat = world.auth.create_role([], search_answer_profile_ids=["bv-1"])
    for role, status in ((without_profile, 404), (without_chat, 403)):
        user.role_ids = [role.role_id]
        assert world.shared().status_code == status
    user.role_ids = allowed
    assert world.shared().status_code == 200


def test_every_other_conversation_api_stays_closed_to_the_reader(world: _World) -> None:
    world.share()
    body = {"content": "続き"}
    for method, path, payload in (
        ("GET", "/chat/conversations/conv-x", None),
        ("GET", "/chat/conversations/conv-x/export?format=docx", None),
        ("GET", "/chat/conversations/conv-x/messages/a1/export?format=xlsx", None),
        ("GET", "/chat/conversations/conv-x/messages/q1/stream", None),
        ("GET", "/chat/conversations/conv-x/messages/a1/trace", None),
        ("POST", "/chat/conversations/conv-x/messages/stream", body),
        ("POST", "/chat/conversations/conv-x/branch", {"message_id": "q2"}),
        ("POST", "/chat/conversations/conv-x/excluded-documents/restore", {}),
        ("PATCH", "/chat/conversations/conv-x", {"title": "改名"}),
        ("DELETE", "/chat/conversations/conv-x", None),
    ):
        for user in ("viewer", "other"):
            response = world.call(user, method, path, json=payload)
            assert response.status_code == 404, (user, method, path, response.text)
    for user in ("viewer", "other"):
        listed = world.call(user, "GET", "/chat/conversations").json()["data"]
        assert (listed["items"], listed["total"]) == ([], 0)
    assert world.shared("other").status_code == 404
    assert world.shared().status_code == 200


def test_sharing_needs_the_permission_and_ownership(world: _World) -> None:
    world.share()
    path = "/chat-shares/conv-x"
    calls: tuple[tuple[str, str, Any], ...] = (
        ("GET", path, None),
        ("GET", f"{path}/candidates?keyword=vi", None),
        ("POST", f"{path}/users", {"user_uuids": ["x"], "turn_id": "q3"}),
        ("POST", f"{path}/refresh", {"turn_id": "q3"}),
        ("DELETE", f"{path}/users/{world.users['viewer']}", None),
    )
    world.add("sharer", [CHAT_SHARE])
    for method, url, payload in calls:
        # 権限が無い人は、共有された人も 403。権限があっても他人の会話は 404。管理者は 403。
        assert world.call("viewer", method, url, json=payload).status_code == 403
        assert world.call("sharer", method, url, json=payload).status_code == 404
        assert world.call("admin", method, url, json=payload).status_code == 403
    assert world.shared().status_code == 200


def test_new_message_fields_must_be_reviewed_before_they_are_shared() -> None:
    """会話の応答に項目を足したら、共有で見せるかを決める（`shared_message`）。"""
    shown = {
        "message_id",
        "conversation_id",
        "role",
        "content",
        "model",
        "citations",
        "withheld_evidence_count",
        "status",
        "reply_to_message_id",
        "created_at",
        "notice",
        "clarification",
        "answer_format",
        "approved_faq_answer",
    }
    hidden = {
        "guardrail_warnings",
        "trace_id",
        "file_scope",
        "filters",
        "personal_documents",
        "sent_by_owner",
        "sender_display_name",
        "attachments",
        "attachment_notices",
        "answer_attached_images",
        "answer_other_response_models",
        "answer_citation_missing",
        "previous_branch_id",
        "next_branch_id",
    }
    assert set(ChatMessage.model_fields) == shown | hidden
