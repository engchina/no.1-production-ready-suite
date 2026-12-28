"""Agent の Run を、3 製品で共有する実行履歴の一覧（`PLATFORM_RUN_HISTORY`。#7353）に書く。"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime

from pr_system_settings.run_history.records import RunKind, RunRecord
from pr_system_settings.run_history.records import RunStatus as SharedRunStatus

from app.features.agent import run_facts
from app.features.agent.runtime import (
    DELETED_THREAD_METADATA_KEY,
    RunState,
    RunStatus,
    run_thread_owner,
)

_KINDS: dict[str, RunKind] = {
    run_facts.RUN_SOURCE_AUTOMATION: "automation",
    run_facts.RUN_SOURCE_MCP: "mcp",
    run_facts.RUN_SOURCE_EVALUATION: "evaluation",
}
_STATUSES: dict[RunStatus, SharedRunStatus] = {
    RunStatus.QUEUED: "queued",
    RunStatus.RUNNING: "running",
    RunStatus.WAITING_APPROVAL: "waiting",
    RunStatus.WAITING_CONFIRMATION: "waiting",
    RunStatus.COMPLETED: "succeeded",
    RunStatus.FAILED: "failed",
    RunStatus.CANCELLED: "cancelled",
}
# この process が動き始めた時刻。これより前の Run は、一覧を使い始める前の Run かもしれない。
_PROCESS_STARTED_AT = datetime.now(UTC)


def shared_run_record(run: RunState, *, agent_name: str = "") -> RunRecord:
    usage = run.usage
    finished_at = run_facts.run_finished_at(run)
    return RunRecord(
        product="agent",
        run_id=run.id,
        kind=_KINDS.get(run_facts.run_source(run.metadata), "chat"),
        status=_STATUSES[run.status],
        question=run.goal,
        started_at=run.created_at,
        target_name=agent_name,
        models=(usage.model,) if usage is not None and usage.model else (),
        total_tokens=usage.total_tokens if usage is not None else None,
        usage_measurement="complete" if usage is not None else None,
        executor_user_uuid=run.created_by_user_uuid,
        owner_user_uuid=run_thread_owner(run),
        conversation_deleted=DELETED_THREAD_METADATA_KEY in run.metadata,
        elapsed_ms=(
            max(0, int((finished_at - run.created_at).total_seconds() * 1000))
            if finished_at is not None
            else None
        ),
    )


class SharedRunHistorySink:
    """背景の書き込み（`run_facts_store.RunFactsWriter`）の保存先。"""

    def upsert(self, records: Sequence[RunRecord]) -> None:
        from app.security.service import get_security_service

        store = get_security_service().run_history
        store.upsert([row for row in records if row.started_at >= _PROCESS_STARTED_AT])
        # 起動時の書き直しと、前からある Run の変化。一覧を使い始める前の Run は足さない。
        store.upsert(
            [row for row in records if row.started_at < _PROCESS_STARTED_AT], known_only=True
        )


__all__ = ["SharedRunHistorySink", "shared_run_record"]
