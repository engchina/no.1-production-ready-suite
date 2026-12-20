"""外部 MCP の確定前後で HTTP を切断し、再開後の判断と下流の台帳を照合する。"""

from __future__ import annotations

import json
import os
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
from uuid import uuid4

import anyio
import httpx
import pytest
import test_external_write_outcome as writes
import test_runtime_checkpoint_oracle_live as checkpoints
from agents.testing import assistant_message, function_call
from httpx import Client

from app.features.agent import builtin_runtime, external_writes
from app.features.agent.config import runtime_config_store
from app.features.agent.runtime import AgentRuntimeOracleCheckpointRepository as Repository
from app.features.agent.runtime import (
    ApprovalDecisionRequest,
    ApprovalStatus,
    RunStatus,
    get_runtime_repository,
    set_runtime_repository,
)
from app.features.agent.tools import OPERATION_KEY_META
from app.oracle_connection import platform_oracle_connection

pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合検査のみ"
)
live_key = checkpoints.checkpoint_key
ticket_server = writes.server


@dataclass
class Ledger:
    table: str
    # 確定前か後かは下流だけが知る。クライアントにはどちらも応答を返さない。
    cuts: dict[int, str] = field(default_factory=dict)
    arrivals: list[tuple[str, str]] = field(default_factory=list)
    failures: list[Exception] = field(default_factory=list)

    def write(self, title: str, key: str) -> bool:
        assert title and key
        self.arrivals.append((title, key))
        cut = self.cuts.pop(len(self.arrivals), None)
        with platform_oracle_connection() as connection, connection.cursor() as cursor:
            # 再送時の重複排除は下流の責務。受信回数と確定件数を別々に検証する。
            cursor.execute(
                f"MERGE INTO {self.table} t USING (SELECT :op AS op FROM dual) s "  # nosec B608
                "ON (t.op=s.op) WHEN NOT MATCHED THEN INSERT (op,title) VALUES (s.op,:title)",
                op=key,
                title=title,
            )
            if cut == "before":
                assert cursor.rowcount == 1
                connection.rollback()
            else:
                connection.commit()
        return cut is None

    def rows(self) -> list[tuple[str, str]]:
        assert not self.failures
        with platform_oracle_connection() as connection, connection.cursor() as cursor:
            cursor.execute(f"SELECT title, op FROM {self.table} ORDER BY title")  # nosec B608
            return [(str(title), str(key)) for title, key in cursor.fetchall()]


@pytest.fixture
def ledger(
    live_key: str, ticket_server: writes._TicketMcp, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Ledger]:
    # 外部ツールの登録と一覧応答を再利用し、通信は本物のクライアントに戻す。
    monkeypatch.setattr(httpx, "Client", Client)
    ledger = Ledger("T" + uuid4().hex[:20].upper())

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            try:
                data = self.rfile.read(int(self.headers["Content-Length"]))
                body = json.loads(data)
                if body["method"] == "tools/call":
                    params = body["params"]
                    assert params["name"] == writes.TOOL
                    assert set(params["arguments"]) == {"title"}
                    if not ledger.write(
                        params["arguments"]["title"], params["_meta"][OPERATION_KEY_META]
                    ):
                        return
                    response = writes._TicketMcp._result(body, {"structuredContent": {"ok": True}})
                else:
                    response = ticket_server.handle(httpx.Request("POST", self.path, content=data))
                self.send_response(response.status_code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(response.content)))
                self.end_headers()
                self.wfile.write(response.content)
            except Exception as error:
                ledger.failures.append(error)

    original = get_runtime_repository()
    initial = Repository(checkpoint_key=live_key)
    initial.create_agent(next(a for a in original.list_agents() if a.id == writes.AGENT_ID))
    with platform_oracle_connection() as connection, connection.cursor() as cursor:
        cursor.execute(
            f"CREATE TABLE {ledger.table} (op VARCHAR2(128) PRIMARY KEY,title VARCHAR2(64))"
        )
    try:
        set_runtime_repository(initial)
        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            runtime_config_store.upsert_mcp_server(
                writes.SERVER_ID, base_url=f"http://127.0.0.1:{server.server_port}/mcp"
            )
            worker = Thread(
                target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
            )
            worker.start()
            try:
                yield ledger
            finally:
                server.shutdown()
                worker.join(timeout=10)
                assert not worker.is_alive()
                assert not ledger.failures
    finally:
        set_runtime_repository(original)
        with platform_oracle_connection() as connection, connection.cursor() as cursor:
            cursor.execute(f"DROP TABLE {ledger.table} PURGE")


