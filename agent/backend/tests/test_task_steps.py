"""手順の一覧と進み具合を画面に出すツール `task_steps_update`（#7266。D-7266）の決定論テスト。

- 一覧の全体を毎回渡して置き換える。件数・文字数・「実行中は 1 つまで」は引数の誤りにする。
- 宣言したスキルを持つ業務 Agent の Run にだけ渡る。
- 作業として数えない: 処理の経過の行・予算・回答の経路・根拠の判定・ツールの失敗・会話の履歴・
  MCP の `tools_used`・品質評価・進展の無い呼び出しの判定・同じ応答の後ろの呼び出しの実行。
- コードは手順を補わない: 終わっていない手順が残ったまま回答しても、記録は変えない（D-5154）。

モデルは SDK の `ScriptedModel`、保存先は memory。値は合成。外部への通信はしない。
"""

from __future__ import annotations

import contextlib
import json
from collections.abc import Iterator
from typing import Any

import anyio
import pytest
from agents.testing import ScriptedModel, assistant_message, function_call
from pr_backend_core.chat_progress import fold_chat_progress_events
from pytest import MonkeyPatch
from test_evaluation import _case, _judgement
from trace_support import run_progress_events

from app.features.agent import builtin_runtime
from app.features.agent.builtin_runtime import ModelTarget
from app.features.agent.evaluation import (
    EvaluationCaseResult,
    EvaluationJob,
    evaluation_store,
    run_evaluation_job,
)
from app.features.agent.mcp_server import run_output
from app.features.agent.router import _run_tool_names
from app.features.agent.run_facts import run_tool_failures
from app.features.agent.runtime import (
    RESEARCH_ANALYSIS_AGENT_ID,
    AgentProfile,
    RunCreateRequest,
    RunState,
    RunStatus,
    RunStep,
    StepStatus,
    _builtin_agents,
    run_history_turn,
    runtime_repository,
)
from app.features.agent.skills import AgentSkillDefinition, SkillMcpRequirement, skill_registry
from app.features.agent.support_task import (
    SupportTaskBudget,
    abandoned_run_consumption,
    has_support_task_activity,
    run_consumption,
    run_route,
)
from app.features.agent.task_steps import (
    MAX_TASK_STEPS,
    TASK_STEP_TITLE_MAX_CHARS,
    TASK_STEPS_TOOL,
)
from app.features.agent.tool_arguments import INVALID_ARGUMENTS_CODE
from app.features.agent.tool_grounding import grounding_attempted, grounding_tools
from app.features.agent.tool_loop_guard import (
    ARGUMENT_ERROR_LIMIT,
    REPEAT_LIMIT,
    TOOL_CALL_REPEATED_CODE,
    stop_finding,
)
from app.features.agent.tools import (
    ToolCall,
    ToolDefinition,
    ToolInvocationContext,
    ToolPermissionLevel,
    ToolPolicy,
    ToolPolicyDecision,
    ToolResult,
    tool_registry,
)

READ = "test7266_read"
SKILL_ID = "test7266-skill"
AGENT_ID = "test7266-agent"
USER_UUID = "11111111-2222-3333-4444-555555557266"


def _steps(*statuses: str) -> dict[str, Any]:
    return {
        "steps": [
            {"title": f"合成の手順 {index}", "status": status}
            for index, status in enumerate(statuses, start=1)
        ]
    }


def _invoke(arguments: dict[str, Any]) -> ToolResult:
    return tool_registry.invoke(
        ToolCall(name=TASK_STEPS_TOOL, arguments=arguments), context=ToolInvocationContext()
    )


def _argument_errors(result: ToolResult) -> list[tuple[str, str]]:
    assert (result.success, result.error_code) == (False, INVALID_ARGUMENTS_CODE), result
    return [(item["argument"], item["code"]) for item in result.error_details["argument_errors"]]


# ---- ツールの定義と検証 --------------------------------------------------------------------


def test_the_whole_list_is_accepted_and_the_rest_is_counted() -> None:
    result = _invoke(_steps("completed", "in_progress", "pending", "cancelled"))

    assert result.success, result.error
    # 表の形で返さない（画面がツールの結果の表としても出すため）。
    assert result.output == {"remaining": 2}


def test_no_approval_is_needed_by_default() -> None:
    definition = tool_registry.get(TASK_STEPS_TOOL)
    assert definition is not None and definition.side_effects is False
    assert ToolPolicy().decide(definition) == ToolPolicyDecision.ALLOW


@pytest.mark.parametrize(
    ("arguments", "expected"),
    [
        (_steps("in_progress"), [("steps", "minItems")]),
        (_steps(*["pending"] * (MAX_TASK_STEPS + 1)), [("steps", "maxItems")]),
        (_steps("in_progress", "in_progress"), [("steps", "multiple_in_progress")]),
        (_steps("in_progress", "done"), [("steps.1.status", "enum")]),
        (
            {"steps": [{"title": " ", "status": "pending"}, {"title": "a", "status": "pending"}]},
            [("steps.0.title", "blank")],
        ),
        (
            {
                "steps": [
                    {"title": "a" * (TASK_STEP_TITLE_MAX_CHARS + 1), "status": "pending"},
                    {"title": "a", "status": "pending"},
                ]
            },
            [("steps.0.title", "maxLength")],
        ),
    ],
    ids=["one-step", "too-many", "two-in-progress", "status", "blank-title", "long-title"],
)
def test_limits_are_argument_errors(
    arguments: dict[str, Any], expected: list[tuple[str, str]]
) -> None:
    assert _argument_errors(_invoke(arguments)) == expected


