"""承認の一覧のサーバー側の絞り込みと、承認の詳細（#1897）。

一覧は Run 全体を返さず、行に要る項目の要約を返す。承認の詳細は承認の ID からその Run だけを読む。
"""

from __future__ import annotations

import contextlib
from collections.abc import Iterator
from uuid import uuid4

import pytest
from starlette.testclient import TestClient

from app.features.agent.runtime import (
    AgentProfile,
    ApprovalDecisionRequest,
    RunCreateRequest,
    RunState,
    runtime_repository,
)
from app.features.agent.tools import ToolCall
from app.main import app

client = TestClient(app)
APPROVAL_TOOL = "nl2sql__nl2sql_query"


@pytest.fixture
def waiting() -> Iterator[RunState]:
    agent_id = f"agent-approval-{uuid4().hex[:12]}"
    runtime_repository.create_agent(AgentProfile(id=agent_id, name="承認の確認の業務"))
    try:
        run = runtime_repository.create_builtin_run(
            RunCreateRequest(goal="承認の確認 ＡＢＣ", agent_id=agent_id)
        )
        assert runtime_repository.begin_builtin_run(run.id) is not None
        call = ToolCall(name=APPROVAL_TOOL, arguments={"question": run.goal}, trace_id="call-1")
        yield runtime_repository.request_builtin_approvals(run.id, [call], state="{}")
    finally:
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(agent_id)


def test_approval_list_and_detail(waiting: RunState) -> None:
    approval = waiting.approvals[0]
    pending = client.get("/api/approvals", params={"status": "pending", "q": approval.id})
    assert pending.status_code == 200, pending.text
    data = pending.json()["data"]
    assert data["total"] == 1
    [row] = data["items"]
    assert row == {
        **row,
        "id": approval.id,
        "run_id": waiting.id,
        "tool_name": APPROVAL_TOOL,
        "status": "pending",
        "run_goal": "承認の確認 ＡＢＣ",
        "run_status": "waiting_approval",
        "agent_id": waiting.agent_id,
    }
    assert "tool_call" not in row

    runtime_repository.decide_approval(
        approval.id, ApprovalDecisionRequest(approved=False, decided_by="system_admin")
    )
    assert (
        client.get("/api/approvals", params={"status": "pending", "q": approval.id}).json()["data"][
            "total"
        ]
        == 0
    )
    decided = client.get("/api/approvals", params={"status": "decided", "q": approval.id})
    assert [item["status"] for item in decided.json()["data"]["items"]] == ["rejected"]

    detail = client.get(f"/api/approvals/{approval.id}")
    assert detail.status_code == 200, detail.text
    body = detail.json()["data"]
    assert body["approval"]["tool_call"]["arguments"] == {"question": "承認の確認 ＡＢＣ"}
    assert body["approval"]["decided_by"] == "system_admin"
    assert body["run"]["id"] == waiting.id
    assert "steps" not in body["run"]
    assert body["user_display_names"].get("system_admin")

    missing = client.get("/api/approvals/approval-missing")
    assert missing.status_code == 404
    assert missing.json()["error_messages"] == ["承認の依頼が見つかりません。"]
    assert client.get("/api/approvals", params={"status": "all"}).status_code == 422
