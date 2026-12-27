"""NL2SQL のチャットと DB 管理チャットを、Word・Excel の出力の中身にする（#7302）。

書式は `pr_system_settings.chat_export`。SQL の結果の行は会話に保存していないので入れない。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime

from pr_system_settings.chat_attachments import attachment_notices_text
from pr_system_settings.chat_export import ChatExport, ExportAnswer, ExportTurn

from app.features.nl2sql.models import (
    DbAdminChatData,
    DbAdminChatTurn,
    JobData,
    JobStatus,
    SqlChatData,
)

GENERATING_NOTE = "SQL を生成しています。"
NO_SQL_NOTE = "SQL は生成しませんでした。"
GUARDRAIL_LABEL = "安全チェック"


def sql_chat_export(
    data: SqlChatData, turns: Sequence[JobData], models: Mapping[str, str], *, single: bool
) -> ChatExport:
    """`turns` は書き出すターン（会話の分岐の、画面に出ている所まで。1 回答ならその 1 件）。

    `models` はジョブの ID → 使ったモデルの名前。
    """
    return ChatExport(
        data.conversation.title,
        [
            ExportTurn(
                turn.question or (turn.result.original_question if turn.result else ""),
                asked_at=_time(turn.created_at),
                attachments=[item.file_name for item in turn.attachments],
                confirmations=[(item.prompt, item.answer) for item in turn.requirement_answers],
                answers=[_sql_answer(turn, turn.model_id or models.get(turn.job_id, ""))],
            )
            for turn in turns
        ],
        single_answer=single,
    )


def _sql_answer(turn: JobData, model: str) -> ExportAnswer:
    result = turn.result
    running = turn.status not in {JobStatus.DONE, JobStatus.ERROR}
    sql = result.generated_sql.strip() if result else ""
    return ExportAnswer(
        result.explanation if result else "",
        note=GENERATING_NOTE if running else (turn.error_message or ""),
        model=model,
        created_at=_time(turn.finished_at),
        sql=[sql] if sql else [],
        warnings=_warnings(turn),
        notice=(result.notice or "") if result and turn.status == JobStatus.DONE else "",
    )


def _warnings(turn: JobData) -> list[str]:
    """画面が回答の下に出す案内（同じ順）。"""
    guardrail = " / ".join(turn.result.guardrail_warnings) if turn.result else ""
    found = (
        f"{GUARDRAIL_LABEL}: {guardrail}" if guardrail else "",
        turn.warning_message or "",
        attachment_notices_text(turn.attachment_notices),
    )
    return [text for text in found if text]


def db_admin_chat_export(
    data: DbAdminChatData, turns: Sequence[DbAdminChatTurn], *, single: bool
) -> ChatExport:
    return ChatExport(
        data.conversation.title,
        [
            ExportTurn(
                turn.question,
                asked_at=_time(turn.created_at),
                answers=[
                    ExportAnswer(
                        turn.explanation,
                        note="" if turn.explanation or turn.plan.statements else NO_SQL_NOTE,
                        model=turn.model,
                        created_at=_time(turn.generated_at),
                        # 画面と同じく、文ごとに分ける。
                        sql=[statement.sql for statement in turn.plan.statements],
                        warnings=turn.warnings,
                        notice=turn.notice or "",
                    )
                ],
            )
            for turn in turns
        ],
        single_answer=single,
    )


def _time(value: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if value else None
    except ValueError:
        return None
