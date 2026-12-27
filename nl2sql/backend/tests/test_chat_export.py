"""チャットと DB 管理チャットの Word・Excel の書き出し（#7302）。"""

from __future__ import annotations

import json
from collections.abc import Callable
from importlib import import_module
from io import BytesIO
from typing import Any

import pytest
import test_nl2sql_ai_use_visibility
import test_nl2sql_db_admin_chat_history
import test_sql_chat
import trace_span_fake
from docx import Document
from fastapi import HTTPException, Response
from pr_system_settings.chat_attachments import AttachmentNotice
from test_nl2sql_ai_use_visibility import ADMIN, ALICE, BOB, _chat_turn, _http, _send
from test_sql_chat import ChatFixture
from trace_span_fake import TraceTable

from app.features.nl2sql import router
from app.features.nl2sql.chat_export import db_admin_chat_export, sql_chat_export
from app.features.nl2sql.models import JobStatus
from app.security.audit_events import AUDIT_EVENTS

# ほかのテストの fixture を使う。
chats = test_nl2sql_ai_use_visibility.chats
chat = test_sql_chat.chat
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
    monkeypatch.setattr(
        service, "chat_model_names", lambda data, turns: {turn.job_id: "model-a" for turn in turns}
    )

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
    [turn] = sql_chat_export(data, [failed], {}, single=True).turns
    assert turn.answers[0].note == "接続できませんでした。" and turn.answers[0].notice == ""


def test_exporting_more_turns_does_not_add_queries(
    chat: ChatFixture,
    trace_table: TraceTable,
    chats: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """モデル名は処理の経過の記録から読む。往復が増えても、DB への問い合わせは増えない。"""
    service, repository, _client = chat
    queries: list[str] = []
    for name in ("get_document", "list_documents_page", "list_documents"):
        original = getattr(repository, name)

        def counted(*args: Any, _name: str = name, _original: Any = original, **kwargs: Any) -> Any:
            queries.append(_name)
            return _original(*args, **kwargs)

        monkeypatch.setattr(repository, name, counted)
    first = chats["alice"]

    def export() -> tuple[list[str], int]:
        trace_table.flush()
        for row in trace_table.db.spans(name="nl2sql.generate_sql"):
            model = {"gen_ai.request.model": f"model-{row['operation_id']}"}
            row["attributes_json"] = json.dumps(model)
        queries.clear()
        trace_table.db.selects.clear()
        rows = _rows(router.export_sql_chat(first, _http(ALICE), "xlsx", None))
        return [row["モデル"] for row in rows], len(queries) + len(trace_table.db.selects)

    models, few = export()
    assert models == [f"model-{first}"]
    jobs = [first]
    for _ in range(3):
        jobs.append(_send(service, jobs[-1], ALICE))
    models, many = export()
    assert models == [f"model-{job}" for job in jobs]
    assert few == many and len(trace_table.db.selects) == 1
    # 記録を読めないときは、モデル名だけを空にして書き出す。
    trace_table.db.fail_reads = True
    data = service.get_sql_chat(first, actor="alice")
    assert data is not None and service.chat_model_names(data, data.turns) == {}


def test_warnings_on_the_screen_are_exported(
    chat: ChatFixture, chats: dict[str, str], setup: Any
) -> None:
    data = chat[0].get_sql_chat(chats["alice"], actor="alice")
    assert data is not None and data.turns[0].result is not None
    turn = data.turns[0].model_copy(
        update={
            "result": data.turns[0].result.model_copy(
                update={"guardrail_warnings": ["伏せ字にしました", "確認してください"]}
            ),
            "warning_message": "結果を保存できませんでした。",
            "attachment_notices": [
                AttachmentNotice(attachment_id="f", file_name="表.csv", code="partial")
            ],
        }
    )
    [exported] = sql_chat_export(data, [turn], {}, single=True).turns
    assert exported.answers[0].warnings == [
        "安全チェック: 伏せ字にしました / 確認してください",
        "結果を保存できませんでした。",
        "添付ファイルの一部を使っていません\n・表.csv: 質問に関係する箇所だけを使いました。",
    ]

    service, _adapter, ai = setup
    ai.responses.append(test_nl2sql_db_admin_chat_history._answer("SELECT 1 FROM DUAL"))
    alice = test_nl2sql_db_admin_chat_history.ALICE
    sent = test_nl2sql_db_admin_chat_history._send(alice, "質問")
    saved = service.get_db_admin_chat(sent.conversation.id, actor="alice", all_users=False)
    warned = saved.turns[0].model_copy(update={"warnings": ["件数を確認してください。"]})
    [exported] = db_admin_chat_export(saved, [warned], single=True).turns
    assert exported.answers[0].warnings == ["件数を確認してください。"]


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
