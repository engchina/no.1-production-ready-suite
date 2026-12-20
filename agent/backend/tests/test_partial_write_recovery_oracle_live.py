"""複数の外部書込のうち、応答が途切れた操作だけを承認後に再確認する。"""

import os

import anyio
import httpx
import pytest
import test_external_write_outcome as writes
import test_runtime_checkpoint_oracle_live as checkpoints
from agents.testing import assistant_message, function_call

from app.features.agent import builtin_runtime, external_writes
from app.features.agent.runtime import (
    AgentRuntimeOracleCheckpointRepository as Repository,
)
from app.features.agent.runtime import (
    ApprovalDecisionRequest,
    RunStatus,
    get_runtime_repository,
    set_runtime_repository,
)

ticket_server = writes.server
live_key = checkpoints.checkpoint_key

pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合テストだけで実行する"
)


def test_reconcile_only_uncertain_operation(
    live_key: str, ticket_server: writes._TicketMcp, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = get_runtime_repository()
    worker = Repository(checkpoint_key=live_key)
    worker.create_agent(next(a for a in original.list_agents() if a.id == writes.AGENT_ID))
    first = {"title": "合成操作A"}
    second = {"title": "合成操作B"}
    ticket_server.dedupe = True
    handle = ticket_server.handle

    def drop_second_response(request: httpx.Request) -> httpx.Response:
        before = len(ticket_server.received)
        response = handle(request)
        if before == 1 and len(ticket_server.received) == 2:
            raise httpx.ReadTimeout("二つ目の応答が届きません")
        return response

    monkeypatch.setattr(ticket_server, "handle", drop_second_response)
    writes._script(
        monkeypatch,
        [function_call(writes.FUNCTION, first, call_id="first")],
        [function_call(writes.FUNCTION, second, call_id="second")],
        [function_call(writes.FUNCTION, second, call_id="recover")],
        [assistant_message("二つの操作を確認しました。")],
    )
    try:
        set_runtime_repository(worker)
        run_id = writes._create_run()
        anyio.run(builtin_runtime.execute_run, run_id)
        api = Repository(checkpoint_key=live_key)
        state = api.get_run(run_id)
        assert state.status == RunStatus.WAITING_APPROVAL
        [approval] = state.approvals
        [(_, a), (_, b)] = ticket_server.received
        assert a and b and a != b
        assert external_writes.unresolved_unknown(state.steps, writes.FUNCTION, first) is None
        assert external_writes.unresolved_unknown(state.steps, writes.FUNCTION, second) is not None
        assert state.steps[0].tool_result and state.steps[0].tool_result.success
        api.decide_approval(approval.id, ApprovalDecisionRequest(approved=True))
        for _ in range(2):
            set_runtime_repository(Repository(checkpoint_key=live_key))
            anyio.run(builtin_runtime.resume_run, run_id)
        saved = Repository(checkpoint_key=live_key).get_run(run_id)
        assert saved.status == RunStatus.COMPLETED
        assert ticket_server.received == [(first, a), (second, b), (second, b)]
        assert ticket_server.applied == [{**first, "_key": a}, {**second, "_key": b}]
        assert external_writes.unresolved_unknown(saved.steps, writes.FUNCTION, second) is None
    finally:
        set_runtime_repository(original)
