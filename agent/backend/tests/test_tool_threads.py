"""ツールを待つ Run が増えても、ほかの処理の thread を使い切らない（#7604）。"""

from __future__ import annotations

import asyncio
import contextlib
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from typing import Any

import pytest
import test_builtin_runtime as scripted
from agents.testing import ScriptedModel, assistant_message, function_call
from pytest import MonkeyPatch
from test_builtin_runtime import LOOKUP, _Calls, _create_run, _script

from app.features.agent import builtin_runtime, tool_threads
from app.features.agent.runtime import AgentProfile, RunCreateRequest, RunStatus, runtime_repository
from app.features.agent.tools import ToolCall, tool_registry

calls = scripted.calls
PLAIN_AGENT_ID = "test7604-plain"


@pytest.fixture
def plain_agent() -> Iterator[None]:
    """ツールを使わない業務 Agent。"""
    runtime_repository.create_agent(AgentProfile(id=PLAIN_AGENT_ID, name="ツールなし"))
    try:
        yield
    finally:
        repository: Any = runtime_repository
        with repository._lock:
            for run_id in [k for k, r in repository._runs.items() if r.agent_id == PLAIN_AGENT_ID]:
                repository._runs.pop(run_id)
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(PLAIN_AGENT_ID)


async def test_waiting_tools_do_not_block_other_runs(
    monkeypatch: MonkeyPatch, calls: _Calls, plain_agent: None
) -> None:
    """ツールの thread が埋まっても、ツールを使わない Run と既定の executor の処理は進む。"""
    del calls, plain_agent
    _script(monkeypatch)
    # 先に始める 3 件はツールを呼び、最後の 1 件は呼ばない。
    plain = ScriptedModel([[assistant_message("こんにちは。")]])
    models = [
        ScriptedModel(
            [
                [function_call(LOOKUP, {"query": "売上"}, call_id=f"call-{index}")],
                [assistant_message("3 件です。")],
            ]
        )
        for index in range(3)
    ]
    monkeypatch.setattr(
        builtin_runtime, "model_factory", lambda _target: models.pop(0) if models else plain
    )
    release = threading.Event()
    started: list[str] = []

    def slow_lookup(_arguments: dict[str, Any], context: Any) -> dict[str, Any]:
        started.append(context.run_id)
        assert release.wait(20)
        return {"rows": 3}

    monkeypatch.setitem(tool_registry._handlers, LOOKUP, slow_lookup)
    # どちらも 2 本。ツールが既定の executor を使えば、2 件で埋まって下の処理が返らない。
    asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(2))
    with ThreadPoolExecutor(2) as tools:
        monkeypatch.setattr(tool_threads, "_executor", tools)
        tool_runs = [_create_run() for _ in range(3)]
        tasks = [asyncio.create_task(builtin_runtime.execute_run(run_id)) for run_id in tool_runs]
        try:
            async with asyncio.timeout(15):
                # 2 件がツールの thread を埋め、3 件目も始まるまで進める。
                while len(started) < 2 or models:
                    await asyncio.sleep(0.01)
                assert await asyncio.to_thread(lambda: "ok") == "ok"
                other = runtime_repository.create_builtin_run(
                    RunCreateRequest(goal="こんにちは", agent_id=PLAIN_AGENT_ID)
                )
                await builtin_runtime.execute_run(other.id)
            assert runtime_repository.get_run(other.id).status == RunStatus.COMPLETED
            assert not release.is_set()
        finally:
            release.set()
            await asyncio.gather(*tasks)
    assert {runtime_repository.get_run(run_id).status for run_id in tool_runs} == {
        RunStatus.COMPLETED
    }
    assert sorted(started) == sorted(tool_runs)


async def test_cleanup_calls_use_the_tool_threads(monkeypatch: MonkeyPatch, calls: _Calls) -> None:
    """取消の後始末（NL2SQL のジョブの取消など。打ち切らない呼び出し）も専用の thread で動く。"""
    del calls
    threads: list[str] = []

    def lookup(_arguments: dict[str, Any], _context: Any) -> dict[str, Any]:
        threads.append(threading.current_thread().name)
        return {"rows": 3}

    monkeypatch.setitem(tool_registry._handlers, LOOKUP, lookup)
    recorder = builtin_runtime._ToolRecorder(_create_run())
    call = ToolCall(name=LOOKUP, arguments={"query": "売上"}, trace_id="c1")
    await recorder.call(call, cleanup=True)
    [name] = threads
    assert name.startswith("agent-tool")


async def test_tool_thread_inherits_the_context() -> None:
    """取消の印・trace・実行の所有の証明は文脈で渡るので、thread に引き継ぐ。"""
    marker: ContextVar[str] = ContextVar("marker")
    marker.set("run-a")

    name, value = await tool_threads.run_tool_in_thread(
        lambda: (threading.current_thread().name, marker.get())
    )

    assert value == "run-a"
    assert name.startswith("agent-tool")
