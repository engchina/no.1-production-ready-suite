"""承認の中断前後の主体と保存した根拠を実 Oracle と Agent API で確かめる。

Run はテスト固有の保存先から読み直す。ログインの保存先と RAG は合成のものを使う。
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterator
from dataclasses import dataclass, field

import pytest
import test_evidence_read_authz as access
import test_runtime_checkpoint_oracle_live as live
from httpx import Response
from mcp_support import FakeProductMcp
from security_support import client, login
from test_admin_operates_others import ASK_ARGUMENTS

from app.features.agent import router
from app.features.agent.confirmation import ConfirmationRequest, item_from_arguments
from app.features.agent.runtime import AgentRuntimeOracleCheckpointRepository as Repository
from app.features.agent.runtime import (
    RunCreateRequest,
    RunState,
    RunStatus,
    get_runtime_repository,
    set_runtime_repository,
)
from app.features.agent.runtime import runtime_repository as runs
from app.features.agent.tools import ToolCall, ToolResult
from app.security.permissions import APPROVALS_DECIDE, MENU_CHAT, MENU_HISTORY

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1", reason="隔離した Oracle でのみ実行する"
)
actors = access.people
oracle_key = live.checkpoint_key
source = access.rag


@dataclass
class Session:
    people: access.People
    key: str
    scheduled: list[RunState] = field(default_factory=list)

    def reopen(self) -> None:
        set_runtime_repository(Repository(checkpoint_key=self.key))

    def headers(self, actor: str = "owner") -> dict[str, str]:
        return login(self.people.logins[actor])

    def pause(
        self, *, evidence: bool = False, legacy: bool = False, multiple: bool = False
    ) -> RunState:
        p = self.people
        thread = None
        if legacy:
            first = runs.create_builtin_run(
                RunCreateRequest(goal="合成の質問", agent_id=p.agent_id),
                created_by_user_uuid=p.owner,
            )
            assert runs.begin_builtin_run(first.id)
            runs.complete_builtin_run(first.id, "合成の回答")
            thread = first.thread_id
        run = runs.create_builtin_run(
            RunCreateRequest(goal="別の質問", agent_id=p.agent_id, thread_id=thread),
            created_by_user_uuid=p.admin if legacy else p.owner,
            all_users=True,
        )
        assert runs.begin_builtin_run(run.id)
        if evidence:
            tool = "rag__rag_search"
            step, _ = runs.start_builtin_tool_step(
                run.id, ToolCall(name=tool, arguments={}, trace_id="search")
            )
            output = {
                "evidence": [access._evidence(access.READABLE), access._evidence(access.HIDDEN)]
            }
            runs.finish_builtin_tool_step(
                run.id, step, ToolResult(name=tool, success=True, output=output)
            )
        calls = [
            ToolCall(
                name="nl2sql__nl2sql_query",
                arguments={"question": f"確認{i}"},
                trace_id=f"call-{i}",
            )
            for i in range(2 if multiple else 1)
        ]
        state = json.dumps({"context": "private-checkpoint"}) if evidence else "{}"
        runs.request_builtin_approvals(run.id, calls, state=state)
        self.reopen()
        return runs.get_run(run.id)


def decide(
    run: RunState, headers: dict[str, str], *, index: int = 0, always: bool = False
) -> Response:
    return client.post(
        f"/api/approvals/{run.approvals[index].id}/decision",
        headers=headers,
        json={"approved": True, "always_allow": always, "decided_by": "合成の申告者"},
    )


@pytest.fixture
def session(
    actors: access.People, oracle_key: str, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Session]:
    original = get_runtime_repository()
    current = Session(actors, oracle_key)
    monkeypatch.setattr(router, "_schedule_builtin_run", current.scheduled.append)
    try:
        current.reopen()
        runs.create_agent(next(a for a in original.list_agents() if a.id == actors.agent_id))
        yield current
    finally:
        set_runtime_repository(original)


def test_admin_decision_rechecks_viewer_scope(session: Session, source: FakeProductMcp) -> None:
    run = session.pause(evidence=True)
    source.unreadable_documents = {access.HIDDEN}
    admin = session.headers("system_admin")
    response = decide(run, admin)
    assert response.status_code == 200, response.text
    assert access.HIDDEN not in response.text
    assert "private-checkpoint" not in response.text
    assert response.json()["data"]["metadata"]["_builtin_sdk_state"] == ""
    assert access.READABLE in response.text
    assert source.calls_of("rag_readable_documents")[-1]["claims"]["sub"] == session.people.admin
    session.reopen()
    saved = runs.get_run(run.id)
    assert access.HIDDEN_TEXT in saved.model_dump_json()
    assert "private-checkpoint" in saved.metadata["_builtin_sdk_state"]
    detail = client.get(f"/api/runs/{run.id}", headers=admin)
    assert detail.status_code == 200
    assert "private-checkpoint" not in detail.text and access.HIDDEN not in detail.text


def change_scope(s: Session, *permissions: str, allowed: bool = True) -> None:
    auth = s.people.auth
    role = auth.create_role(
        permissions, agent_ids=[s.people.agent_id if allowed else s.people.other_agent_id]
    )
    auth.store.users[s.people.owner].role_ids = [role.role_id]


def test_agent_removed_while_waiting_and_restored(session: Session) -> None:
    h = session.headers()
    run = session.pause()
    change_scope(session, *access.USER_PERMISSIONS, allowed=False)
    assert decide(run, h).status_code == 403
    assert not session.scheduled
    change_scope(session, *access.USER_PERMISSIONS)
    assert decide(run, h).status_code == 200
    session.reopen()
    assert runs.get_run(run.id).approvals[0].decided_by == session.people.logins["owner"]


def test_operator_cannot_decide_after_permission_loss(session: Session) -> None:
    h = session.headers()
    run = session.pause()
    change_scope(session, MENU_CHAT, MENU_HISTORY)
    assert decide(run, h).status_code == 403
    assert client.get(f"/api/runs/{run.id}", headers=h).status_code == 200
    assert client.post(f"/api/runs/{run.id}/cancel", headers=h).status_code == 200
    session.reopen()
    assert runs.get_run(run.id).status == RunStatus.CANCELLED


def test_decider_cannot_change_tool_policy(session: Session) -> None:
    run = session.pause()
    h = session.headers()
    assert decide(run, h, always=True).status_code == 403
    assert not session.scheduled
    assert decide(run, h).status_code == 200
    assert session.scheduled[-1].id == run.id


def test_disabled_actor_cannot_reuse_login(session: Session) -> None:
    h = session.headers()
    run = session.pause()
    session.people.auth.store.users[session.people.owner].status = "DISABLED"
    assert decide(run, h).status_code == 401
    assert not session.scheduled
    session.reopen()
    assert runs.get_run(run.id).approvals[0].status.value == "pending"


def test_peer_has_same_agent_but_no_access_to_pending_identity(session: Session) -> None:
    run = session.pause()
    h = session.headers("other")
    assert decide(run, h).status_code == 404
    assert client.post(f"/api/runs/{run.id}/resume", headers=h).status_code == 404
    assert not session.scheduled
    assert decide(run, session.headers("system_admin")).status_code == 200
    session.reopen()
    restored = runs.get_run(run.id)
    assert restored.created_by_user_uuid == session.people.owner
    assert restored.approvals[0].decided_by == session.people.logins["system_admin"]


def test_legacy_conversation_owner_cannot_decide_for_executor(session: Session) -> None:
    run = session.pause(legacy=True)
    h = session.headers()
    assert run.thread_owner_user_uuid == session.people.owner
    assert decide(run, h).status_code == 404
    assert decide(run, session.headers("system_admin")).status_code == 200
    session.reopen()
    assert client.post(f"/api/runs/{run.id}/resume", headers=h).status_code == 404
    assert client.post(f"/api/runs/{run.id}/cancel", headers=h).status_code == 200


def test_pending_sibling_prevents_partial_resume(session: Session) -> None:
    run = session.pause(multiple=True)
    h = session.headers()
    assert decide(run, h).status_code == 200
    session.reopen()
    blocked = client.post(f"/api/runs/{run.id}/resume", headers=h)
    assert blocked.status_code == 409
    assert "run_not_resumable" in blocked.text
    assert decide(run, session.headers("system_admin"), index=1).status_code == 200
    session.reopen()
    assert [a.decided_by for a in runs.get_run(run.id).approvals] == [
        session.people.logins["owner"],
        session.people.logins["system_admin"],
    ]
    assert client.post(f"/api/runs/{run.id}/resume", headers=h).status_code == 200


def test_admin_restores_creator_identity_after_operator_right_removed(session: Session) -> None:
    run = session.pause()
    h = session.headers()
    assert decide(run, h).status_code == 200
    session.reopen()
    session.scheduled.clear()
    change_scope(session, MENU_HISTORY, APPROVALS_DECIDE)
    assert client.post(f"/api/runs/{run.id}/resume", headers=h).status_code == 403
    assert not session.scheduled
    assert (
        client.post(
            f"/api/runs/{run.id}/resume", headers=session.headers("system_admin")
        ).status_code
        == 200
    )
    [resumed] = session.scheduled
    assert (resumed.id, resumed.thread_id, resumed.created_by_user_uuid) == (
        run.id,
        run.thread_id,
        session.people.owner,
    )


def test_replay_after_cancellation_is_admins_own_thread(session: Session) -> None:
    run = session.pause()
    h = session.headers("system_admin")
    assert client.post(f"/api/runs/{run.id}/cancel", headers=h).status_code == 200
    session.reopen()
    response = client.post(f"/api/runs/{run.id}/replay", headers=h)
    assert response.status_code == 200
    session.reopen()
    replay = runs.get_run(response.json()["data"]["id"])
    assert replay.metadata["replayed_from_run_id"] == run.id
    assert replay.created_by_user_uuid == replay.thread_owner_user_uuid == session.people.admin
    assert replay.thread_id != run.thread_id
    assert client.get(f"/api/runs/{replay.id}", headers=session.headers()).status_code == 404


def test_resume_after_evidence_scope_changes(session: Session, source: FakeProductMcp) -> None:
    run = session.pause(evidence=True)
    h = session.headers()
    assert access.HIDDEN_TEXT in decide(run, h).text
    session.reopen()
    source.unreadable_documents = {access.HIDDEN}
    response = client.post(f"/api/runs/{run.id}/resume", headers=h)
    assert response.status_code == 200
    assert access.HIDDEN not in response.text
    assert "private-checkpoint" not in response.text
    assert response.json()["data"]["metadata"]["_builtin_sdk_state"] == ""
    assert access.READABLE in response.text
    source.unreadable_documents = set()
    assert access.HIDDEN_TEXT in client.get(f"/api/runs/{run.id}", headers=h).text


def test_cancellation_does_not_return_revoked_evidence(
    session: Session, source: FakeProductMcp
) -> None:
    run = session.pause(evidence=True)
    source.unreadable_documents = {access.HIDDEN, access.READABLE}
    h = session.headers("system_admin")
    response = client.post(f"/api/runs/{run.id}/cancel", headers=h)
    assert response.status_code == 200
    assert access.HIDDEN_TEXT not in response.text and access.READABLE not in response.text
    session.reopen()
    assert runs.get_run(run.id).status == RunStatus.CANCELLED


def finished(s: Session, *, confirm: bool = False) -> RunState:
    run = s.pause(evidence=True)
    assert decide(run, s.headers()).status_code == 200
    s.reopen()
    assert runs.begin_builtin_resume(run.id)
    prompts = (
        [
            ConfirmationRequest(
                source="nl2sql", call_id="call-1", items=[item_from_arguments(ASK_ARGUMENTS)]
            )
        ]
        if confirm
        else []
    )
    runs.complete_builtin_run(run.id, "合成の回答", confirmations=prompts)
    s.reopen()
    return runs.get_run(run.id)


def test_owner_feedback_after_restoration_rechecks_access(
    session: Session, source: FakeProductMcp
) -> None:
    run = finished(session)
    source.unreadable_documents = {access.HIDDEN}
    response = client.put(
        f"/api/runs/{run.id}/feedback", headers=session.headers(), json={"rating": "helpful"}
    )
    assert response.status_code == 200
    assert access.HIDDEN_TEXT not in response.text and access.READABLE in response.text
    session.reopen()
    feedback = runs.get_run(run.id).feedback
    assert feedback and feedback.user_uuid == session.people.owner


def test_admin_review_uses_reviewer_scope(session: Session, source: FakeProductMcp) -> None:
    run = finished(session)
    source.unreadable_documents = {access.READABLE}
    response = client.put(
        f"/api/runs/{run.id}/admin-review",
        headers={**session.headers("system_admin"), "If-Match": '"unrated"'},
        json={"rating": "helpful"},
    )
    assert response.status_code == 200
    assert access.HIDDEN_TEXT in response.text and access.READABLE not in response.text
    assert source.calls_of("rag_readable_documents")[-1]["claims"]["sub"] == session.people.admin
    session.reopen()
    assert runs.get_run(run.id).feedback is None


def test_confirmation_followup_hides_revoked_source(
    session: Session, source: FakeProductMcp
) -> None:
    run = finished(session, confirm=True)
    source.unreadable_documents = {access.HIDDEN}
    url = f"/api/runs/{run.id}/confirmations/{run.confirmations[0].id}"
    assert (
        client.post(
            url, headers=session.headers("system_admin"), json={"action": "skip"}
        ).status_code
        == 403
    )
    response = client.post(url, headers=session.headers(), json={"action": "skip"})
    assert response.status_code == 200
    assert access.HIDDEN_TEXT not in response.text and access.READABLE in response.text
    session.reopen()
    followup = runs.get_run(response.json()["data"]["next_run"]["id"])
    assert (
        followup.thread_id == run.thread_id
        and followup.created_by_user_uuid == session.people.owner
    )


def test_unavailable_scope_service_withholds_every_source_on_decision(
    session: Session, source: FakeProductMcp
) -> None:
    run = session.pause(evidence=True)
    tools = source.servers["rag"].tools
    key = "rag_readable_documents"
    tools[key] = tools[key].__class__(
        name=key,
        description=key,
        input_model=tools[key].input_model,
        handler=access._failing_check,
        listed=False,
    )
    response = decide(run, session.headers())
    assert response.status_code == 200
    assert access.HIDDEN_TEXT not in response.text and access.READABLE not in response.text
    session.reopen()
    assert runs.get_run(run.id).status == RunStatus.QUEUED