# ---- 渡す業務 Agent --------------------------------------------------------------------------


def test_only_the_agent_whose_skills_declare_it_gets_the_tool() -> None:
    declared = {
        agent.id
        for agent in _builtin_agents()
        if TASK_STEPS_TOOL in builtin_runtime.agent_tool_names(agent.skill_ids)
    }
    assert declared == {RESEARCH_ANALYSIS_AGENT_ID}


# ---- 実行 --------------------------------------------------------------------------------------


@pytest.fixture
def agent() -> Iterator[None]:
    tool_registry.register(
        ToolDefinition(
            name=READ,
            description="合成の読み取り",
            input_schema={"type": "object", "properties": {"cursor": {"type": "integer"}}},
            output_schema={"type": "object"},
            permission_level=ToolPermissionLevel.READ,
        ),
        lambda arguments, _context: {"cursor": arguments.get("cursor")},
    )
    skill_registry.upsert_custom(
        AgentSkillDefinition(
            id=SKILL_ID,
            name="手順の一覧のテストの Skill",
            instructions="読む。",
            mcp_requirements=[
                SkillMcpRequirement(server_id="control-plane", tool_names=[READ, TASK_STEPS_TOOL])
            ],
        )
    )
    runtime_repository.create_agent(
        AgentProfile(id=AGENT_ID, name="手順の一覧のテストの業務 Agent", skill_ids=[SKILL_ID])
    )
    try:
        yield
    finally:
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(AGENT_ID)
        with contextlib.suppress(KeyError, ValueError):
            skill_registry.remove(SKILL_ID)
        tool_registry._definitions.pop(READ, None)
        tool_registry._handlers.pop(READ, None)


def _update(call_id: str, *statuses: str) -> Any:
    return function_call(
        TASK_STEPS_TOOL, json.dumps(_steps(*statuses), ensure_ascii=False), call_id=call_id
    )


def _read(call_id: str, cursor: int = 0) -> Any:
    return function_call(READ, json.dumps({"cursor": cursor}), call_id=call_id)


def _script(monkeypatch: MonkeyPatch, *turns: Any) -> None:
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


def _run(monkeypatch: MonkeyPatch, *turns: Any) -> RunState:
    _script(monkeypatch, *turns)
    run = runtime_repository.create_builtin_run(
        RunCreateRequest(goal="合成の質問", agent_id=AGENT_ID), created_by_user_uuid=USER_UUID
    )
    anyio.run(builtin_runtime.execute_run, run.id)
    return runtime_repository.get_run(run.id)


def _progress(run: RunState) -> str:
    """処理の経過の行（工程の種類・params）。"""
    steps = fold_chat_progress_events(run_progress_events(run)).step_list()
    return json.dumps([(step.kind, step.params) for step in steps], ensure_ascii=False)


def _failure_code(run: RunState) -> str | None:
    failed = [event for event in run.events if event.type == "runtime.failed"]
    return str(failed[-1].payload.get("error_code")) if failed else None


@pytest.mark.usefixtures("agent")
def test_the_last_list_stays_on_the_run_and_is_not_work(monkeypatch: MonkeyPatch) -> None:
    """記録は step の引数。終わっていない手順が残っても、コードは「完了」にしない（D-5154）。"""
    run = _run(
        monkeypatch,
        [_update("plan-1", "in_progress", "pending"), _read("read-1")],
        [_update("plan-2", "completed", "in_progress")],
        [assistant_message("合成の回答です。")],
    )

    assert run.status == RunStatus.COMPLETED
    updates = [
        step.tool_call.arguments
        for step in run.steps
        if step.tool_call is not None and step.tool_call.name == TASK_STEPS_TOOL
    ]
    assert updates == [_steps("in_progress", "pending"), _steps("completed", "in_progress")]
    # 処理の経過の行は、作業のツールだけ。
    assert READ in _progress(run) and TASK_STEPS_TOOL not in _progress(run)
    # 数・名前の一覧に入れない。
    assert run_consumption(run.steps)["tool_calls"] == 1
    assert ("tools", READ) in run_history_turn(run, "合成の回答です。").parts
    assert run_output(run).tools_used == [READ]
    assert _run_tool_names(run) == [READ]


@pytest.mark.usefixtures("agent")
def test_rejected_list_is_not_a_tool_failure_or_a_progress_row(monkeypatch: MonkeyPatch) -> None:
    run = _run(
        monkeypatch,
        [_update("plan-1", "in_progress")],
        [_update("plan-2", "in_progress", "in_progress")],
        [assistant_message("合成の回答です。")],
    )

    assert run.status == RunStatus.COMPLETED
    assert [step.status for step in run.steps] == [StepStatus.FAILED, StepStatus.FAILED]
    assert run_tool_failures(run) == 0
    assert TASK_STEPS_TOOL not in _progress(run)


