"""独立した接続での取得競合と、承認・取消を挟む実行の復元（#6951・#6960）。"""

from __future__ import annotations

import json
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import anyio
import httpx
import pytest
import test_builtin_runtime as scripted
import test_external_write_outcome as writes
import test_runtime_checkpoint_oracle_live as checkpoints
import test_tool_call_boundary as boundary
from agents.testing import assistant_message, function_call
from test_builtin_runtime import AGENT_ID, WRITE, _Calls, _create_run, _script

from app.features.agent import builtin_runtime, external_writes, run_claim
from app.features.agent.runtime import (
    AgentRuntimeOracleCheckpointRepository as Repository,
)
from app.features.agent.runtime import (
    ApprovalDecisionRequest,
    ApprovalStatus,
    RunCreateRequest,
    RunEventType,
    RunState,
    RunStatus,
    StepStatus,
    get_runtime_repository,
    set_runtime_repository,
)
from app.features.agent.tools import OPERATION_KEY_META, ToolCall, ToolInvocationContext

ticket_server = writes.server
parallel_calls = boundary.calls
live_key = checkpoints.checkpoint_key
recorded_calls = scripted.calls

pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)


def test_only_one_dispatcher_claims_the_run(live_key: str) -> None:
    api = Repository(checkpoint_key=live_key)
    workers = [Repository(checkpoint_key=live_key) for _ in range(2)]
    run = api.create_builtin_run(RunCreateRequest(goal="合成の質問", agent_id="default"))
    ready = Barrier(2, timeout=15)

    def acquire(index: int) -> RunState | None:
        ready.wait()
        return workers[index].claim_control_plane_run(f"worker-{index}", lease_seconds=60)

    with ThreadPoolExecutor(max_workers=2) as pool:
        claims = list(pool.map(acquire, range(2)))
    [(winner, claimed)] = [(i, item) for i, item in enumerate(claims) if item is not None]
    assert claimed.id == run.id
    claim = run_claim.claim_of(run.id, claimed.metadata)
    assert claim is not None
    assert workers[winner].begin_builtin_run(run.id, claim=claim) is not None
    assert workers[1 - winner].begin_builtin_run(run.id, claim=claim) is None
    stored = Repository(checkpoint_key=live_key).get_run(run.id)
    assert stored.status == RunStatus.RUNNING
    [event] = [e for e in stored.events if e.type == RunEventType.RUNTIME_DISPATCH_CLAIMED]
    assert event.payload["worker_id"] == f"worker-{winner}"


@pytest.mark.parametrize("decision", ["approve", "reject", "cancel"])
def test_resume_after_reload_does_not_repeat_the_write(
    live_key: str, recorded_calls: _Calls, monkeypatch: pytest.MonkeyPatch, decision: str
) -> None:
    """SDK の中断を保存し、別接続で判断してから二度再開する。外部モデルと送信先は固定する。"""
    original = get_runtime_repository()
    initial = Repository(checkpoint_key=live_key)
    initial.create_agent(next(agent for agent in original.list_agents() if agent.id == AGENT_ID))
    _script(
        monkeypatch,
        [function_call(WRITE, {"query": "登録"}, call_id="call-write")],
        [assistant_message("確認しました。")],
    )
    try:
        set_runtime_repository(initial)
        run_id = _create_run("登録して")
        anyio.run(builtin_runtime.execute_run, run_id)
        pending = Repository(checkpoint_key=live_key).get_run(run_id)
        assert pending.status == RunStatus.WAITING_APPROVAL
        assert not recorded_calls.items
        [approval] = pending.approvals
        request = ApprovalDecisionRequest(approved=decision != "reject")

        def fail_setting(_run: RunState) -> None:
            raise RuntimeError("合成の設定保存失敗")

        api = Repository(checkpoint_key=live_key)
        with pytest.raises(RuntimeError, match="合成の設定保存失敗"):
            api.decide_approval(approval.id, request, before_decision=fail_setting)
        api = Repository(checkpoint_key=live_key)
        assert api.get_run(run_id).approvals[0].status == ApprovalStatus.PENDING
        if decision == "cancel":
            api.cancel_run(run_id)
        # 取消後に届いた承認や、応答を受け取れず同じ決定を再送した場合も確認する。
        for _ in range(2):
            Repository(checkpoint_key=live_key).decide_approval(approval.id, request)
        for _ in range(2):
            set_runtime_repository(Repository(checkpoint_key=live_key))
            anyio.run(builtin_runtime.resume_run, run_id)

        stored = Repository(checkpoint_key=live_key).get_run(run_id)
        [step] = stored.steps
        [final] = stored.approvals
        assert step.id == approval.step_id
        decisions = [e for e in stored.events if e.type == RunEventType.APPROVAL_DECIDED]
        assert len(decisions) == (0 if decision == "cancel" else 1)
        assert stored.status == (
            RunStatus.CANCELLED if decision == "cancel" else RunStatus.COMPLETED
        )
        if decision == "approve":
            assert final.status == ApprovalStatus.APPROVED
            assert step.status == StepStatus.COMPLETED
            assert [(name, args) for name, args, _ in recorded_calls.items] == [
                (WRITE, {"query": "登録"})
            ]
        else:
            assert final.status == (
                ApprovalStatus.REJECTED if decision == "reject" else ApprovalStatus.CANCELLED
            )
            assert step.status == StepStatus.CANCELLED
            assert not recorded_calls.items
    finally:
        set_runtime_repository(original)


