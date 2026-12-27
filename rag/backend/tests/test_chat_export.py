"""RAG の会話と回答の Word・Excel の書き出し（#7302）。"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime
from importlib import import_module
from io import BytesIO
from typing import Any
from urllib.parse import unquote

import pytest
from docx import Document
from pytest import MonkeyPatch

from app.api.routes import chat as chat_route
from app.clients.oracle import StoredMessage
from app.config import get_settings
from app.main import app
from app.security.audit_events import AUDIT_EVENTS
from app.security.service import set_security_service
from tests.security_support import ProductionAuth, enable_production_auth, login_configured_admin
from tests.support import AsgiTestClient
from tests.test_chat_api import FakeChatOracle, _chat_conversation
from tests.test_chat_visibility import OwnedChatOracle, _user

client = AsgiTestClient(app)
PATH = "/api/chat/conversations/conv-x"
ANSWER = """要約の文。

資料により確認できた事項
・一つ目の事項。
根拠：合成 A.pdf p.3
・二つ目の事項。
根拠：合成 B.pdf p.5
根拠：合成 A.pdf p.3

操作手順（申請）
1. 画面を開く。
"""


def _citation(document_id: str, page: int, *, cited: bool, lines: list[int]) -> dict[str, Any]:
    return {
        "document_id": document_id,
        "chunk_id": f"{document_id}-{page}",
        "text": "根拠の抜粋の文",
        "score": 1.0,
        "file_name": f"合成 {document_id}.pdf",
        "metadata": {
            "page_start": page,
            "section_path": "第 1 章 > 旅費",
            "evidence_model_used": cited,
            "answer_citation_lines": lines,
        },
    }


def _message(message_id: str, role: str, content: str, **values: Any) -> StoredMessage:
    return StoredMessage(
        message_id,
        "conv-x",
        role,
        content,
        created_at=datetime(2026, 12, 27, 0, len(message_id), tzinfo=UTC),
        **values,
    )


@pytest.fixture
def fake(monkeypatch: MonkeyPatch) -> FakeChatOracle:
    oracle = FakeChatOracle()
    _chat_conversation(oracle, "conv-x")
    oracle.conversations["conv-x"].title = "申請の/相談"
    oracle.messages["conv-x"] = [
        _message("q1", "USER", "=1+1 の質問"),
        _message(
            "a1",
            "ASSISTANT",
            ANSWER,
            reply_to_message_id="q1",
            model="m1",
            citations=[
                _citation("A", 3, cited=True, lines=[1, 3]),
                _citation("B", 5, cited=True, lines=[2]),
                _citation("C", 9, cited=False, lines=[]),
            ],
        ),
        _message("q2", "USER", "失敗した質問", parent_message_id="q1"),
        _message("a2", "ASSISTANT", "作れませんでした", reply_to_message_id="q2", status="ERROR"),
        _message("q3", "USER", "別の分岐", parent_message_id="q1"),
    ]
    monkeypatch.setattr(chat_route, "OracleClient", lambda *a, **k: oracle)
    monkeypatch.setattr(get_settings(), "timezone", "Asia/Tokyo")
    return oracle


def _rows(path: str, **params: str) -> list[dict[str, Any]]:
    response = client.get(path, params={"format": "xlsx", **params})
    assert response.status_code == 200, response.text
    sheet: Any = import_module("openpyxl").load_workbook(BytesIO(response.content)).active
    header, *rows = [list(row) for row in sheet.iter_rows(values_only=True)]
    return [dict(zip(header, row, strict=True)) for row in rows]


def _paragraphs(path: str) -> list[tuple[str, str]]:
    response = client.get(path, params={"format": "docx"})
    assert response.status_code == 200, response.text
    document: Any = Document(BytesIO(response.content))
    return [(item.style.name, item.text) for item in document.paragraphs]


def test_conversation_is_exported_up_to_the_question_on_the_screen(fake: FakeChatOracle) -> None:
    rows = _rows(f"{PATH}/export", message_id="q2")
    # 別の分岐の質問は入れない。失敗した回答は、画面と同じ理由の文だけ。
    assert [row["質問"] for row in rows] == ["=1+1 の質問", "失敗した質問"]
    assert rows[1]["回答"] == "作れませんでした"
    assert rows[0]["モデル"] == "m1"
    assert rows[0]["回答日時"] == datetime(2026, 12, 27, 9, 2)
    # 同じ根拠の行は同じ番号にし、参照元の番号と合わせる。引用していない根拠・抜粋は入れない。
    assert "根拠：合成 B.pdf p.5 [2]\n根拠：合成 A.pdf p.3 [1]" in rows[0]["回答"]
    assert rows[0]["参照元"].split("\n") == [
        "[1] 合成 A.pdf 第 1 章 > 旅費 · p.3",
        "[2] 合成 B.pdf 第 1 章 > 旅費 · p.5",
    ]
    assert [row["質問"] for row in _rows(f"{PATH}/export", message_id="q3")] == [
        "=1+1 の質問",
        "別の分岐",
    ]
    missing = client.get(f"{PATH}/export", params={"format": "xlsx", "message_id": "none"})
    assert missing.status_code == 404
    assert client.get(f"{PATH}/export", params={"format": "pdf"}).status_code == 422


def test_answer_is_exported_with_word_formats(fake: FakeChatOracle) -> None:
    paragraphs = _paragraphs(f"{PATH}/messages/a1/export")
    assert paragraphs[:2] == [("Title", "申請の/相談"), ("Heading 1", "質問")]
    assert ("Heading 3", "資料により確認できた事項") in paragraphs
    assert ("Heading 3", "操作手順（申請）") in paragraphs
    assert ("List Bullet", "一つ目の事項。\n根拠：合成 A.pdf p.3 [1]") in paragraphs
    assert ("List Number", "画面を開く。") in paragraphs
    assert "失敗した質問" not in {text for _, text in paragraphs}
    response = client.get(f"{PATH}/messages/a1/export", params={"format": "docx"})
    name = response.headers["content-disposition"].split("filename*=UTF-8''")[1]
    assert unquote(name) == "申請の_相談_回答.docx"
    # 質問の id・無い id は回答ではない。
    for message_id in ("q1", "none"):
        refused = client.get(f"{PATH}/messages/{message_id}/export", params={"format": "docx"})
        assert refused.status_code == 404


def test_sources_without_permission_are_only_counted(fake: FakeChatOracle) -> None:
    fake.unreadable_documents = {"A"}
    [row] = _rows(f"{PATH}/export", message_id="q1")
    assert row["参照元"] == ("[2] 合成 B.pdf 第 1 章 > 旅費 · p.5\n権限の無い根拠 1 件")


def test_uncited_evidence_is_not_a_source(fake: FakeChatOracle) -> None:
    """どの資料も引用していない回答は、渡しただけの資料を参照元にしない。"""
    answer = fake.messages["conv-x"][1]
    answer.content = "資料からは確認できませんでした。"
    citations = answer.citations = [
        _citation(item, 1, cited=False, lines=[]) for item in ("A", "B")
    ]
    [row] = _rows(f"{PATH}/export", message_id="q1")
    assert not row.get("参照元") and "注意: " not in row["回答"]
    # 引用したかを記録していない古い回答は、画面と同じく区別できないので全件を書く。
    for citation in citations:
        del citation["metadata"]["evidence_model_used"]
    [row] = _rows(f"{PATH}/export", message_id="q1")
    assert len(row["参照元"].split("\n")) == 2


def test_sources_cited_only_as_a_group_are_kept(fake: FakeChatOracle) -> None:
    """位置が決まらず、まとまり（親）だけを引用した資料も参照元。渡しただけの箇所は足さない。"""
    answer = fake.messages["conv-x"][1]
    answer.content = "・事項。\n根拠：合成 A.pdf p.3\n根拠：合成 A.pdf p.50\n根拠：合成 B.pdf p.5"
    citations = answer.citations = [
        _citation("A", 3, cited=True, lines=[1]),
        _citation("A", 50, cited=False, lines=[]),
        _citation("A", 51, cited=False, lines=[]),
        _citation("B", 5, cited=False, lines=[]),
        _citation("C", 9, cited=False, lines=[]),
    ]
    for citation in citations[1:4]:
        citation["metadata"]["evidence_parent_used"] = True
    # 番号の無い記録では、直接の引用が無い資料だけを足す。
    [row] = _rows(f"{PATH}/export", message_id="q1")
    assert row["参照元"].split("\n") == [
        "[1] 合成 A.pdf 第 1 章 > 旅費 · p.3",
        "合成 B.pdf 第 1 章 > 旅費 · p.5",
    ]
    # 画面がその行から開く箇所（候補の番号）があれば、本文の番号と結ぶ。
    for index, line in ((1, 2), (3, 3)):
        metadata = citations[index]["metadata"]
        metadata["answer_citation_candidate_open_lines"] = [line]
    [row] = _rows(f"{PATH}/export", message_id="q1")
    assert row["参照元"].split("\n") == [
        "[1] 合成 A.pdf 第 1 章 > 旅費 · p.3",
        "[2] 合成 A.pdf 第 1 章 > 旅費 · p.50",
        "[3] 合成 B.pdf 第 1 章 > 旅費 · p.5",
    ]


def test_answer_without_citations_has_the_warning_instead_of_sources(
    fake: FakeChatOracle,
) -> None:
    """引用の印が無い回答は、渡しただけの資料を参照元にせず、画面と同じ注意を書く（#5391）。"""
    answer = fake.messages["conv-x"][1]
    answer.answer_citation_missing = True
    [row] = _rows(f"{PATH}/export", message_id="q1")
    assert not row.get("参照元")
    assert (
        "注意: 本文と根拠を対応付けられませんでした\nこの回答の本文には出典がありません。"
        in row["回答"]
    )


