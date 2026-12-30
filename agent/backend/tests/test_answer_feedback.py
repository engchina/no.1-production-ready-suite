"""利用者がチャットで選んだ値を RAG・NL2SQL へ渡し、評価を使った回答へ送る（#7352）。

選んだ値（モデル・本人の書き方の印）はモデルに見せない引数、個人用の資料のオフはサービストークンの
claim で渡す。評価は利用者の操作だけで、回答に使った RAG・NL2SQL の回答のすべてへ送る。
"""

from __future__ import annotations

import contextlib
from collections.abc import Iterator
from copy import deepcopy
from typing import Any

import anyio
import pytest
from agents import FunctionTool
from agents.testing import ScriptedModel, assistant_message, function_call
from mcp_support import DEFAULT_OUTPUTS, FakeProductMcp, fake_product_mcp
from pr_backend_core.mcp import McpToolError
from pytest import MonkeyPatch
from security_support import client

from app.features.agent import builtin_runtime
from app.features.agent import router as agent_router
from app.features.agent.builtin_runtime import ModelTarget
from app.features.agent.runtime import (
    AgentProfile,
    FeedbackRating,
    RunCreateRequest,
    RunFeedback,
    RunState,
    RunStatus,
    runtime_repository,
)
from app.features.agent.skills import (
    AgentSkillDefinition,
    FinalAnswerTool,
    SkillMcpRequirement,
    skill_registry,
)
from app.features.agent.tools import ToolPolicy
from app.security.domain import LOCAL_DEBUG_USER_UUID
from app.settings import get_settings

AGENT_ID = "test7352-agent"
RAG_SKILL = "test7352-rag"
DATA_SKILL = "test7352-data"
RAG_ANSWER = "合成の RAG の回答"
RAG_CALL = function_call("rag__rag_chat", {"query": "合成の質問"}, call_id="call-rag")
NL2SQL_CALL = function_call("nl2sql__nl2sql_query", {"question": "合成の質問"}, call_id="call-sql")


@pytest.fixture
def mcp(monkeypatch: MonkeyPatch) -> Iterator[FakeProductMcp]:
    rag = SkillMcpRequirement(server_id="rag", tool_names=["rag_chat", "rag_search"])
    nl2sql = SkillMcpRequirement(server_id="nl2sql", tool_names=["nl2sql_query"])
    skill_registry.upsert_custom(
        AgentSkillDefinition(
            id=RAG_SKILL,
            name=RAG_SKILL,
            instructions="資料は rag_chat で調べる。",
            mcp_requirements=[rag],
            final_answer_tools=[FinalAnswerTool(server_id="rag", tool_name="rag_chat")],
        )
    )
    skill_registry.upsert_custom(
        AgentSkillDefinition(
            id=DATA_SKILL,
            name=DATA_SKILL,
            instructions="資料とデータを調べる。",
            mcp_requirements=[rag, nl2sql],
        )
    )
    chat = deepcopy(DEFAULT_OUTPUTS["rag_chat"])
    chat.update(answer=RAG_ANSWER, outcome="answered", status="completed")
    fake = fake_product_mcp(monkeypatch, outputs={"rag_chat": chat})
    monkeypatch.setattr(get_settings(), "agent_tool_grounding_required", False)
    monkeypatch.setattr(builtin_runtime, "_active_policy", lambda: ToolPolicy(default_mode="allow"))
    try:
        yield fake
    finally:
        repository: Any = runtime_repository
        with repository._lock:
            for run in [item for item in repository._runs.values() if item.agent_id == AGENT_ID]:
                repository._runs.pop(run.id)
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(AGENT_ID)
        for skill_id in (RAG_SKILL, DATA_SKILL):
            with contextlib.suppress(KeyError, ValueError):
                skill_registry.remove(skill_id)


def _run(
    monkeypatch: MonkeyPatch,
    skill_id: str,
    *turns: Any,
    metadata: dict[str, Any] | None = None,
    **request: Any,
) -> tuple[RunState, ScriptedModel]:
    model = ScriptedModel(list(turns))
    monkeypatch.setattr(
        builtin_runtime,
        "resolve_model_target",
        lambda model_id="": ModelTarget(
            model_id=model_id or "test-model",
            endpoint="https://oci.example",
            project_ocid="",
            api_key="k",
        ),
    )
    monkeypatch.setattr(builtin_runtime, "model_factory", lambda _target: model)
    runtime_repository.create_agent(AgentProfile(id=AGENT_ID, name=AGENT_ID, skill_ids=[skill_id]))
    run = runtime_repository.create_builtin_run(
        RunCreateRequest(goal="合成の質問", agent_id=AGENT_ID, draft=True, **request),
        created_by_user_uuid=LOCAL_DEBUG_USER_UUID,
        extra_metadata=metadata,
    )
    anyio.run(builtin_runtime.execute_run, run.id)
    finished = runtime_repository.get_run(run.id)
    assert finished.status == RunStatus.COMPLETED, finished.events[-1].message
    return finished, model


