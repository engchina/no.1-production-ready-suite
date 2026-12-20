"""外部の API キーから業務 Agent を通り、実際の製品の MCP を呼ぶ合成検査。"""

from __future__ import annotations

import time
from importlib import import_module
from pathlib import Path
from typing import Any

from agents.testing import ModelStep, ScriptedModel, assistant_message, function_call
from fastapi import FastAPI

from app.features.agent import builtin_runtime
from app.features.agent.builtin_runtime import ModelTarget
from app.features.agent.config import runtime_config_store
from app.features.agent.run_claim import RunClaim
from app.features.agent.runtime import AgentProfile, runtime_repository
from app.features.agent.skills import AgentSkillDefinition, SkillMcpRequirement, skill_registry
from app.features.agent.tools import ToolDefinition, ToolPermissionLevel, tool_registry
from app.security.domain import RoleRecord
from app.security.permissions import RUNS_OPERATE, RUNS_VIEW
from app.security.service import SecurityService, set_security_service
from app.security.store import InMemorySecurityStore
from app.settings import get_settings

AGENT = "boundary"
WRITE = "boundary_write"
READ = "rag__rag_read_source"
QUERY = "nl2sql__nl2sql_query"


def _model(directory: Path, *, read_only: bool = False) -> ScriptedModel:
    reads = [
        function_call(READ, {"document_id": f"d{i}", "chunk_id": f"c{i}"}, call_id=f"read-{i}")
        for i in (1, 2)
    ]
    write = function_call(WRITE, {}, call_id="write")
    if (directory / "hold_reads").exists():
        query = function_call(
            QUERY,
            {
                "question": "社員一覧を確認したい",
                "profile_id": "default",
                "row_limit": 2,
                "wait_seconds": 0,
            },
            call_id="query",
        )
        return ScriptedModel([[query], [*reads, write], [assistant_message("完了。")]])

    def verify(call: Any) -> Any:
        # 質問やツール引数には含まない 2 文書の合成本文がモデルに渡ること。
        assert all(f"合成項目 {label}" in str(call.input) for label in ("A", "B"))
        return [assistant_message("確認しました。")]

    search = function_call(
        "rag__rag_search",
        {"query": "合成項目", "search_answer_profile_id": "bv-1"},
        call_id="search",
    )
    scenario = directory / "joint-query"
    if scenario.exists():
        # 発見は済んだ後に停止する。台本は応答だけを読み、障害の指定を判断には使わない。
        def begin(_: Any) -> Any:
            order, *offline = scenario.read_text().split()
            for product in offline:
                (directory / ("outage-" + product)).touch()
            query_op = function_call(
                QUERY,
                {
                    "question": "社員一覧を確認したい",
                    "profile_id": "default",
                    "row_limit": 1,
                    "wait_seconds": 15,
                },
                call_id="query",
            )
            return [query_op, search, write] if order == "sql" else [search, query_op, write]

        def check_results(call: Any) -> Any:
            payload = str(call.input)
            rag = all(f"合成項目 {label}" in payload for label in ("A", "B"))
            sql = '"DEPARTMENT_ID": "DEPARTMENT-1"' in payload
            if rag and sql:
                return [assistant_message("記録しました。")]
            if rag or sql:
                return [
                    assistant_message(
                        "資料だけ確認できました。" if rag else "一覧だけ確認できました。"
                    )
                ]
            # 両方失敗した場合、モデルの誤った成功報告は Runtime が遮断する。
            return [assistant_message("両方の確認を完了しました。")]

        return ScriptedModel([ModelStep.respond(begin), ModelStep.respond(check_results)])

    if (directory / "revoke-after-search").exists():
        # 検索結果を受け取った後、次の HTTP 要求の直前に対象利用者だけの権限を狭める。
        def revoke(call: Any) -> Any:
            verify(call)
            assert "原文限定" not in str(call.input)
            import_module("boundary_support").Client().revoke_kb()
            return reads

        def verify_reads(call: Any) -> Any:
            payload = str(call.input)
            assert "原文限定A" in payload and "原文限定B" not in payload
            assert "source_not_found" in payload
            return [assistant_message("許可された資料だけ確認しました。")]

        return ScriptedModel([[search], ModelStep.respond(revoke), ModelStep.respond(verify_reads)])

    if (directory / "access-check").exists():
        return ScriptedModel([[search], reads, ModelStep.respond(verify)])

    if (directory / "combined").exists():
        # 原文を読んだ後だけ照会を許し、照会結果が次の入力に届くまで回答しない。
        def query_after_read(call: Any) -> Any:
            verify(call)
            return [
                function_call(
                    QUERY,
                    {
                        "question": "社員一覧を確認したい",
                        "profile_id": "default",
                        "row_limit": 1,
                        "wait_seconds": 15,
                    },
                    call_id="query",
                )
            ]

        def finish(call: Any) -> Any:
            payload = str(call.input)
            assert '"returned_count": 1,' in payload
            assert '"DEPARTMENT_ID": "DEPARTMENT-1"' in payload
            return verify(call)

        return ScriptedModel(
            [[search], reads, ModelStep.respond(query_after_read), ModelStep.respond(finish)]
        )
    return ScriptedModel(
        [[search], reads if read_only else [*reads, write], ModelStep.respond(verify)]
    )