def test_cancel_during_parallel_reads_stops_queued_write(
    live_key: str, parallel_calls: boundary._Calls, monkeypatch: pytest.MonkeyPatch
) -> None:
    """2 件の読み取り中に別の接続から取り消し、同じ応答の書き込みを止める。"""
    original = get_runtime_repository()
    worker = Repository(checkpoint_key=live_key)
    worker.create_agent(next(a for a in original.list_agents() if a.id == boundary.AGENT_ID))
    try:
        set_runtime_repository(worker)
        model = boundary._script(
            monkeypatch,
            [
                function_call(name, {"count": n}, call_id=f"call-{n}")
                for n, name in enumerate([boundary.READ, boundary.READ, boundary.WRITE], 1)
            ],
            [assistant_message("確認しました。")],
        )
        run_id = boundary._create_run()

        at_cancel: list[RunState] = []

        def cancel() -> None:
            # イベントループから積まれた両方の開始記録が保存された後に取り消す。
            worker.flush_writes()
            api = Repository(checkpoint_key=live_key)
            at_cancel.append(api.cancel_run(run_id, cancelled_by="operator"))

        reads = Barrier(2, action=cancel, timeout=15)

        def wait_for_cancel(_context: ToolInvocationContext) -> None:
            reads.wait()

        parallel_calls.on_read = wait_for_cancel
        anyio.run(builtin_runtime.execute_run, run_id)

        stored = Repository(checkpoint_key=live_key).get_run(run_id)
        assert stored.status == RunStatus.CANCELLED
        [event] = [e for e in stored.events if e.type == RunEventType.RUN_CANCELLED]
        [snapshot] = at_cancel
        assert event == snapshot.events[-1]
        assert event.payload["cancelled_by"] == "operator"
        assert len(snapshot.steps) == 2
        assert event.payload["in_flight_step_ids"] == [step.id for step in snapshot.steps]
        assert len(parallel_calls.of(boundary.READ)) == 2
        assert not parallel_calls.of(boundary.WRITE)
        assert len(model.calls) == 1
    finally:
        set_runtime_repository(original)


def test_interrupted_write_stays_unknown_after_two_restarts(live_key: str) -> None:
    """送信前の記録だけが残った場合、復元を繰り返しても結果不明の記録を失わない。"""
    worker = Repository(checkpoint_key=live_key)
    run = worker.create_builtin_run(RunCreateRequest(goal="合成の質問", agent_id="default"))
    assert worker.begin_builtin_run(run.id) is not None
    worker.start_builtin_tool_step(
        run.id,
        ToolCall(
            name=writes.FUNCTION, arguments=writes.ARGS, trace_id="call-1", operation_key="op_test"
        ),
    )
    worker.flush_writes()
    first = Repository(checkpoint_key=live_key)
    assert first.fail_interrupted_runs() == [run.id]
    second = Repository(checkpoint_key=live_key)
    assert second.fail_interrupted_runs() == []
    stored = second.get_run(run.id)
    assert stored.status == RunStatus.FAILED
    [event] = [e for e in stored.events if e.type == RunEventType.RUNTIME_FAILED]
    assert event.payload["source"] == "startup"
    [step] = stored.steps
    assert step.status == StepStatus.FAILED
    assert external_writes.step_outcome_unknown(step)
    assert step.tool_result is not None
    assert step.tool_result.error_details["operation_key"] == "op_test"


