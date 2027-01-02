"""会話で最初に使ったプロファイルを、その会話に固定する（D-7716）。

RAG の検索・回答プロファイルと NL2SQL の業務プロファイルを、それぞれ最初に使ったものに固定する。
モデルは台本、呼び先は契約どおりの fake（OCI・DB に接続しない）。
"""

from __future__ import annotations

import contextlib
import json
import threading
import time
from collections.abc import Callable, Iterator
from copy import deepcopy
from typing import Any

import anyio
import pytest
from agents import FunctionTool
from agents.testing import ScriptedModel, assistant_message, function_call
from fastapi import HTTPException
from mcp_support import (
    DEFAULT_OUTPUTS,
    FakeProductMcp,
    McpToolError,
    fake_product_mcp,
    nl2sql_needs_clarification,
    rag_approved_faq_candidates,
)
from pr_backend_core.observability.call_policy import call_content_policy
from pydantic import BaseModel
from pytest import MonkeyPatch
from security_support import client

from app.features.agent import builtin_runtime, data_scope, mcp_server
from app.features.agent import router as agent_router
from app.features.agent.builtin_runtime import ModelTarget
from app.features.agent.data_scope import AgentDataScope, thread_profiles
from app.features.agent.runtime import (
    AgentProfile,
    AgentProfilePatch,
    ApprovalDecisionRequest,
    FileScopeError,
    RunCreateRequest,
    RunState,
    RunStatus,
    run_support_task,
    runtime_repository,
)
from app.features.agent.skills import AgentSkillDefinition, SkillMcpRequirement, skill_registry
from app.features.agent.tools import ToolPolicy

AGENT_ID = "test7716-agent"
SKILL_ID = "test7716-skill"
USER_UUID = "77167716-2222-3333-4444-555555555555"
ANSWER = [assistant_message("合成の回答です。")]
UNAVAILABLE = data_scope.THREAD_PROFILE_UNAVAILABLE_CODE
# 呼び先が選び直したプロファイルを示す項目（RAG）。
CHAT_KEY = "auto_selected_search_answer_profile"


@pytest.fixture
def mcp(monkeypatch: MonkeyPatch) -> Iterator[FakeProductMcp]:
    fake = fake_product_mcp(monkeypatch)
    fake.outputs["nl2sql_query"] = lambda argument: {
        **DEFAULT_OUTPUTS["nl2sql_query"],
        "profile_id": getattr(argument, "profile_id", None) or "np-auto",
    }
    skill_registry.upsert_custom(
        AgentSkillDefinition(
            id=SKILL_ID,
            name="固定の Skill",
            instructions="RAG と NL2SQL で調べる。",
            mcp_requirements=[
                SkillMcpRequirement(server_id="rag"),
                SkillMcpRequirement(server_id="nl2sql"),
            ],
        )
    )
    runtime_repository.create_agent(
        AgentProfile(id=AGENT_ID, name="固定の Agent", skill_ids=[SKILL_ID])
    )
    monkeypatch.setattr(
        builtin_runtime, "_active_policy", lambda: ToolPolicy(allow={"nl2sql__nl2sql_query"})
    )
    try:
        yield fake
    finally:
        repository: Any = runtime_repository
        with repository._lock:
            for run_id in [
                run_id for run_id, run in repository._runs.items() if run.agent_id == AGENT_ID
            ]:
                run = repository._runs.pop(run_id)
                for approval in run.approvals:
                    repository._approvals.pop(approval.id, None)
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(AGENT_ID)
        with contextlib.suppress(KeyError, ValueError):
            skill_registry.remove(SKILL_ID)


def _script(monkeypatch: MonkeyPatch, *steps: Any) -> ScriptedModel:
    model = ScriptedModel(list(steps))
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
    return model


def _create(goal: str = "合成の質問", **request: Any) -> RunState:
    return runtime_repository.create_builtin_run(
        RunCreateRequest(goal=goal, agent_id=AGENT_ID, draft=True, **request),
        created_by_user_uuid=USER_UUID,
    )


