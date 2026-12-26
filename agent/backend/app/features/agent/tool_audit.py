"""ツールの実行を 3 製品共通の監査ログ（「AI の実行」）に残す（#7232）。

Runtime repository が、ツールの step の終わりの状態が決まった所で `record_tool_steps` を呼ぶ。
ここでは行を作って渡すだけで、利用者の名前の照会と書き込みは別の thread が行う（Run を待たせない・
止めない）。引数・結果・エラーの本文は記録しない（実行履歴の詳細にある）。
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from pr_system_settings.audit_log.records import AuditLogEntry

from app.security.dependencies import local_debug_principal
from app.security.domain import LOCAL_DEBUG_USER_UUID
from app.security.service import get_security_service

if TYPE_CHECKING:
    from app.features.agent.runtime import RunState, RunStep

logger = logging.getLogger(__name__)

# 1 本だけ（行の順を保つ）。thread は最初の記録のときに始まる。
_writer = ThreadPoolExecutor(max_workers=1, thread_name_prefix="agent-tool-audit")


def record_tool_steps(run: RunState, steps: Iterable[RunStep], *, agent_name: str) -> None:
    """終わった step を 1 つにつき 1 行残す（Runtime repository の lock の中から呼ぶ）。"""
    try:
        for step in steps:
            _writer.submit(_write, _entry(run, step, agent_name))
    except Exception:  # 監査の失敗で Run を止めない
        logger.error("agent_tool_audit_lost", extra={"run_id": run.id}, exc_info=True)


def flush(timeout: float | None = None) -> None:
    """渡した行が監査ログの書き手に届くまで待つ（終了の前とテスト）。"""
    try:
        _writer.submit(lambda: None).result(timeout)
    except TimeoutError:
        logger.error("agent_tool_audit_not_flushed")


def close(timeout: float = 5.0) -> None:
    """残りの行を書いてから、監査ログの書き手を止める（process の終わり）。"""
    flush(timeout)
    get_security_service().audit_log.close()


def _entry(run: RunState, step: RunStep, agent_name: str) -> AuditLogEntry:
    # 遅延 import（この module は runtime から読まれる）。
    from app.features.agent.chat_progress import tool_titles
    from app.features.agent.run_facts import RUN_SOURCE_MCP, run_source
    from app.features.agent.runtime import MCP_API_KEY_NAME_KEY, StepStatus

    result = step.tool_result
    approval = next((item for item in run.approvals if item.id == step.approval_id), None)
    name = step.tool_call.name if step.tool_call is not None else step.kind
    # 画面には表示名（MCP の title）を出し、内部名は detail に残す。表示名が無ければ内部名だけ。
    title = tool_titles(run).get(name)
    detail: dict[str, Any] = {
        "tool_name": name if title else None,
        "step_status": step.status.value,
        "approval_status": approval.status.value if approval is not None else None,
        "duration_ms": result.duration_ms if result is not None else None,
        "error_code": result.error_code if result is not None else None,
        "warnings": len(result.guardrail_warnings) or None if result is not None else None,
    }
    from_mcp = run_source(run.metadata) == RUN_SOURCE_MCP
    return AuditLogEntry(
        category="ai",
        action="tool_call",
        product="agent",
        operation=title or name,
        result="success" if step.status == StepStatus.COMPLETED else "failure",
        # 要求の外の処理なので、API の無い行にする。
        http_method="-",
        route="-",
        occurred_at=step.completed_at or datetime.now(UTC),
        target_id=run.id,
        target_name=agent_name,
        user_uuid=run.created_by_user_uuid or "",
        api_key_name=str(run.metadata.get(MCP_API_KEY_NAME_KEY) or "") if from_mcp else "",
        detail={key: value for key, value in detail.items() if value is not None},
    )


def _write(entry: AuditLogEntry) -> None:
    try:
        get_security_service().audit_log.record(_with_user_names(entry))
    except Exception:  # 監査の失敗で Run を止めない
        logger.error("agent_tool_audit_lost", extra={"run_id": entry.target_id}, exc_info=True)


def _with_user_names(entry: AuditLogEntry) -> AuditLogEntry:
    """Run を始めた利用者のログイン ID と表示名を足す（引けなければ UUID だけで残す）。"""
    if not entry.user_uuid:
        return entry
    if entry.user_uuid == LOCAL_DEBUG_USER_UUID:
        local = local_debug_principal()
        return replace(entry, login_user_id=local.login_user_id, user_name=local.display_name)
    try:
        identities = get_security_service().display_identities([entry.user_uuid])
    except Exception:  # 名前は補助。UUID は残す
        logger.warning("agent_tool_audit_user_unavailable", exc_info=True)
        return entry
    user = identities.get(entry.user_uuid)
    if user is None:
        return entry
    return replace(entry, login_user_id=user.login_user_id, user_name=user.display_name)
