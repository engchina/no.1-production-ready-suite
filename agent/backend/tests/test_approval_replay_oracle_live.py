"""承認応答の切断・再送を実 HTTP と Oracle で検証する。認証済み利用者とモデルは合成する。"""

from __future__ import annotations

import asyncio
import os
import socket
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from threading import Event, Thread
from urllib.parse import urlsplit

import anyio
import httpx
import pytest
import test_builtin_runtime as scripted
import test_runtime_dispatch_oracle_live as dispatch
import uvicorn
from agents.testing import assistant_message, function_call
from fastapi import FastAPI
from starlette.types import Message, Receive, Scope, Send
from test_builtin_runtime import AGENT_ID, USER_UUID, WRITE, _Calls, _create_run, _script

import app.features.agent.router as api
from app.features.agent import builtin_runtime, control_plane_store
from app.features.agent.config import runtime_config_store
from app.features.agent.control_plane_store import ControlPlaneStoreError, OracleItemStore
from app.features.agent.runtime import AgentRuntimeOracleCheckpointRepository as Repository
from app.features.agent.runtime import (
    ApprovalStatus,
    RunEventType,
    RunState,
    RunStatus,
    get_runtime_repository,
    set_runtime_repository,
)
from app.security.domain import Principal
from app.security.permissions import ADMIN, APPROVALS_DECIDE
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)
live_key = dispatch.live_key
recorded_calls = dispatch.recorded_calls
restore_policy = scripted.restore_tool_policy


def _actor(name: str) -> Principal:
    return Principal(
        user_uuid="peer" if name == "peer" else USER_UUID,
        login_user_id=name,
        display_name="合成利用者",
        status="ACTIVE",
        force_password_change=False,
        role_codes=[],
        permissions={"admin": {ADMIN}, "viewer": set()}.get(name, {APPROVALS_DECIDE}),
        allowed_agent_ids=frozenset() if name == "outside" else frozenset({AGENT_ID}),
        session_id="synthetic",
        csrf_token_hash="",
    )


@dataclass
class Pending:
    key: str
    run_id: str
    url: str
    disconnected: Event
    calls: _Calls

    def state(self) -> RunState:
        return Repository(checkpoint_key=self.key).get_run(self.run_id)

    def send(
        self, choice: str, *, actor: str = "admin", status: int = 200, disconnect: bool = False
    ) -> None:
        with (
            httpx.Client(timeout=20, trust_env=False) as client,
            client.stream(
                "POST",
                self.url,
                headers={"actor": actor, "disconnect": str(int(disconnect))},
                json={
                    "approved": choice in {"yes", "always"},
                    "always_allow": choice in {"always", "reject-always"},
                    "decided_by": "偽の決定者",
                    "comment": choice,
                },
            ) as result,
        ):
            assert result.status_code == status
            if not disconnect:
                result.read()
                if status == 200:
                    assert result.json()["data"]["id"] == self.run_id
        if disconnect:
            assert self.disconnected.wait(10)
            # 応答本文を受け取れなくても、確定済みの判断は新しい接続から読める。
            assert self.state().status == RunStatus.QUEUED
            set_runtime_repository(Repository(checkpoint_key=self.key))

    def finish(self, choice: str, *, actor: str = "admin") -> None:
        set_runtime_repository(Repository(checkpoint_key=self.key))
        anyio.run(builtin_runtime.resume_run, self.run_id)
        run = self.state()
        assert run.status == RunStatus.COMPLETED
        [event] = [e for e in run.events if e.type == RunEventType.APPROVAL_DECIDED]
        [approval] = run.approvals
        approved = choice in {"yes", "always"}
        assert approval.status == (ApprovalStatus.APPROVED if approved else ApprovalStatus.REJECTED)
        assert approval.decided_by == actor
        assert event.payload["comment"] == choice
        assert event.payload["approved"] is approved
        assert event.payload["always_allow"] is (choice == "always")
        stored = OracleItemStore().load().get("tool_policy", {}).get(self.key)
        if choice == "always":
            assert stored and WRITE in stored["allow"]
        else:
            assert stored is None
        assert [name for name, _, _ in self.calls.items] == ([WRITE] if approved else [])