def _ask(monkeypatch: MonkeyPatch, *steps: Any, **request: Any) -> tuple[RunState, ScriptedModel]:
    model = _script(monkeypatch, *steps, ANSWER)
    run = _create(**request)
    anyio.run(builtin_runtime.execute_run, run.id)
    return runtime_repository.get_run(run.id), model


def _chat(call_id: str = "call-1", profile: str | None = None, tool: str = "rag_chat") -> Any:
    arguments = {"query": f"締め日 {call_id}"}
    if profile:
        arguments["search_answer_profile_id"] = profile
    return function_call(f"rag__{tool}", arguments, call_id=call_id)


def _sql(call_id: str = "call-sql", profile: str | None = None) -> Any:
    arguments = {"question": "売上"}
    if profile:
        arguments["profile_id"] = profile
    return function_call("nl2sql__nl2sql_query", arguments, call_id=call_id)


def _sent(mcp: FakeProductMcp, tool: str) -> list[str | None]:
    """呼び先へ送ったプロファイル（送った順）。"""
    argument = "profile_id" if tool.startswith("nl2sql") else "search_answer_profile_id"
    return [call["arguments"].get(argument) for call in mcp.calls_of(tool)]


def _selecting(tool: str, key: str, chosen: str) -> Callable[[BaseModel], dict[str, Any]]:
    """呼び先が質問からプロファイルを選んだ応答（`requested_id` は渡された ID）。"""

    def output(argument: BaseModel) -> dict[str, Any]:
        body: dict[str, Any] = deepcopy(DEFAULT_OUTPUTS[tool])
        name = "profile_id" if tool.startswith("nl2sql") else "search_answer_profile_id"
        requested = getattr(argument, name)
        if tool.startswith("nl2sql"):
            body["profile_id"] = chosen
        body[key] = {
            "id": chosen,
            "name": "合成",
            "requested_id": requested,
            "method": "recommended",
        }
        return body

    return output


def _errors(run: RunState) -> dict[str, str | None]:
    return {
        step.tool_call.trace_id or "": step.tool_result.error_code
        for step in run.steps
        if step.tool_call is not None and step.tool_result is not None
    }


def _list_profiles(mcp: FakeProductMcp, *ids: str) -> None:
    mcp.outputs["rag_list_search_answer_profiles"] = {
        **DEFAULT_OUTPUTS["rag_list_search_answer_profiles"],
        "search_answer_profiles": [
            {
                **DEFAULT_OUTPUTS["rag_list_search_answer_profiles"]["search_answer_profiles"][0],
                "id": profile_id,
            }
            for profile_id in ids
        ],
    }