@pytest.mark.parametrize("approve", [True, False], ids=["approve", "reject"])
def test_timeout_after_write_requires_persisted_approval_for_retry(
    live_key: str, ticket_server: writes._TicketMcp, monkeypatch: pytest.MonkeyPatch, approve: bool
) -> None:
    """相手の反映後に応答を失い、DB からの復元後に再送を判断する。"""
    original = get_runtime_repository()
    worker = Repository(checkpoint_key=live_key)
    worker.create_agent(next(a for a in original.list_agents() if a.id == writes.AGENT_ID))
    ticket_server.dedupe = True
    ticket_server.after_apply.append(httpx.ReadTimeout("合成の応答の喪失"))
    writes._script(
        monkeypatch,
        [function_call(writes.FUNCTION, writes.ARGS, call_id="call-1")],
        [function_call(writes.FUNCTION, writes.ARGS, call_id="call-2")],
        [assistant_message("確認を終了しました。")],
    )
    try:
        set_runtime_repository(worker)
        run_id = writes._create_run()
        anyio.run(builtin_runtime.execute_run, run_id)
        api = Repository(checkpoint_key=live_key)
        assert api.fail_interrupted_runs() == []
        waiting = api.get_run(run_id)
        assert waiting.status == RunStatus.WAITING_APPROVAL
        [approval] = waiting.approvals
        [(_, key)] = ticket_server.received
        assert key and len(ticket_server.applied) == 1
        first = waiting.steps[0]
        assert first.tool_call and first.tool_call.operation_key == key
        assert first.tool_result and first.tool_result.error_code == "mcp.timeout"
        assert external_writes.step_outcome_unknown(first)

        api.decide_approval(approval.id, ApprovalDecisionRequest(approved=approve))
        for _ in range(2):
            set_runtime_repository(Repository(checkpoint_key=live_key))
            anyio.run(builtin_runtime.resume_run, run_id)

        stored = Repository(checkpoint_key=live_key).get_run(run_id)
        assert len(ticket_server.applied) == 1
        assert ticket_server.received == [(writes.ARGS, key)] * (2 if approve else 1)
        [retry] = [step for step in stored.steps if step.approval_id == approval.id]
        if approve:
            assert stored.status == RunStatus.COMPLETED
            assert retry.tool_result and retry.tool_result.success
            assert retry.tool_result.audit_metadata["operation_key"] == key
            assert (
                external_writes.unresolved_unknown(stored.steps, writes.FUNCTION, writes.ARGS)
                is None
            )
        else:
            assert retry.status == StepStatus.CANCELLED
            assert (
                external_writes.unresolved_unknown(stored.steps, writes.FUNCTION, writes.ARGS)
                is not None
            )
    finally:
        set_runtime_repository(original)


def test_retry_before_delivery_uses_the_committed_operation_key(
    live_key: str, ticket_server: writes._TicketMcp, monkeypatch: pytest.MonkeyPatch
) -> None:
    """初回送信時に別の接続で記録を読み、接続失敗後の再試行でも同じ操作かを確認する。"""
    original = get_runtime_repository()
    worker = Repository(checkpoint_key=live_key)
    worker.create_agent(next(a for a in original.list_agents() if a.id == writes.AGENT_ID))
    writes._script(
        monkeypatch,
        [function_call(writes.FUNCTION, writes.ARGS, call_id="call-1")],
        [assistant_message("確認を終了しました。")],
    )
    try:
        set_runtime_repository(worker)
        run_id = writes._create_run()
        handle = ticket_server.handle
        attempts: list[tuple[str, RunState]] = []

        def disconnect_once(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content)
            if body["method"] == "tools/call":
                key = body["params"]["_meta"][OPERATION_KEY_META]
                attempts.append((key, Repository(checkpoint_key=live_key).get_run(run_id)))
                if len(attempts) == 1:
                    raise httpx.ConnectError("合成の接続失敗")
            return handle(request)

        monkeypatch.setattr(ticket_server, "handle", disconnect_once)
        anyio.run(builtin_runtime.execute_run, run_id)
        [(args, key)] = ticket_server.received
        assert args == writes.ARGS and key
        assert len(ticket_server.applied) == 1
        assert [sent for sent, _ in attempts] == [key, key]
        stored = Repository(checkpoint_key=live_key).get_run(run_id)
        assert stored.status == RunStatus.COMPLETED
        [completed] = stored.steps
        assert completed.status == StepStatus.COMPLETED
        for _, snapshot in attempts:
            [pending] = snapshot.steps
            assert pending.id == completed.id
            assert pending.status == StepStatus.RUNNING and pending.tool_result is None
            assert pending.tool_call and pending.tool_call.operation_key == key
    finally:
        set_runtime_repository(original)
