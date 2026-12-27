"""チャットと DB 管理チャットの Word・Excel の書き出し（#7302）。"""

from __future__ import annotations

from collections.abc import Callable
from importlib import import_module
from io import BytesIO
from typing import Any

import pytest
import test_nl2sql_ai_use_visibility
import test_nl2sql_db_admin_chat_history
import test_sql_chat
from docx import Document
from fastapi import HTTPException, Response
from test_nl2sql_ai_use_visibility import ADMIN, ALICE, BOB, _chat_turn, _http, _send
from test_sql_chat import ChatFixture

from app.features.nl2sql import router
from app.features.nl2sql.chat_export import sql_chat_export
from app.features.nl2sql.models import JobStatus
from app.security.audit_events import AUDIT_EVENTS

# ほかのテストの fixture を使う。
chats = test_nl2sql_ai_use_visibility.chats
chat = test_sql_chat.chat
setup = test_nl2sql_db_admin_chat_history.setup


def _rows(response: Response) -> list[dict[str, Any]]:
    sheet: Any = import_module("openpyxl").load_workbook(BytesIO(bytes(response.body))).active
    header, *rows = [list(row) for row in sheet.iter_rows(values_only=True)]
    return [dict(zip(header, row, strict=True)) for row in rows]


def _assert_not_found(export: Callable[[], Response]) -> None:
    with pytest.raises(HTTPException) as refused:
        export()
    assert refused.value.status_code == 404


def _assert_only_owner(export: Callable[[Any], Response]) -> None:
    """他の利用者の会話は system_admin でも 404（D-3244）。"""
    assert export(ALICE).status_code == 200
    for principal in (BOB, ADMIN):
        with pytest.raises(HTTPException) as refused:
            export(principal)
        assert refused.value.status_code == 404


def test_chat_exports_the_branch_on_the_screen(chat: ChatFixture, chats: dict[str, str]) -> None:
    service = chat[0]
    first = chats["alice"]
    second = _send(service, first, ALICE, "=2 つ目")
    third = _send(service, second, ALICE, "3 つ目")
    retry = router.create_job(_chat_turn("やり直し", first), _http(ALICE)).data
    assert retry is not None

    def export(job_id: str | None, principal: Any = ALICE) -> Response:
        return router.export_sql_chat(first, _http(principal), "xlsx", job_id)

    rows = _rows(export(second))
    assert [row["質問"] for row in rows] == ["alice の注文", "=2 つ目"]
    assert all(row["SQL"].startswith("SELECT") and row["回答日時"] for row in rows)
    assert len(_rows(export(third))) == 3
    # 生成中の回答は、理由の文だけ。
    assert _rows(export(retry.job_id))[-1]["回答"] == "SQL を生成しています。"
    _assert_only_owner(lambda principal: export(second, principal))
    with pytest.raises(HTTPException) as missing:
        export("none")
    assert missing.value.status_code == 404
    # 削除した会話は、持ち主でも 404（D-7300。生成中の会話は削除できないので、先に終わらせる）。
    assert service.run_next_nl2sql_job(worker_id="export", job_id=retry.job_id)
    router.delete_sql_chat(first, _http(ALICE))
    for deleted in (
        lambda: export(None),
        lambda: router.export_sql_chat_answer(first, second, _http(ALICE), "docx"),
    ):
        _assert_not_found(deleted)


def test_chat_answer_exports_sql_model_and_failure(
    chat: ChatFixture, chats: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    service = chat[0]
    first = chats["alice"]
    second = _send(service, first, ALICE)
    monkeypatch.setattr(service, "job_model_names", lambda job_id, **_: "model-a", raising=True)

    def export(principal: Any) -> Response:
        return router.export_sql_chat_answer(first, second, _http(principal), "docx")

    _assert_only_owner(export)
    texts = [item.text for item in Document(BytesIO(bytes(export(ALICE).body))).paragraphs]
    assert "続き" in texts and "alice の注文" not in texts[1:]
    assert any("model-a" in text for text in texts)
    assert "SELECT" in "\n".join(texts) + "".join(
        cell.text
        for table in Document(BytesIO(bytes(export(ALICE).body))).tables
        for cell in table.rows[0].cells
    )

    data = service.get_sql_chat(first, actor="alice")
    assert data is not None
    failed = data.turns[-1].model_copy(
        update={"status": JobStatus.ERROR, "error_message": "接続できませんでした。"}
    )
    [turn] = sql_chat_export(data, [failed], lambda _: "", single=True).turns
    assert turn.answers[0].note == "接続できませんでした。" and turn.answers[0].notice == ""


def test_job_model_names_come_from_the_trace(chat: ChatFixture, chats: dict[str, str]) -> None:
    """記録の無いジョブは空、他の利用者のジョブは読まない。"""
    service = chat[0]
    assert service.job_model_names("none", actor_user_uuid="alice") == ""
    with pytest.raises(PermissionError):
        service.job_model_names(chats["alice"], actor_user_uuid="bob")


def test_db_admin_chat_exports(setup: Any) -> None:
    _service, _adapter, ai = setup
    send, answer = (
        test_nl2sql_db_admin_chat_history._send,
        test_nl2sql_db_admin_chat_history._answer,
    )
    ai.responses += [answer("SELECT 1 FROM DUAL"), answer("SELECT 2 FROM DUAL; SELECT 3 FROM DUAL")]
    alice = test_nl2sql_db_admin_chat_history.ALICE
    first = send(alice, "1 つ目")
    conversation_id = first.conversation.id
    second = send(alice, "2 つ目", conversation_id)

    def export(principal: Any) -> Response:
        return router.export_db_admin_chat(conversation_id, _http(principal), "xlsx")

    _assert_only_owner(export)
    rows = _rows(export(alice))
    assert [row["質問"] for row in rows] == ["1 つ目", "2 つ目"]
    assert rows[0]["回答"].startswith("説明\n") and rows[0]["SQL"] == "SELECT 1 FROM DUAL"
    assert rows[1]["SQL"].count("SELECT") == 2

    def one(turn_id: str) -> Response:
        return router.export_db_admin_chat_answer(conversation_id, turn_id, _http(alice), "xlsx")

    assert [row["質問"] for row in _rows(one(second.turn.turn_id))] == ["2 つ目"]
    with pytest.raises(HTTPException) as missing:
        one("none")
    assert missing.value.status_code == 404
    # 削除した会話は、持ち主でも 404（D-7300）。
    router.delete_db_admin_chat(conversation_id, _http(alice))
    for deleted in (lambda: export(alice), lambda: one(second.turn.turn_id)):
        _assert_not_found(deleted)


def test_exports_are_audited() -> None:
    db_chat = "/nl2sql/db-admin-chat/conversations/{conversation_id}"
    for path, name in (
        ("/nl2sql/chats/{conversation_id}/export", "会話をダウンロード"),
        ("/nl2sql/chats/{conversation_id}/turns/{job_id}/export", "回答をダウンロード"),
        (f"{db_chat}/export", "会話をダウンロード"),
        (f"{db_chat}/turns/{{turn_id}}/export", "回答をダウンロード"),
    ):
        event: Any = AUDIT_EVENTS[("GET", path)]
        assert event.operation == name