def test_following_questions_use_the_first_profiles(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """2 問目でモデルが別のプロファイルを渡しても、最初に使ったものだけを使う。片方だけを使った
    会話では、もう片方を後から初めて使ったときに固定する。"""
    first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
    assert thread_profiles(first.metadata) == {"rag": "bv-a"}
    second, model = _ask(
        monkeypatch, [_chat(profile="bv-b"), _sql(profile="np-a")], thread_id=first.thread_id
    )
    assert second.status == RunStatus.COMPLETED, second.events[-1].message
    third, _ = _ask(monkeypatch, [_sql(profile="np-b")], thread_id=first.thread_id)
    assert _sent(mcp, "rag_chat") == ["bv-a", "bv-a"]
    assert _sent(mcp, "nl2sql_query") == ["np-a", "np-a"]
    assert thread_profiles(third.metadata) == {"rag": "bv-a", "nl2sql": "np-a"}
    # 引数はモデルに見せず、決まっていることを伝える。
    [chat] = [
        tool
        for tool in model.calls[0].tools
        if isinstance(tool, FunctionTool) and tool.name == "rag__rag_chat"
    ]
    assert "search_answer_profile_id" not in chat.params_json_schema["properties"]
    assert "「bv-a」に決まっている" in str(model.calls[0].system_instructions)
    # 範囲の無い業務 Agent の RAG には claim を付けない（個人用の資料が外れる。#7274）。NL2SQL には
    # 付け、呼び先が別の業務プロファイルを選び直さないようにする。
    assert "profile_ids" not in mcp.calls_of("rag_chat")[-1]["claims"]
    assert "profile_ids" not in mcp.calls_of("nl2sql_query")[0]["claims"]
    assert mcp.calls_of("nl2sql_query")[1]["claims"]["profile_ids"] == ["np-a"]
    # 新しい会話には引き継がない。
    other, _ = _ask(monkeypatch, [_chat(profile="bv-b")])
    assert thread_profiles(other.metadata) == {"rag": "bv-b"}


@pytest.mark.parametrize("parallel", [True, False], ids=["same-response", "next-response"])
def test_one_run_uses_one_profile(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, parallel: bool
) -> None:
    """同じ Run の 2 回目も、同じ応答で並行に呼んだときも、2 つのプロファイルを使わない。"""
    calls = [_chat("call-1", "bv-a"), _chat("call-2", "bv-b"), _chat("call-3", "bv-c")]
    run, _ = _ask(monkeypatch, *([calls] if parallel else [[call] for call in calls]))
    assert run.status == RunStatus.COMPLETED, run.events[-1].message
    sent = _sent(mcp, "rag_chat")
    assert len(sent) == 3 and len(set(sent)) == 1
    assert thread_profiles(run.metadata) == {"rag": sent[0]}


@pytest.mark.parametrize("continued", [True, False], ids=["fixed", "single-scope"])
def test_calls_run_in_parallel_once_the_profile_is_known(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, continued: bool
) -> None:
    """プロファイルが 1 つに決まっていれば（固定した後・業務 Agent の範囲が 1 つ）、待たせない。"""
    thread_id = _ask(monkeypatch, [_chat(profile="bv-a")])[0].thread_id if continued else None
    if not continued:
        runtime_repository.patch_agent(
            AGENT_ID, AgentProfilePatch(data_scopes={"rag": AgentDataScope(profile_ids=["bv-a"])})
        )
    inside = threading.Barrier(2, timeout=10)

    def search(_argument: BaseModel) -> dict[str, Any]:
        inside.wait()  # 2 つが同時に呼び先の中にいなければ失敗する
        return dict(DEFAULT_OUTPUTS["rag_chat"])

    mcp.outputs["rag_chat"] = search
    run, _ = _ask(monkeypatch, [_chat("call-1"), _chat("call-2")], thread_id=thread_id)
    assert set(_errors(run).values()) == {None}
    assert thread_profiles(run.metadata) == {"rag": "bv-a"}


@pytest.mark.parametrize(
    ("tool", "key", "connection"),
    [
        ("rag_chat", CHAT_KEY, "rag"),
        ("nl2sql_query", "auto_selected_profile", "nl2sql"),
    ],
)
def test_profile_selected_by_the_product_is_fixed(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, tool: str, key: str, connection: str
) -> None:
    """ID を省略した・誤ったときに呼び先が選んだプロファイルを固定する（送った ID ではなく）。"""
    mcp.outputs[tool] = _selecting(tool, key, "chosen")
    call = _chat(profile="guess") if connection == "rag" else _sql(profile="guess")
    run, _ = _ask(monkeypatch, [call])
    assert thread_profiles(run.metadata) == {connection: "chosen"}
    state = run_support_task(run)
    assert state is not None and state["profiles"][connection]["id"] == "chosen"


@pytest.mark.parametrize("case", ["faq", "clarification"])
def test_question_that_ends_with_candidates_or_a_confirmation_is_fixed(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, case: str
) -> None:
    """登録済み Q&A の候補・確認の問いだけで終わった質問でも固定する（利用者の決定）。"""
    if case == "faq":
        mcp.outputs["rag_chat"] = rag_approved_faq_candidates(("faq-1", "締め日は？", 0.9))
        call, expected = _chat(profile="bv-a"), {"rag": "bv-a"}
    else:
        mcp.outputs["nl2sql_query"] = {**nl2sql_needs_clarification(), "profile_id": "np-a"}
        call, expected = _sql(profile="np-a"), {"nl2sql": "np-a"}
    run, _ = _ask(monkeypatch, [call])
    assert thread_profiles(run.metadata) == expected


def test_lookups_and_failures_do_not_fix_a_profile(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """あいさつ、推薦・一覧・表の定義だけの質問、失敗した検索、プロファイルを使わない検索では固定しない。"""
    greeting, _ = _ask(monkeypatch)
    assert thread_profiles(greeting.metadata) == {}
    run, _ = _ask(
        monkeypatch,
        [
            function_call("rag__rag_list_search_answer_profiles", {}, call_id="list"),
            function_call(
                "rag__rag_recommend_search_answer_profile", {"question": "締め日"}, call_id="rec"
            ),
            function_call(
                "nl2sql__nl2sql_get_profile_schema", {"profile_id": "np-a"}, call_id="schema"
            ),
            _chat("search", tool="rag_search"),
        ],
        thread_id=greeting.thread_id,
    )
    assert set(_errors(run).values()) == {None}
    mcp.outputs["rag_chat"] = McpToolError("RAG_ANSWER_AI_API_FAILED", "失敗", status=502)
    failed, _ = _ask(monkeypatch, [_chat(profile="bv-a")], thread_id=greeting.thread_id)
    assert thread_profiles(failed.metadata) == {}


def test_agent_scope_is_narrowed_to_the_first_profile(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """範囲に 2 つ以上ある業務 Agent でも固定する。範囲は広げず、RAG の claim も 1 つに狭める。"""
    runtime_repository.patch_agent(
        AGENT_ID,
        AgentProfilePatch(
            data_scopes={
                "rag": AgentDataScope(profile_ids=["bv-a", "bv-b"], default_profile_id="bv-a")
            }
        ),
    )
    first, _ = _ask(monkeypatch, [_chat(profile="bv-b")])
    _ask(monkeypatch, [_chat()], thread_id=first.thread_id)
    assert _sent(mcp, "rag_chat") == ["bv-b", "bv-b"]
    assert mcp.calls_of("rag_chat")[1]["claims"]["profile_ids"] == ["bv-b"]


def test_retry_branch_uses_the_profile_of_the_conversation(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """質問のやり直しで分かれた分岐も、会話で固定したプロファイルを使う。"""
    first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
    branch, _ = _ask(
        monkeypatch, [_chat(profile="bv-b")], thread_id=first.thread_id, parent_run_id="root"
    )
    assert _sent(mcp, "rag_chat") == ["bv-a", "bv-a"]
    assert thread_profiles(branch.metadata) == {"rag": "bv-a"}


def test_approval_resume_keeps_the_profile(monkeypatch: MonkeyPatch, mcp: FakeProductMcp) -> None:
    """承認の後の再開でも固定が続く。同じ Run の中で固定した後の承認には、送る引数を出す。"""
    monkeypatch.setattr(
        builtin_runtime, "_active_policy", lambda: ToolPolicy(ask={"rag__rag_search"})
    )
    _script(
        monkeypatch,
        [_chat("call-1", "bv-a")],
        [_chat("call-2", "bv-b", tool="rag_search")],
        ANSWER,
    )
    run = _create()
    anyio.run(builtin_runtime.execute_run, run.id)
    [approval] = runtime_repository.get_run(run.id).approvals
    assert approval.tool_call.arguments["search_answer_profile_id"] == "bv-a"
    runtime_repository.decide_approval(approval.id, ApprovalDecisionRequest(approved=True))
    anyio.run(builtin_runtime.resume_run, run.id)
    done = runtime_repository.get_run(run.id)
    assert done.status == RunStatus.COMPLETED, done.events[-1].message
    assert _sent(mcp, "rag_search") == ["bv-a"]


@pytest.mark.parametrize("second", [None, "bv-b"], ids=["omitted", "another"])
def test_approved_calls_in_one_response_use_the_fixed_profile(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, second: str | None
) -> None:
    """承認した 2 つの呼び出しの 1 つ目で固定したとき、プロファイルを省略した 2 つ目は固定したもので
    実行する。別の ID を承認していたら、承認していない ID では実行しない。"""
    monkeypatch.setattr(
        builtin_runtime, "_active_policy", lambda: ToolPolicy(ask={"rag__rag_chat"})
    )
    mcp.outputs["rag_chat"] = _selecting("rag_chat", CHAT_KEY, "bv-a")
    _script(monkeypatch, [_chat("call-1"), _chat("call-2", second)], ANSWER)
    run = _create()
    anyio.run(builtin_runtime.execute_run, run.id)
    for approval in runtime_repository.get_run(run.id).approvals:
        runtime_repository.decide_approval(approval.id, ApprovalDecisionRequest(approved=True))
    anyio.run(builtin_runtime.resume_run, run.id)
    done = runtime_repository.get_run(run.id)
    assert done.status == RunStatus.COMPLETED, done.events[-1].message
    if second is None:
        assert _errors(done) == {"call-1": None, "call-2": None}
        assert _sent(mcp, "rag_chat") == [None, "bv-a"]
    else:
        assert _errors(done) == {"call-1": None, "call-2": "tool.approval_required"}
        assert _sent(mcp, "rag_chat") == [None]


def _wait_until(ready: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 10
    while not ready():
        assert time.monotonic() < deadline
        time.sleep(0.01)


def test_searches_that_do_not_fix_a_profile_are_not_queued(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """プロファイルを省略した `rag_search` は固定しないので待たせない。その間にほかの呼び出しが
    固定しても、先に送った検索の結果は使える。"""
    inside = threading.Barrier(2, timeout=10)
    run_ids: list[str] = []

    def search(argument: BaseModel) -> dict[str, Any]:
        if getattr(argument, "query", "").endswith("last"):
            _wait_until(
                lambda: bool(thread_profiles(runtime_repository.get_run(run_ids[0]).metadata))
            )
        else:
            inside.wait()  # 2 つが同時に呼び先の中にいなければ失敗する
        return dict(DEFAULT_OUTPUTS["rag_search"])

    mcp.outputs["rag_search"] = search
    _script(
        monkeypatch,
        [_chat("call-1", tool="rag_search"), _chat("call-2", tool="rag_search")],
        [_chat("last", tool="rag_search"), _chat("call-3", "bv-a")],
        ANSWER,
    )
    run_ids.append(_create().id)
    anyio.run(builtin_runtime.execute_run, run_ids[0])
    run = runtime_repository.get_run(run_ids[0])
    assert _errors(run) == {"call-1": None, "call-2": None, "last": None, "call-3": None}
    assert _sent(mcp, "rag_search") == [None, None, None]
    assert thread_profiles(run.metadata) == {"rag": "bv-a"}


def test_searches_filled_with_the_scope_default_are_queued(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """省略しても業務 Agent の既定が入る呼び出しは固定するので、1 つずつ動かす。"""
    runtime_repository.patch_agent(
        AGENT_ID,
        AgentProfilePatch(
            data_scopes={
                "rag": AgentDataScope(profile_ids=["bv-a", "bv-b"], default_profile_id="bv-a")
            }
        ),
    )
    run, _ = _ask(
        monkeypatch,
        [_chat("call-1", tool="rag_search"), _chat("call-2", "bv-b", tool="rag_search")],
    )
    assert set(_errors(run).values()) == {None}
    assert len(set(_sent(mcp, "rag_search"))) == 1


def test_concurrent_question_that_lost_the_race_uses_the_fixed_profile(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """同時に動いた別の質問が先に固定したら、違うプロファイルの結果を捨て、固定したもので調べ直す。"""
    first, _ = _ask(monkeypatch)
    other = _create(thread_id=first.thread_id)

    def chat(argument: BaseModel) -> dict[str, Any]:
        runtime_repository.bind_thread_profile(other.id, "rag", "bv-other")
        return dict(DEFAULT_OUTPUTS["rag_chat"])

    mcp.outputs["rag_chat"] = chat
    run, _ = _ask(
        monkeypatch,
        [_chat("call-1", "bv-a")],
        [_chat("call-2", "bv-a")],
        thread_id=first.thread_id,
    )
    assert _errors(run) == {"call-1": data_scope.THREAD_PROFILE_CONFLICT_CODE, "call-2": None}
    assert _sent(mcp, "rag_chat") == ["bv-a", "bv-other"]
    assert thread_profiles(run.metadata) == {"rag": "bv-other"}


def test_run_created_before_the_profile_was_fixed_follows_it(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    first = _create()
    waiting = _create(thread_id=first.thread_id)
    _script(monkeypatch, [_chat(profile="bv-a")], ANSWER, [_chat(profile="bv-b")], ANSWER)
    anyio.run(builtin_runtime.execute_run, first.id)
    anyio.run(builtin_runtime.execute_run, waiting.id)
    assert _sent(mcp, "rag_chat") == ["bv-a", "bv-a"]


def _unavailable_result(run: RunState, model: ScriptedModel, call_id: str = "call-1") -> str:
    """使えないと返した step と、モデルへ返した文（理由・ほかのプロファイルを含まない）。"""
    assert run.status == RunStatus.COMPLETED, run.events[-1].message
    assert _errors(run)[call_id] == UNAVAILABLE
    sent = json.dumps(model.calls[-1].input, ensure_ascii=False, default=str)
    assert "「新しい会話」を始めるよう" in sent
    for hidden in ("権限", "許可", "bv-other", "np-other"):
        assert hidden not in sent
    return sent


def test_answer_from_another_profile_is_discarded(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """固定したプロファイルが使えず RAG が別のものを選び直したら、その回答を使わない。"""
    first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
    mcp.outputs["rag_chat"] = _selecting("rag_chat", CHAT_KEY, "bv-other")
    run, model = _ask(monkeypatch, [_chat()], thread_id=first.thread_id)
    _unavailable_result(run, model)
    assert "bv-other" not in run.model_dump_json()
    assert thread_profiles(run.metadata) == {"rag": "bv-a"}


@pytest.mark.parametrize(
    "error",
    [
        HTTPException(409, "アーカイブ済みの検索・回答プロファイルは検索に使用できません: bv-a"),
        HTTPException(403, "この検索・回答プロファイルを利用する権限がありません。"),
        McpToolError("search_answer_profile_not_found", "候補:（id: bv-other）", status=404),
    ],
    ids=["archived", "forbidden", "not-found"],
)
def test_unusable_profile_guides_to_a_new_conversation(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, error: Exception
) -> None:
    """使えなくなった理由（アーカイブ・権限・削除）を区別せず、1 つの案内にそろえる。"""
    first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
    mcp.outputs["rag_chat"] = error
    _list_profiles(mcp, "bv-other")
    run, model = _ask(monkeypatch, [_chat()], thread_id=first.thread_id)
    _unavailable_result(run, model)


def test_unusable_business_profile_guides_to_a_new_conversation(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    first, _ = _ask(monkeypatch, [_sql(profile="np-a")])
    mcp.outputs["nl2sql_query"] = McpToolError(
        "NL2SQL_PROFILE_NOT_SELECTED", "管理者に利用の範囲を確かめてください", status=404
    )
    run, model = _ask(monkeypatch, [_sql("call-1")], thread_id=first.thread_id)
    _unavailable_result(run, model)


@pytest.mark.parametrize(
    "error",
    [
        HTTPException(403, "この検索・回答プロファイルを利用する権限がありません。"),
        McpToolError("search_answer_profile_not_found", "候補:（id: bv-other）", status=404),
    ],
    ids=["forbidden", "not-found"],
)
def test_unusable_profile_is_recognized_when_the_list_is_full(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, error: Exception
) -> None:
    """一覧が上限まであり無いとは言えないときも、プロファイルの失敗なら呼び先の文を出さない。"""
    first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
    mcp.outputs["rag_chat"] = error
    _list_profiles(mcp, *[f"bv-{index}" for index in range(200)])
    run, model = _ask(monkeypatch, [_chat()], thread_id=first.thread_id)
    _unavailable_result(run, model)


@pytest.mark.parametrize("case", ["another-profile", "forbidden"])
def test_discarded_result_is_not_kept_in_the_trace(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, case: str
) -> None:
    """軌跡の記録が有効でも、捨てた回答・ほかのプロファイル・使えない理由を残さない。"""
    with call_content_policy(lambda: True):
        first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
        # 使った結果は、今までどおり MCP の呼び出しの span にも残る。
        recorded = [item.call.output.text for item in first.span_details.values() if item.call]
        assert any("structuredContent" in text for text in recorded)
        mcp.outputs["rag_chat"] = (
            _selecting("rag_chat", CHAT_KEY, "bv-other")
            if case == "another-profile"
            else HTTPException(403, "利用する権限がありません。")
        )
        _list_profiles(mcp, "bv-other")
        run, _ = _ask(monkeypatch, [_chat()], thread_id=first.thread_id)
    assert _errors(run) == {"call-1": UNAVAILABLE}
    details = json.dumps(
        [item.model_dump(mode="json") for item in run.span_details.values()], ensure_ascii=False
    )
    assert "「新しい会話」" in details
    assert "bv-other" not in details and "権限がありません" not in details


def test_other_failures_keep_their_reason(monkeypatch: MonkeyPatch, mcp: FakeProductMcp) -> None:
    """プロファイルは使えるときの失敗（資料が無い・版が違うなど）は、呼び先の理由のまま返す。"""
    first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
    mcp.outputs["rag_chat"] = HTTPException(409, "合成の理由")
    _list_profiles(mcp, "bv-a", "bv-other")
    run, model = _ask(monkeypatch, [_chat()], thread_id=first.thread_id)
    assert _errors(run) == {"call-1": "mcp.tool_error"}
    assert "合成の理由" in json.dumps(model.calls[-1].input, ensure_ascii=False, default=str)
    # 一覧を読めなければ、使えないとは決めない。
    mcp.outputs["rag_list_search_answer_profiles"] = McpToolError("X", "失敗", status=502)
    run, _ = _ask(monkeypatch, [_chat()], thread_id=first.thread_id)
    assert _errors(run) == {"call-1": "mcp.tool_error"}


@pytest.mark.parametrize("remaining", [["bv-other"], ["bv-other", "bv-c"]], ids=["one", "two"])
def test_profile_removed_from_the_agent_scope_is_not_used(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp, remaining: list[str]
) -> None:
    """業務 Agent の範囲から外れたら、範囲を広げず、残りのプロファイルにも切り替えない。"""
    first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
    runtime_repository.patch_agent(
        AGENT_ID,
        AgentProfilePatch(
            data_scopes={
                "rag": AgentDataScope(profile_ids=remaining, default_profile_id=remaining[0])
            }
        ),
    )
    run, model = _ask(monkeypatch, [_chat()], thread_id=first.thread_id)
    assert _errors(run) == {"call-1": UNAVAILABLE}
    assert len(mcp.calls_of("rag_chat")) == 1
    # 指示でも、残りのプロファイルを使うとは伝えない。
    instructions = str(model.calls[0].system_instructions)
    assert "bv-other" not in instructions and "「新しい会話」を始めるよう" in instructions
    schemas = [str(getattr(tool, "params_json_schema", "")) for tool in model.calls[0].tools]
    assert schemas and not any("bv-other" in schema for schema in schemas)
    assert "「新しい会話」" in json.dumps(model.calls[-1].input, ensure_ascii=False, default=str)


def _selected(profile: str | None) -> dict[str, Any]:
    return {
        "file_scope": {
            "method": "only",
            "selected": [{"document_id": "doc-1", "file_name": "合成.md"}],
            "search_answer_profile_id": profile,
        }
    }


def test_files_of_another_profile_are_refused_before_saving(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """違うプロファイルで選んだファイルの質問は保存せず、「新しい会話」を案内する。"""
    from app.features.agent import file_review

    first, _ = _ask(monkeypatch, [_chat(profile="bv-a")])
    monkeypatch.setattr(file_review, "selection_limit", lambda *_args: 5)
    monkeypatch.setattr(agent_router, "_schedule_builtin_run", lambda _run: None)
    monkeypatch.setattr(agent_router, "_run_creator_user_uuid", lambda _request: USER_UUID)
    monkeypatch.setattr(agent_router, "_may_continue_thread", lambda *_args: True)

    def post(**body: Any) -> Any:
        return client.post(
            "/api/runs",
            json={"goal": "合成の質問", "agent_id": AGENT_ID, "draft": True, **body},
        )

    refused = post(thread_id=first.thread_id, **_selected("bv-b"))
    assert refused.status_code == 422, refused.text
    assert "「新しい会話」" in refused.text and "bv-a" not in refused.text
    thread = runtime_repository.get_thread(first.thread_id or "", user_uuid=USER_UUID)
    assert [run.id for run in thread.runs] == [first.id]
    # 同じプロファイルのファイル・プロファイルの分からない選択・新しい会話では受け付ける。
    for body in (
        {"thread_id": first.thread_id, **_selected("bv-a")},
        {"thread_id": first.thread_id, **_selected(None)},
        _selected("bv-b"),
    ):
        assert post(**body).status_code == 200
    # 固定は利用者が書けない。
    forged = post(metadata={data_scope.THREAD_PROFILES_METADATA_KEY: {"rag": "bv-b"}})
    assert forged.status_code == 422, forged.text


def test_selected_files_fix_the_profile_without_hiding_personal_documents(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """選んだファイルの質問もそのプロファイルに固定する。RAG の claim は付けない（#7274）。"""
    first, _ = _ask(monkeypatch, [_chat(profile="bv-b")], **_selected("bv-a"))
    assert thread_profiles(first.metadata) == {"rag": "bv-a"}
    _ask(monkeypatch, [_chat()], thread_id=first.thread_id, **_selected("bv-a"))
    assert _sent(mcp, "rag_chat") == ["bv-a", "bv-a"]
    assert all("profile_ids" not in call["claims"] for call in mcp.calls_of("rag_chat"))
    with pytest.raises(FileScopeError):
        _create(thread_id=first.thread_id, **_selected("bv-b"))


def test_agent_chat_over_mcp_keeps_the_profile(
    monkeypatch: MonkeyPatch, mcp: FakeProductMcp
) -> None:
    """MCP の `agent_chat` に `thread_id` を渡して続ける会話も同じ（応答の形は変えない）。"""
    monkeypatch.setattr(mcp_server, "wait_poll_seconds", 0.01)
    runtime_repository.publish_agent(AGENT_ID)
    _script(monkeypatch, [_chat(profile="bv-a")], ANSWER, [_chat(profile="bv-b")], ANSWER)

    def ask(**arguments: Any) -> dict[str, Any]:
        response = client.post(
            "/api/mcp",
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "agent_chat",
                    "arguments": {"agent_id": AGENT_ID, "question": "合成の質問", **arguments},
                },
            },
        )
        output: dict[str, Any] = response.json()["result"]["structuredContent"]
        assert output["answer"] == "合成の回答です。", output
        return output

    first = ask()
    ask(thread_id=first["thread_id"])
    assert _sent(mcp, "rag_chat") == ["bv-a", "bv-a"]