@pytest.mark.usefixtures("agent")
def test_rejected_list_does_not_block_the_next_operation(monkeypatch: MonkeyPatch) -> None:
    """同じ応答で一覧の更新が拒否されても、後ろの（読み取り専用でない）操作は実行する。"""
    definition = tool_registry.get(READ)
    assert definition is not None
    write = definition.model_copy(update={"side_effects": True, "standard_auto_approve": True})
    assert not write.trusted_read_only
    monkeypatch.setitem(tool_registry._definitions, READ, write)
    run = _run(
        monkeypatch,
        [_update("plan-1", "in_progress", "in_progress"), _read("write-1")],
        [assistant_message("合成の回答です。")],
    )

    assert run.status == RunStatus.COMPLETED
    assert [
        (step.tool_call.name, step.status) for step in run.steps if step.tool_call is not None
    ] == [(TASK_STEPS_TOOL, StepStatus.FAILED), (READ, StepStatus.COMPLETED)]


@pytest.mark.usefixtures("agent")
def test_evaluation_does_not_count_the_list(monkeypatch: MonkeyPatch) -> None:
    _script(
        monkeypatch,
        [_update("plan-1", "in_progress", "pending"), _read("read-1")],
        [assistant_message("合成の回答です。")],
        _judgement("correct", 1.0, "要点を満たしています。"),
    )
    job = evaluation_store.create(
        EvaluationJob(
            agent_id=AGENT_ID,
            agent_name="手順の一覧のテストの業務 Agent",
            set_id="evset_7266",
            set_name="合成の評価",
            created_by_user_uuid=USER_UUID,
            results=[EvaluationCaseResult(case=_case("c1", "合成の質問", "合成の回答", [READ]))],
        )
    )
    anyio.run(run_evaluation_job, job.id)

    [result] = evaluation_store.get(job.id).results
    assert (result.tool_calls, result.executed_tool_calls) == ([READ], [READ])


@pytest.mark.usefixtures("agent")
def test_the_same_list_does_not_end_a_run_that_makes_progress(monkeypatch: MonkeyPatch) -> None:
    turns = [
        [_update(f"plan-{index}", "in_progress", "pending"), _read(f"read-{index}", index)]
        for index in range(REPEAT_LIMIT + 1)
    ]
    run = _run(monkeypatch, *turns, [assistant_message("合成の回答です。")])

    assert run.status == RunStatus.COMPLETED, _failure_code(run)


@pytest.mark.usefixtures("agent")
def test_only_rewriting_the_same_list_still_ends_the_run(monkeypatch: MonkeyPatch) -> None:
    turns = [
        [_update(f"plan-{index}", "in_progress", "pending")] for index in range(REPEAT_LIMIT + 1)
    ]
    run = _run(monkeypatch, *turns, [assistant_message("合成の回答です。")])

    assert (run.status, _failure_code(run)) == (RunStatus.FAILED, TOOL_CALL_REPEATED_CODE)


# ---- 数えない（step からの判定） -------------------------------------------------------------


def _step(name: str, status: StepStatus = StepStatus.COMPLETED, *, error: str = "") -> RunStep:
    result = ToolResult(name=name, success=not error, error_code=error or None, output={})
    return RunStep(
        run_id="run-1",
        status=status,
        tool_call=ToolCall(name=name, arguments={}),
        tool_result=None if status == StepStatus.RUNNING else result,
    )


def test_support_task_and_grounding_ignore_the_list() -> None:
    steps = [_step(TASK_STEPS_TOOL)]

    assert run_route(steps)["path"] == "none"
    assert not has_support_task_activity(steps)
    assert not grounding_attempted(steps)
    assert not grounding_tools([TASK_STEPS_TOOL])
    # 更新の途中で止まった Run の消費にも数えない。
    assert (
        abandoned_run_consumption([_step(TASK_STEPS_TOOL, StepStatus.RUNNING)])["tool_calls"] == 0
    )


def test_the_budget_does_not_count_or_block_the_list() -> None:
    budget = SupportTaskBudget(
        run_tool_calls=0,
        run_calls={},
        task_tool_calls_before=0,
        run_limits={},
        max_tool_calls_per_task=1,
    )
    assert budget.reserve(TASK_STEPS_TOOL) is None
    assert budget.run_tool_calls == 0
    assert budget.reserve(READ) is None
    assert budget.reserve(READ) is not None
    # 上限の後でも、最後の状態は書ける。
    assert budget.reserve(TASK_STEPS_TOOL) is None


def test_argument_errors_are_counted_again_after_other_work() -> None:
    wrong = [
        _step(TASK_STEPS_TOOL, StepStatus.FAILED, error=INVALID_ARGUMENTS_CODE)
        for _ in range(ARGUMENT_ERROR_LIMIT)
    ]
    assert stop_finding(wrong) is not None
    assert stop_finding([*wrong[1:], _step(READ), wrong[0]]) is None
