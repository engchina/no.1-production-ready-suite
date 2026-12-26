"""ツールの実行を共通の監査ログの「AI の実行」に 1 回だけ残す（#7232）。"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pr_system_settings.audit_log.records import AuditLogEntry, AuditLogQuery
from pytest import MonkeyPatch
from security_support import enable_production_auth

from app.features.agent import tool_audit
from app.features.agent.runtime import (
    AgentRuntimeRepository,
    ApprovalDecisionRequest,
    RunCreateRequest,
    RunState,
    RunStatus,
)
from app.features.agent.tools import ToolCall, ToolResult
from app.main import app
from app.security.domain import LOCAL_DEBUG_USER_UUID
from app.security.service import get_security_service

ARGUMENT = "synthetic-argument-7232"
OUTPUT = "synthetic-output-7232"
ERROR = "synthetic-error-7232"
CALL = ToolCall(name="nl2sql__nl2sql_query", arguments={"question": ARGUMENT}, trace_id="call-1")


@pytest.fixture
def repository() -> AgentRuntimeRepository:
    return AgentRuntimeRepository()


def _start(repository: AgentRuntimeRepository, user: str | None = LOCAL_DEBUG_USER_UUID) -> str:
    run = repository.create_builtin_run(
        RunCreateRequest(goal="合成の質問", agent_id="default"), created_by_user_uuid=user
    )
    assert repository.begin_builtin_run(run.id) is not None
    return run.id


def _result(success: bool = True, **values: Any) -> ToolResult:
    return ToolResult(
        name=CALL.name,
        success=success,
        output={"text": OUTPUT} if success else None,
        error=None if success else ERROR,
        error_code=None if success else "synthetic.failed",
        duration_ms=12,
        **values,
    )


def _execute(repository: AgentRuntimeRepository, run_id: str, result: ToolResult) -> None:
    step_id, _context = repository.start_builtin_tool_step(run_id, CALL)
    repository.finish_builtin_tool_step(run_id, step_id, result)


def _entries() -> list[AuditLogEntry]:
    tool_audit.flush()
    return list(get_security_service().audit_log.iterate(AuditLogQuery(category="ai")))[::-1]


def _waiting(repository: AgentRuntimeRepository) -> tuple[str, str]:
    run_id = _start(repository)
    waiting = repository.request_builtin_approvals(run_id, [CALL], state="{}")
    return run_id, waiting.approvals[0].id


def test_each_execution_is_one_row_without_arguments_results_or_error_text(
    repository: AgentRuntimeRepository,
) -> None:
    run_id = _start(repository)
    _execute(repository, run_id, _result(guardrail_warnings=["masked:a", "masked:b"]))
    _execute(repository, run_id, _result(success=False))
    repository.complete_builtin_run(run_id, "合成の回答")

    [agent] = [item for item in repository.list_agents() if item.id == "default"]
    completed, failed = _entries()
    for entry in (completed, failed):
        assert (entry.action, entry.product, entry.operation) == ("tool_call", "agent", CALL.name)
        assert (entry.target_id, entry.target_name) == (run_id, agent.name)
        assert entry.user_uuid == LOCAL_DEBUG_USER_UUID
        assert entry.login_user_id and entry.user_name
        assert (entry.http_method, entry.route) == ("-", "-")
        assert not any(text in repr(entry) for text in (ARGUMENT, OUTPUT, ERROR))
    assert completed.result == "success"
    assert completed.detail == {"step_status": "completed", "duration_ms": 12, "warnings": 2}
    assert failed.result == "failure"
    assert failed.detail == {
        "step_status": "failed",
        "duration_ms": 12,
        "error_code": "synthetic.failed",
    }


def test_the_row_shows_the_title_of_the_tool(repository: AgentRuntimeRepository) -> None:
    run_id = _start(repository)
    repository.note_builtin_tool_titles(run_id, {CALL.name: "データへの質問"})
    _execute(repository, run_id, _result())
    [entry] = _entries()
    assert (entry.operation, entry.detail["tool_name"]) == ("データへの質問", CALL.name)


def test_the_row_has_the_names_of_the_user_who_started_the_run(
    monkeypatch: MonkeyPatch, repository: AgentRuntimeRepository
) -> None:
    user = enable_production_auth(monkeypatch).create_user("synthetic-user")
    _execute(repository, _start(repository, user.user_uuid), _result())
    [entry] = _entries()
    assert (entry.user_uuid, entry.login_user_id, entry.user_name) == (
        user.user_uuid,
        user.login_user_id,
        user.display_name,
    )


def test_approved_execution_is_recorded_once_when_it_finishes(
    repository: AgentRuntimeRepository,
) -> None:
    run_id, approval_id = _waiting(repository)
    repository.decide_approval(approval_id, ApprovalDecisionRequest(approved=True))
    assert _entries() == []
    assert repository.begin_builtin_resume(run_id) is not None
    _execute(repository, run_id, _result())
    [entry] = _entries()
    assert entry.detail["approval_status"] == "approved"
    assert entry.detail["step_status"] == "completed"


def _reject(repository: AgentRuntimeRepository) -> str:
    run_id, approval_id = _waiting(repository)
    rejected = ApprovalDecisionRequest(approved=False)
    repository.decide_approval(approval_id, rejected)
    # 同じ判断をもう一度送っても増えない。
    repository.decide_approval(approval_id, rejected)
    return run_id


def _cancel_waiting(repository: AgentRuntimeRepository) -> str:
    run_id, _approval_id = _waiting(repository)
    repository.cancel_run(run_id)
    return run_id


def _cancel_running(repository: AgentRuntimeRepository) -> str:
    run_id = _start(repository)
    step_id, _context = repository.start_builtin_tool_step(run_id, CALL)
    repository.cancel_run(run_id)
    # 結果は取消の後に届く。取消と結果の両方では残さない。
    repository.finish_builtin_tool_step(run_id, step_id, _result(success=False))
    return run_id


def _interrupt(repository: AgentRuntimeRepository) -> str:
    run_id = _start(repository)
    repository.start_builtin_tool_step(run_id, CALL)
    assert repository.fail_interrupted_runs() == [run_id]
    assert repository.fail_interrupted_runs() == []
    return run_id


def _dry_run(repository: AgentRuntimeRepository) -> str:
    run_id = _start(repository)
    repository.record_builtin_dry_run_steps(run_id, [CALL])
    return run_id


def _unattended(repository: AgentRuntimeRepository) -> str:
    run_id = _start(repository)
    repository.record_builtin_unattended_skips(run_id, [CALL])
    return run_id


@pytest.mark.parametrize(
    ("scenario", "detail"),
    [
        (_reject, {"step_status": "cancelled", "approval_status": "rejected"}),
        (_cancel_waiting, {"step_status": "cancelled", "approval_status": "cancelled"}),
        (_cancel_running, {"step_status": "failed", "error_code": "synthetic.failed"}),
        (_interrupt, {"step_status": "failed"}),
        (_dry_run, {"step_status": "cancelled", "error_code": "evaluation.dry_run"}),
        (_unattended, {"step_status": "cancelled", "error_code": "automation.approval_required"}),
    ],
)
def test_calls_that_did_not_complete_are_one_failure_row(
    repository: AgentRuntimeRepository,
    scenario: Callable[[AgentRuntimeRepository], str],
    detail: dict[str, str],
) -> None:
    run_id = scenario(repository)
    [entry] = _entries()
    assert (entry.target_id, entry.operation, entry.result) == (run_id, CALL.name, "failure")
    assert detail.items() <= entry.detail.items()
    assert ARGUMENT not in repr(entry)


@pytest.mark.parametrize("broken", ["entry", "record", "names"])
def test_a_failing_audit_does_not_stop_the_run(
    monkeypatch: MonkeyPatch, repository: AgentRuntimeRepository, broken: str
) -> None:
    def fail(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("synthetic audit failure")

    user = enable_production_auth(monkeypatch).create_user("synthetic-user")
    service = get_security_service()
    if broken == "entry":
        monkeypatch.setattr(tool_audit, "_entry", fail)
    elif broken == "record":
        monkeypatch.setattr(service.audit_log, "record", fail)
    else:
        monkeypatch.setattr(service, "display_identities", fail)

    run_id = _start(repository, user.user_uuid)
    _execute(repository, run_id, _result())
    finished: RunState = repository.complete_builtin_run(run_id, "合成の回答")

    assert finished.status == RunStatus.COMPLETED
    # 名前だけ引けないときは、UUID で残す。
    assert [entry.user_uuid for entry in _entries()] == (
        [user.user_uuid] if broken == "names" else []
    )


@pytest.mark.parametrize("path", ["/api/audit/tool-calls", "/api/audit/tool-calls.csv"])
def test_the_agent_only_audit_api_is_gone(path: str) -> None:
    assert path not in app.openapi()["paths"]
    assert TestClient(app).get(path).status_code == 404
