"""別の DB 接続から同じ承認に対し承認と却下を同時に送る。"""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import anyio
import pytest
import test_builtin_runtime as scripted
import test_runtime_dispatch_oracle_live as dispatch
from agents.testing import assistant_message, function_call
from test_builtin_runtime import AGENT_ID, WRITE, _Calls, _create_run, _script

from app.features.agent import builtin_runtime
from app.features.agent.runtime import (
    AgentRuntimeOracleCheckpointRepository as Repository,
)
from app.features.agent.runtime import (
    ApprovalDecisionRequest,
    ApprovalStatus,
    RunEventType,
    RunStatus,
    get_runtime_repository,
    set_runtime_repository,
)

pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)
live_key = dispatch.live_key
recorded_calls = dispatch.recorded_calls
restore_policy = scripted.restore_tool_policy


@pytest.mark.parametrize("both_yes", [False, True], ids=["opposite", "duplicate"])
def test_opposite_decisions_have_one_effect(
    live_key: str, recorded_calls: _Calls, monkeypatch: pytest.MonkeyPatch, both_yes: bool
) -> None:
    original = get_runtime_repository()
    initial = Repository(checkpoint_key=live_key)
    initial.create_agent(next(a for a in original.list_agents() if a.id == AGENT_ID))
    _script(
        monkeypatch,
        [function_call(WRITE, {"query": "登録"}, call_id="call-write")],
        [assistant_message("確認しました。")],
    )
    try:
        set_runtime_repository(initial)
        run_id = _create_run("登録して")
        anyio.run(builtin_runtime.execute_run, run_id)
        [approval] = initial.get_run(run_id).approvals
        assert approval.status == ApprovalStatus.PENDING
        assert not recorded_calls.items
        ready = Barrier(2, timeout=15)
        allowed: list[str] = []

        def decide(yes: bool) -> ApprovalStatus:
            repo = Repository(checkpoint_key=live_key)
            ready.wait()
            state = repo.decide_approval(
                approval.id,
                ApprovalDecisionRequest(approved=yes, always_allow=yes),
                before_decision=(lambda current: allowed.append(current.id)) if yes else None,
            )
            return state.approvals[0].status

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(decide, [True, both_yes]))
        for _ in range(2):
            set_runtime_repository(Repository(checkpoint_key=live_key))
            anyio.run(builtin_runtime.resume_run, run_id)

        run = Repository(checkpoint_key=live_key).get_run(run_id)
        assert run.status == RunStatus.COMPLETED
        [event] = [e for e in run.events if e.type == RunEventType.APPROVAL_DECIDED]
        [stored] = run.approvals
        assert stored.status in (ApprovalStatus.APPROVED, ApprovalStatus.REJECTED)
        assert results == [stored.status, stored.status]
        approved = stored.status == ApprovalStatus.APPROVED
        assert event.payload["approved"] is approved
        assert allowed == ([run_id] if approved else [])
        if both_yes:
            assert approved
        assert [name for name, _, _ in recorded_calls.items] == ([WRITE] if approved else [])
    finally:
        set_runtime_repository(original)


@pytest.mark.usefixtures("restore_policy")
def test_approval_policy_and_checkpoint_commit_together(
    live_key: str, recorded_calls: _Calls, monkeypatch: pytest.MonkeyPatch
) -> None:
    """自動実行設定の書込み後に失敗しても、許可はメモリにも DB にも残らない。"""
    from app.features.agent.config import runtime_config_store
    from app.features.agent.control_plane_store import OracleItemStore
    from app.features.agent.runtime import RunState
    from app.settings import get_settings

    monkeypatch.setattr(get_settings(), "oracle_pool_max_connections", 1)

    original = get_runtime_repository()
    api = Repository(checkpoint_key=live_key)
    api.create_agent(next(a for a in original.list_agents() if a.id == AGENT_ID))
    runtime_config_store.patch_tool_policy(ask=[WRITE], allow=[])
    _script(monkeypatch, [function_call(WRITE, {"query": "登録"}, call_id="write")])
    observer = OracleItemStore()
    policy = OracleItemStore(connect_factory=lambda: pytest.fail("二重の接続取得"))
    try:
        set_runtime_repository(api)
        run_id = _create_run("登録して")
        anyio.run(builtin_runtime.execute_run, run_id)
        [approval] = api.get_run(run_id).approvals
        request = ApprovalDecisionRequest(approved=True, always_allow=True)

        facts: list[RunState] = []
        monkeypatch.setattr(api, "_record_fact_locked", facts.append)

        def save(_: RunState) -> None:
            runtime_config_store.allow_tool(
                WRITE,
                persist=lambda item: policy.put(
                    "tool_policy", live_key, {"allow": sorted(item.allow)}
                ),
            )

        def abort(run: RunState) -> None:
            save(run)
            raise RuntimeError("合成の中断")

        with pytest.raises(RuntimeError, match="合成の中断"):
            api.decide_approval(approval.id, request, before_decision=abort)

        def fail_projection(*_: object) -> None:
            raise RuntimeError("合成の書込み失敗")

        with monkeypatch.context() as m:
            m.setattr(api, "_write_projection_cursor", fail_projection)
            with pytest.raises(RuntimeError, match="合成の書込み失敗"):
                api.decide_approval(approval.id, request, before_decision=save)
        stored = Repository(checkpoint_key=live_key).get_run(run_id)
        assert stored.status == RunStatus.WAITING_APPROVAL
        assert stored.approvals[0].status == ApprovalStatus.PENDING
        assert live_key not in observer.load().get("tool_policy", {})
        assert WRITE not in runtime_config_store.get_tool_policy().allow
        assert api.get_run(run_id).approvals[0].status == ApprovalStatus.PENDING
        assert not facts
        api.decide_approval(approval.id, request, before_decision=save)
        assert [fact.id for fact in facts] == [run_id]
        assert observer.load()["tool_policy"][live_key]["allow"] == [WRITE]
        assert WRITE in runtime_config_store.get_tool_policy().allow
        assert (
            Repository(checkpoint_key=live_key).get_run(run_id).approvals[0].status
            == ApprovalStatus.APPROVED
        )
        assert not recorded_calls.items
    finally:
        set_runtime_repository(original)
        observer.delete("tool_policy", live_key)