def build_app(*, backend: str = "memory", extra_permissions: tuple[str, ...] = ()) -> FastAPI:
    from app.main import app

    support = import_module("boundary_support")
    directory: Path = support.shared_dir()
    settings = get_settings()
    assert settings.agent_runtime_repository_backend == backend
    # 照会を実行中のまま返し、次の読み取り中に同じ Run から取り消す。
    settings.agent_nl2sql_job_wait_seconds = 0
    store = InMemorySecurityStore()
    store._ensure_system_admin_role()
    service = SecurityService(store, settings)
    set_security_service(service)
    support.seed(
        service,
        RoleRecord,
        permissions={RUNS_OPERATE, RUNS_VIEW, *extra_permissions},
        agent_ids={AGENT},
    )

    def write(_arguments: Any, _context: Any) -> dict[str, bool]:
        with (directory / "writes").open("a", encoding="utf-8") as stream:
            stream.write("1\n")
        return {"ok": True}

    tool_registry.register(
        ToolDefinition(
            name=WRITE,
            description="合成の記録を追加する",
            input_schema={"type": "object", "properties": {}, "additionalProperties": False},
            output_schema={"type": "object"},
            permission_level=ToolPermissionLevel.WRITE,
            side_effects=True,
        ),
        write,
    )
    skill_registry.upsert_custom(
        AgentSkillDefinition(
            id=AGENT,
            name="合成の参照",
            instructions="資料と一覧を確認する。",
            mcp_requirements=[
                SkillMcpRequirement(server_id="rag", tool_names=["rag_search", "rag_read_source"]),
                SkillMcpRequirement(server_id="nl2sql", tool_names=["nl2sql_query"]),
                SkillMcpRequirement(server_id="control-plane", tool_names=[WRITE]),
            ],
        )
    )
    runtime_config_store.patch_tool_policy(
        allow=[QUERY, WRITE, "nl2sql__nl2sql_cancel_job"], ask=[], deny=[]
    )
    if not any(a.id == AGENT for a in runtime_repository.list_agents()):
        runtime_repository.create_agent(
            AgentProfile(id=AGENT, name="合成の業務", skill_ids=[AGENT])
        )
    builtin_runtime.resolve_model_target = lambda model_id="": ModelTarget(
        model_id=model_id or "test", endpoint="https://example.invalid", project_ocid="", api_key=""
    )
    execute = builtin_runtime.execute_run

    async def tracked_run(run_id: str, *, claim: RunClaim | None = None) -> None:
        try:
            await execute(run_id, claim=claim)
        finally:
            (directory / f"finished-{run_id}").touch()

    builtin_runtime.execute_run = tracked_run
    builtin_runtime.model_factory = lambda _: _model(directory)
    return app


def check(client: Any) -> None:
    def call(tool: str, **args: Any) -> Any:
        output = client.call(tool, args, product="agent")["result"]
        assert not output.get("isError"), tool
        return output["structuredContent"]

    directory: Path = client.dir
    assert any(a["id"] == AGENT for a in call("agent_list")["agents"])
    first = call("agent_chat", agent_id=AGENT, question="合成項目を確認", wait_seconds=25)
    assert first["status"] == "completed", first["status"]
    assert "確認しました" in first["answer"]
    observed = call("agent_get_run_observation", run_id=first["run_id"])
    calls = observed["tool_calls"]
    assert {(e["document_id"], e["chunk_id"]) for e in observed["evidence"]} == {
        ("d1", "c1"),
        ("d2", "c2"),
    }
    assert sorted(c["name"] for c in calls) == sorted(["rag__rag_search", READ, READ, WRITE])
    assert all(c["status"] == "completed" for c in calls)
    writes = directory / "writes"
    assert writes.read_text() == "1\n"

    hold = directory / "hold_reads"
    hold.touch()
    try:
        second = call("agent_chat", agent_id=AGENT, question="一覧と資料を確認", wait_seconds=0)
        run_id = second["run_id"]
        deadline = time.monotonic() + 25
        for name in ("blocked-job", "reading-d1", "reading-d2"):
            while not (directory / name).exists():
                assert time.monotonic() < deadline, name
                time.sleep(0.05)
        job_id = (directory / "blocked-job").read_text().strip()
        call("agent_cancel_run", run_id=run_id)
    finally:
        hold.unlink()
    response = client.call(
        "nl2sql_get_job", {"job_id": job_id, "wait_seconds": 10}, product="nl2sql"
    )
    job = response["result"]["structuredContent"]
    assert job["status"] == "error" and job["error_code"] == "JOB_CANCELLED"
    # 取消応答だけでなく、実行タスクが終了してから書き込み件数を検査する。
    deadline = time.monotonic() + 25
    while not (directory / f"finished-{run_id}").exists():
        assert time.monotonic() < deadline
        time.sleep(0.05)
    assert call("agent_get_run", run_id=run_id)["status"] == "cancelled"
    assert writes.read_text() == "1\n"

    (directory / "combined").touch()
    joint = call("agent_chat", agent_id=AGENT, question="資料と一覧を確認", wait_seconds=25)
    assert joint["status"] == "completed"
    result = call("agent_get_run_observation", run_id=joint["run_id"])
    assert {e["document_id"] for e in result["evidence"]} >= {"d1", "d2"}
    assert sorted(c["name"] for c in result["tool_calls"]) == sorted(
        ["rag__rag_search", READ, READ, QUERY]
    )
    assert all(c["status"] == "completed" for c in result["tool_calls"])
    assert (directory / "executed").read_text() == "1"
    assert writes.read_text() == "1\n"