@pytest.fixture
def pending(
    live_key: str, recorded_calls: _Calls, restore_policy: None, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Pending]:
    original = get_runtime_repository()
    repo = Repository(checkpoint_key=live_key)
    repo.create_agent(next(a for a in original.list_agents() if a.id == AGENT_ID))
    runtime_config_store.patch_tool_policy(ask=[WRITE], allow=[])
    monkeypatch.setattr(get_settings(), "agent_runtime_dispatch_mode", "dispatcher")
    _script(
        monkeypatch,
        [function_call(WRITE, {"query": "登録"}, call_id="write")],
        [assistant_message("確認しました。")],
    )

    # 共通の設定行を触らず、承認トランザクション内で試験用の行に保存する。
    class IsolatedStore(OracleItemStore):
        def put(
            self,
            kind: control_plane_store.ItemKind,
            item_id: str,
            document: control_plane_store.JsonObject,
        ) -> None:
            assert (kind, item_id) == ("tool_policy", "default")
            super().put(kind, live_key, document)

    store = IsolatedStore()
    monkeypatch.setattr(control_plane_store, "get_control_plane_store", lambda: store)
    app = FastAPI()
    app.include_router(api.router)
    disconnected = Event()

    async def boundary(scope: Scope, receive: Receive, send: Send) -> None:
        headers = dict(scope["headers"])
        scope["state"] = {"principal": _actor(headers[b"actor"].decode())}

        async def respond(message: Message) -> None:
            if message["type"] == "http.response.body" and headers[b"disconnect"] == b"1":
                # ヘッダー受信後にクライアントが接続を閉じるまで本文を送らない。
                async with asyncio.timeout(10):
                    while (await receive())["type"] != "http.disconnect":
                        pass
                disconnected.set()
                return
            await send(message)

        await app(scope, receive, respond)
        if headers[b"disconnect"] == b"upload":
            disconnected.set()

    try:
        set_runtime_repository(repo)
        run_id = _create_run("登録して")
        anyio.run(builtin_runtime.execute_run, run_id)
        [approval] = repo.get_run(run_id).approvals
        assert approval.status == ApprovalStatus.PENDING
        assert not recorded_calls.items
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            url = f"http://127.0.0.1:{sock.getsockname()[1]}/approvals/{approval.id}/decision"
            server = uvicorn.Server(
                uvicorn.Config(
                    boundary, lifespan="off", ws="none", log_config=None, access_log=False
                )
            )
            thread = Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            thread.start()
            try:
                yield Pending(live_key, run_id, url, disconnected, recorded_calls)
            finally:
                server.should_exit = True
                thread.join(timeout=15)
                assert not thread.is_alive()
    finally:
        set_runtime_repository(original)
        store.delete("tool_policy", live_key)


@pytest.mark.parametrize(
    ("first", "retry"),
    [
        ("yes", "yes"),
        ("always", "always"),
        ("no", "no"),
        ("no", "always"),
        ("yes", "always"),
        ("always", "no"),
    ],
)
def test_retry_after_lost_response_preserves_first_decision(
    pending: Pending, first: str, retry: str
) -> None:
    pending.send(first, disconnect=True)
    pending.send(retry)
    pending.finish(first)


@pytest.mark.parametrize(
    ("actor", "status"), [("viewer", 403), ("peer", 404), ("outside", 403), ("approver", 403)]
)
def test_replay_checks_current_actor(pending: Pending, actor: str, status: int) -> None:
    pending.send("always", disconnect=True)
    pending.send("always" if actor == "approver" else "yes", actor=actor, status=status)
    pending.finish("always")


def test_rejected_auto_permission_never_persists(pending: Pending) -> None:
    pending.send("reject-always", actor="approver", disconnect=True)
    pending.send("always")
    pending.finish("reject-always", actor="approver")


def test_cancel_between_decision_and_replay(pending: Pending) -> None:
    pending.send("yes", disconnect=True)
    get_runtime_repository().cancel_run(pending.run_id)
    pending.send("always")
    run = pending.state()
    assert run.status == RunStatus.CANCELLED
    assert len([e for e in run.events if e.type == RunEventType.APPROVAL_DECIDED]) == 1
    assert pending.key not in OracleItemStore().load().get("tool_policy", {})
    assert not pending.calls.items


def test_retry_after_worker_completed(pending: Pending) -> None:
    pending.send("yes", disconnect=True)
    pending.finish("yes")
    pending.send("no")
    run = pending.state()
    assert run.status == RunStatus.COMPLETED
    assert run.approvals[0].status == ApprovalStatus.APPROVED
    assert len([e for e in run.events if e.type == RunEventType.APPROVAL_DECIDED]) == 1
    assert len(pending.calls.items) == 1


def test_competing_retries_after_lost_response(pending: Pending) -> None:
    pending.send("no", disconnect=True)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(pending.send, ["always", "yes"]))
    pending.finish("no")


def test_failed_policy_commit_leaves_retryable_approval(
    pending: Pending, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = control_plane_store.save_tool_policy

    def fail_after_save(policy: object) -> None:
        original(policy)
        raise ControlPlaneStoreError("合成の中断")

    with monkeypatch.context() as patch:
        patch.setattr(control_plane_store, "save_tool_policy", fail_after_save)
        pending.send("always", status=503)
    assert pending.state().approvals[0].status == ApprovalStatus.PENDING
    assert pending.key not in OracleItemStore().load().get("tool_policy", {})
    assert WRITE not in runtime_config_store.get_tool_policy().allow
    pending.send("always")
    pending.finish("always")


def test_disconnect_during_request_keeps_pending(pending: Pending) -> None:
    # リクエストの JSON を送り終える前に切断した場合は、再送まで判断しない。
    url = urlsplit(pending.url)
    assert url.port is not None
    with socket.create_connection(("127.0.0.1", url.port), timeout=10) as client:
        client.sendall(
            f"POST {url.path} HTTP/1.1\r\nHost: localhost\r\n".encode()
            + b"actor: admin\r\ndisconnect: upload\r\nContent-Type: application/json\r\n"
            + b'Content-Length: 17\r\n\r\n{"approved":'
        )
    assert pending.disconnected.wait(10)
    assert pending.state().approvals[0].status == ApprovalStatus.PENDING
    assert not pending.calls.items
    pending.send("yes")
    pending.finish("yes")