def test_choices_reach_rag_only_and_stay_hidden_from_the_model(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    _, model = _run(
        monkeypatch,
        DATA_SKILL,
        [RAG_CALL, NL2SQL_CALL],
        [assistant_message("合成のまとめ")],
        model_id="chosen",
        include_personal_documents=False,
    )

    [rag] = mcp.calls_of("rag_chat")
    [sql] = mcp.calls_of("nl2sql_query")
    assert (rag["arguments"]["model_id"], rag["arguments"]["use_answer_style"]) == ("chosen", True)
    # SQL は業務プロファイルの LLM Model で作るので、選んだモデルは送らない（D-7429）。
    assert "model_id" not in sql["arguments"]
    # 個人用の資料のオフは RAG の token の claim だけ（どのツールでも効く）。
    assert rag["claims"]["personal_documents"] == "off"
    assert "personal_documents" not in sql["claims"]
    schemas = {
        tool.name: tool.params_json_schema
        for tool in model.calls[0].tools
        if isinstance(tool, FunctionTool)
    }
    for name in ("rag__rag_chat", "nl2sql__nl2sql_query"):
        assert not {"model_id", "use_answer_style"} & set(schemas[name]["properties"])


@pytest.mark.parametrize("metadata", [None, {"evaluation_job_id": "job-1"}, {"source": "mcp"}])
def test_runs_without_choices_send_no_choice_and_only_the_user_question_gets_the_style(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, metadata: dict[str, Any] | None
) -> None:
    _run(monkeypatch, RAG_SKILL, [RAG_CALL], metadata=metadata)
    [rag] = mcp.calls_of("rag_chat")
    assert "model_id" not in rag["arguments"]
    assert ("use_answer_style" in rag["arguments"]) is (metadata is None)
    assert "personal_documents" not in rag["claims"]


def _rate(run: RunState, **body: Any) -> dict[str, Any]:
    response = client.put(f"/api/runs/{run.id}/feedback", json={"rating": "not_helpful", **body})
    assert response.status_code == 200, response.text
    feedback: dict[str, Any] = response.json()["data"]["feedback"]
    return feedback


def test_feedback_reaches_the_rag_answer_returned_as_is(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    run, _ = _run(monkeypatch, RAG_SKILL, [RAG_CALL])
    # 評価は利用者の操作だけ。Run の間は送らない。
    assert mcp.calls_of("rag_submit_answer_feedback") == []

    feedback = _rate(
        run, reason="incorrect", comment="合成のコメント", corrected_answer="合成の正しい回答"
    )

    [sent] = mcp.calls_of("rag_submit_answer_feedback")
    assert sent["claims"]["purpose"] == "answer_feedback"
    assert sent["claims"]["sub"] == LOCAL_DEBUG_USER_UUID
    assert sent["arguments"] == {
        "trace_id": DEFAULT_OUTPUTS["rag_chat"]["trace_id"],
        "rating": "not_helpful",
        "reason": "incorrect",
        "comment": "合成のコメント",
        "corrected_answer": "合成の正しい回答",
        "agent_answer": "as_is",
    }
    assert feedback["undelivered"] == []


def test_feedback_reaches_every_product_and_keeps_what_was_not_delivered(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    run, _ = _run(
        monkeypatch, DATA_SKILL, [RAG_CALL, NL2SQL_CALL], [assistant_message("合成のまとめ")]
    )
    mcp.outputs["nl2sql_submit_answer_feedback"] = McpToolError(
        "http_error", "処理できませんでした。", status=503
    )

    # 「ツールの使い方」は Agent だけの理由なので、RAG には理由を付けない。
    feedback = _rate(run, reason="wrong_action")

    [rag] = mcp.calls_of("rag_submit_answer_feedback")
    assert rag["arguments"]["agent_answer"] == "combined"
    assert "reason" not in rag["arguments"]
    [sql] = mcp.calls_of("nl2sql_submit_answer_feedback")
    assert (sql["arguments"]["rating"], sql["arguments"]["agent_answer"]) == ("bad", "combined")
    # Agent の評価は残り、届かなかった製品だけを示す。送り直すと消える。
    assert (feedback["reason"], feedback["undelivered"]) == ("wrong_action", ["nl2sql"])
    mcp.outputs["nl2sql_submit_answer_feedback"] = DEFAULT_OUTPUTS["nl2sql_submit_answer_feedback"]
    assert _rate(run, reason="wrong_action")["undelivered"] == []


def test_feedback_without_a_recorded_answer_is_not_reported_as_undelivered(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """回答の記録が無い（止めた・保持期間で消えた）回答は、送り直しても届かないので案内しない。"""
    run, _ = _run(monkeypatch, RAG_SKILL, [RAG_CALL])
    mcp.outputs["rag_submit_answer_feedback"] = McpToolError(
        "http_error", "見つかりません。", status=404
    )
    assert _rate(run, reason="incorrect")["undelivered"] == []


def test_feedback_changed_during_delivery_is_kept(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    run, _ = _run(monkeypatch, RAG_SKILL, [RAG_CALL])
    newer = RunFeedback(rating=FeedbackRating.NOT_HELPFUL, comment="新しい評価")

    def deliver(*_args: Any, **_kwargs: Any) -> list[str]:
        runtime_repository.set_run_feedback(run.id, newer)
        return ["rag"]

    monkeypatch.setattr(agent_router, "deliver_run_feedback", deliver)
    response = client.put(f"/api/runs/{run.id}/feedback", json={"rating": "helpful"})
    assert response.status_code == 200, response.text
    assert runtime_repository.get_run(run.id).feedback == newer