def test_warnings_on_the_screen_are_exported(fake: FakeChatOracle) -> None:
    answer = fake.messages["conv-x"][1]
    answer.guardrail_warnings = ["伏せ字にしました", "確認してください"]
    answer.attachment_notices = [
        {"attachment_id": "f1", "file_name": "表.csv", "code": "partial", "pages": []}
    ]
    [row] = _rows(f"{PATH}/export", message_id="q1")
    assert "注意: 安全チェック: 伏せ字にしました / 確認してください" in row["回答"]
    assert (
        "注意: 添付ファイルの一部を使っていません\n"
        "・表.csv: 質問に関係する箇所だけを使いました。" in row["回答"]
    )


@pytest.fixture
def auth(monkeypatch: MonkeyPatch) -> Iterator[ProductionAuth]:
    yield enable_production_auth(monkeypatch)
    set_security_service(None)


def test_only_the_owner_can_export(auth: ProductionAuth, monkeypatch: MonkeyPatch) -> None:
    """他の利用者の会話は system_admin でも 404（D-3244。閲覧はできる）。"""
    oracle = OwnedChatOracle()
    monkeypatch.setattr(chat_route, "OracleClient", lambda *a, **k: oracle)
    alice, bob = _user(auth, "export-alice", "アリス"), _user(auth, "export-bob", "ボブ")
    created = client.post(
        "/api/chat/conversations", json={"search_answer_profile_id": "bv-1"}, headers=alice
    ).json()["data"]
    for message_id, role, reply in (("q", "USER", None), ("a", "ASSISTANT", "q")):
        message = _message(message_id, role, "文", reply_to_message_id=reply)
        message.conversation_id = created["id"]
        oracle.messages[created["id"]].append(message)
    path = f"/api/chat/conversations/{created['id']}"
    admin = login_configured_admin(client)
    assert client.get(path, headers=admin).status_code == 200
    for route in ("export", "messages/a/export"):
        for headers, status in ((alice, 200), (bob, 404), (admin, 404)):
            response = client.get(f"{path}/{route}", params={"format": "xlsx"}, headers=headers)
            assert response.status_code == status, response.text
    # 削除した会話は、持ち主でも 404（D-7300。実 DB は test_deleted_conversations_oracle）。
    assert client.delete(path, headers=alice).status_code == 200
    for route in ("export", "messages/a/export"):
        response = client.get(f"{path}/{route}", params={"format": "xlsx"}, headers=alice)
        assert response.status_code == 404, response.text


def test_exports_are_audited_without_the_conversation_name() -> None:
    base = "/chat/conversations/{conversation_id}"
    events = {
        getattr(AUDIT_EVENTS[("GET", f"{base}/{path}")], "operation", "")
        for path in ("export", "messages/{assistant_message_id}/export")
    }
    assert events == {"会話をダウンロード", "回答をダウンロード"}