def _run(monkeypatch: pytest.MonkeyPatch, titles: list[str], *, unattended: bool = False) -> str:
    calls = [
        [function_call(writes.FUNCTION, {"title": title}, call_id=f"call-{i}")]
        for i, title in enumerate(titles)
    ]
    writes._script(monkeypatch, *calls, [assistant_message("処理を終了しました。")])
    run_id = (
        writes._create_run(source="mcp", api_key_id=uuid4().hex[:16])
        if unattended
        else writes._create_run()
    )
    anyio.run(builtin_runtime.execute_run, run_id)
    return run_id


@pytest.mark.parametrize("position", [1, 2], ids=["first", "second"])
@pytest.mark.parametrize("cut", ["before", "after"])
@pytest.mark.parametrize("decision", ["approve", "reject", "cancel"])
def test_only_explicit_recovery_can_resend(
    live_key: str,
    ledger: Ledger,
    monkeypatch: pytest.MonkeyPatch,
    position: int,
    cut: str,
    decision: str,
) -> None:
    ledger.cuts[position] = cut
    titles = ["A", "B"][:position]
    target = titles[-1]
    run_id = _run(monkeypatch, [*titles, target])
    api = Repository(checkpoint_key=live_key)
    state = api.get_run(run_id)
    assert state.status == RunStatus.WAITING_APPROVAL
    [approval] = state.approvals
    assert approval.reason == external_writes.approval_reason(writes.FUNCTION)
    assert approval.tool_call.arguments == {"title": target}
    received = list(ledger.arrivals)
    assert [title for title, _ in received] == titles
    assert len({key for _, key in received}) == position
    committed = received if cut == "after" else received[:-1]
    assert ledger.rows() == committed
    if position == 2:
        assert (
            external_writes.unresolved_unknown(state.steps, writes.FUNCTION, {"title": "A"}) is None
        )
        assert state.steps[0].tool_result and state.steps[0].tool_result.success
    args = {"title": target}
    lost = external_writes.unresolved_unknown(state.steps, writes.FUNCTION, args)
    assert lost and lost.tool_call.operation_key == received[-1][1]
    assert lost.tool_result.error_code == "mcp.request_error"
    if decision == "cancel":
        api.cancel_run(run_id)
    # 取消後に遅れて届く承認を含め、再開時に既に確定した別の操作を再送しない。
    api.decide_approval(approval.id, ApprovalDecisionRequest(approved=decision != "reject"))
    for _ in range(2):
        set_runtime_repository(Repository(checkpoint_key=live_key))
        anyio.run(builtin_runtime.resume_run, run_id)
    saved = Repository(checkpoint_key=live_key).get_run(run_id)
    [final] = saved.approvals
    unknown = external_writes.unresolved_unknown(saved.steps, writes.FUNCTION, args)
    if decision == "approve":
        assert final.status == ApprovalStatus.APPROVED
        assert saved.status == RunStatus.COMPLETED
        assert ledger.arrivals == [*received, received[-1]]
        assert ledger.rows() == received
        assert unknown is None
    else:
        if decision == "cancel":
            assert final.status == ApprovalStatus.CANCELLED
            assert saved.status == RunStatus.CANCELLED
        else:
            assert final.status == ApprovalStatus.REJECTED
        assert ledger.arrivals == received
        assert ledger.rows() == committed
        assert unknown is not None


@pytest.mark.parametrize("cut", ["before", "after"])
def test_unattended_run_does_not_repeat_uncertain_write(
    ledger: Ledger, live_key: str, monkeypatch: pytest.MonkeyPatch, cut: str
) -> None:
    ledger.cuts[1] = cut
    run_id = _run(monkeypatch, ["A", "A"], unattended=True)
    saved = Repository(checkpoint_key=live_key).get_run(run_id)
    assert saved.status == RunStatus.FAILED
    assert saved.approvals == []
    assert external_writes.OUTCOME_UNKNOWN_RUN_MESSAGE in saved.events[-1].message
    assert len(ledger.arrivals) == 1
    assert ledger.rows() == (ledger.arrivals if cut == "after" else [])


@pytest.mark.parametrize("trusted", [True, False])
def test_automatic_replay_requires_trusted_idempotency(
    ledger: Ledger,
    live_key: str,
    ticket_server: writes._TicketMcp,
    monkeypatch: pytest.MonkeyPatch,
    trusted: bool,
) -> None:
    ticket_server.idempotent = True
    writes._trust(trusted)
    ledger.cuts[1] = "after"
    run_id = _run(monkeypatch, ["A"])
    saved = Repository(checkpoint_key=live_key).get_run(run_id)
    [row] = ledger.rows()
    assert ledger.arrivals == [row] * (2 if trusted else 1)
    if trusted:
        assert saved.status == RunStatus.COMPLETED
        assert saved.steps[0].tool_result and saved.steps[0].tool_result.success
    else:
        assert saved.status == RunStatus.FAILED
        assert external_writes.step_outcome_unknown(saved.steps[0])
