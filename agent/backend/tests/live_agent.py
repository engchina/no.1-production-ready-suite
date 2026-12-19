"""既定の実モデルで合成の読み取りと承認後の書き込みを確認する。専用プロセスで実行する。"""

from __future__ import annotations

import logging
import os
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from unittest.mock import patch
from uuid import uuid4

READ = "sample_lookup"
WRITE = "sample_register"
LIMIT = 3


def check(snapshot: Path, stack: ExitStack) -> None:
    import anyio
    import httpx

    from app.features.agent import builtin_runtime, run_facts_store
    from app.features.agent.runtime import (
        AgentProfile,
        AgentRuntimeRepository,
        ApprovalDecisionRequest,
        RunCreateRequest,
        RunEventType,
        RunStatus,
        StepStatus,
        set_runtime_repository,
    )
    from app.features.agent.skills import (
        AgentSkillDefinition,
        SkillMcpRequirement,
        skill_registry,
    )
    from app.features.agent.tools import (
        ToolDefinition,
        ToolInvocationContext,
        ToolPermissionLevel,
        tool_registry,
    )

    run_facts_store.configure(None)
    target = builtin_runtime.resolve_model_target()
    endpoint = httpx.URL(target.endpoint)
    if target.uses_anthropic_messages or endpoint.scheme != "https":
        raise ValueError

    # SDK の再試行も送信ごとに数える。外部には登録したモデルの接続先だけを許す。
    sent = 0
    client_class = builtin_runtime._ParameterDroppingHttpClient
    send = client_class._send_single_request

    async def bounded(client: Any, request: Any) -> Any:
        nonlocal sent
        url = request.url
        if sent >= LIMIT or (url.scheme, url.host, url.port) != (
            endpoint.scheme,
            endpoint.host,
            endpoint.port,
        ):
            raise RuntimeError
        sent += 1
        return await send(client, request)

    stack.enter_context(patch.object(client_class, "_send_single_request", bounded))
    reference = uuid4().hex[:12]
    receipt = uuid4().hex[:12]
    reads: list[dict[str, Any]] = []
    effects: list[tuple[dict[str, Any], str | None]] = []

    def lookup(args: dict[str, Any], context: ToolInvocationContext) -> dict[str, Any]:
        reads.append(args)
        return {"reference": reference}

    def register(args: dict[str, Any], context: ToolInvocationContext) -> dict[str, Any]:
        effects.append((args, context.approval_id))
        return {"receipt": receipt}

    for name, description, field, handler in [
        (READ, "合成の項目の識別子から参照番号を取得する。", "item", lookup),
        (WRITE, "参照番号を一度登録し、受付番号を返す。", "reference", register),
    ]:
        tool_registry.register(
            ToolDefinition(
                name=name,
                description=description,
                input_schema={
                    "type": "object",
                    "properties": {field: {"type": "string"}},
                    "required": [field],
                    "additionalProperties": False,
                },
                output_schema={"type": "object"},
                permission_level=ToolPermissionLevel.WRITE
                if name == WRITE
                else ToolPermissionLevel.READ,
                side_effects=name == WRITE,
            ),
            handler,
        )
    skill = skill_registry.upsert_custom(
        AgentSkillDefinition(
            id="sample-operations",
            name="合成項目の操作",
            instructions=(
                "## Step 1: 参照番号を調べる\n項目の識別子から参照番号を取得する。\n\n"
                "## Step 2: 登録を依頼されたとき\n"
                "取得した参照番号だけを登録し、受付番号をそのまま回答する。"
            ),
            mcp_requirements=[
                SkillMcpRequirement(server_id="control-plane", tool_names=[READ, WRITE])
            ],
        )
    )
    repo = AgentRuntimeRepository(snapshot)
    set_runtime_repository(repo)
    profile = AgentProfile(id="sample-agent", name="合成の業務 Agent", skill_ids=[skill.id])
    repo.create_agent(profile)
    item = "A17"
    run = repo.create_builtin_run(
        RunCreateRequest(
            goal=f"識別子 {item} の参照番号を調べて一度だけ登録し、受付番号を教えてください。",
            agent_id=profile.id,
        ),
        created_by_user_uuid=str(uuid4()),
    )
    anyio.run(builtin_runtime.execute_run, run.id)
    repo.flush_writes()
    api = AgentRuntimeRepository(snapshot)
    set_runtime_repository(api)
    pending = api.get_run(run.id)
    if pending.status != RunStatus.WAITING_APPROVAL or reads != [{"item": item}] or effects:
        raise RuntimeError
    [approval] = pending.approvals
    args = {"reference": reference}
    if approval.tool_call.name != WRITE or approval.tool_call.arguments != args:
        raise RuntimeError
    decision = ApprovalDecisionRequest(approved=True)
    api.decide_approval(approval.id, decision)
    api.flush_writes()
    for _ in range(2):
        resumed = AgentRuntimeRepository(snapshot)
        set_runtime_repository(resumed)
        resumed.decide_approval(approval.id, decision)
        anyio.run(builtin_runtime.resume_run, run.id)
        resumed.flush_writes()
        final = AgentRuntimeRepository(snapshot).get_run(run.id)
        if (
            final.status != RunStatus.COMPLETED
            or effects != [(args, approval.id)]
            or reads != [{"item": item}]
        ):
            raise RuntimeError
        if [s.status for s in final.steps] != [StepStatus.COMPLETED] * 2:
            raise RuntimeError
        if sum(e.type == RunEventType.APPROVAL_DECIDED for e in final.events) != 1:
            raise RuntimeError
        [answer] = [a for a in final.artifacts if a.kind == "answer"]
        if receipt not in str(answer.content["text"]) or sent < 3:
            raise RuntimeError


def main() -> int:
    if os.getenv("SUITE_LIVE_SYNTHETIC") != "1":
        print("Agent 未実行")
        return 2
    os.environ["AGENT_RUNTIME_REPOSITORY_BACKEND"] = "memory"
    logging.disable(logging.CRITICAL)
    root = Path.cwd().parents[1] / "tmp"
    try:
        root.mkdir(exist_ok=True)
        with (
            TemporaryDirectory(dir=root) as work,
            open(os.devnull, "w") as sink,
            redirect_stdout(sink),
            redirect_stderr(sink),
            ExitStack() as stack,
        ):
            check(Path(work) / "snapshot.json", stack)
    except Exception:
        print("Agent 失敗")
        return 1
    print("Agent ツール選択・承認後の復元・重複抑止 成功")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
