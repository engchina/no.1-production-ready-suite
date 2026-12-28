"""DB 管理チャットの Word・Excel の書き出し（#7302）。"""

from __future__ import annotations

from collections.abc import Callable
from importlib import import_module
from io import BytesIO
from typing import Any

import pytest
import test_nl2sql_db_admin_chat_history
import trace_span_fake
from fastapi import HTTPException, Response
from test_nl2sql_ai_use_visibility import ADMIN, ALICE, BOB, _http

from app.features.nl2sql import router
from app.features.nl2sql.chat_export import db_admin_chat_export
from app.security.audit_events import AUDIT_EVENTS

# ほかのテストの fixture を使う。
setup = test_nl2sql_db_admin_chat_history.setup
trace_table = trace_span_fake.trace_table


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


def test_db_admin_chat_warnings_are_exported(setup: Any) -> None:
    service, _adapter, ai = setup
    ai.responses.append(test_nl2sql_db_admin_chat_history._answer("SELECT 1 FROM DUAL"))
    alice = test_nl2sql_db_admin_chat_history.ALICE
    sent = test_nl2sql_db_admin_chat_history._send(alice, "質問")
    saved = service.get_db_admin_chat(sent.conversation.id, actor="alice", all_users=False)
    warned = saved.turns[0].model_copy(update={"warnings": ["件数を確認してください。"]})
    [exported] = db_admin_chat_export(saved, [warned], single=True).turns
    assert exported.answers[0].warnings == ["件数を確認してください。"]


def test_exports_are_audited() -> None:
    db_chat = "/nl2sql/db-admin-chat/conversations/{conversation_id}"
    for path, name in (
        (f"{db_chat}/export", "会話をダウンロード"),
        (f"{db_chat}/turns/{{turn_id}}/export", "回答をダウンロード"),
    ):
        event: Any = AUDIT_EVENTS[("GET", path)]
        assert event.operation == name
