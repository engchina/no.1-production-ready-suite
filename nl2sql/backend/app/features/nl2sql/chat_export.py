"""DB 管理チャットを、Word・Excel の出力の中身にする（#7302）。

書式は `pr_system_settings.chat_export`。SQL の結果の行は会話に保存していないので入れない。
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

from pr_system_settings.chat_export import ChatExport, ExportAnswer, ExportTurn

from app.features.nl2sql.models import (
    DbAdminChatData,
    DbAdminChatTurn,
)

NO_SQL_NOTE = "SQL は生成しませんでした。"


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
