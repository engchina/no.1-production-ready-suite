"""同じ実行の排他境界。実際の SDK の呼び出しは test_tool_call_boundary で確認する。"""

import asyncio
from collections import Counter

import pytest

from app.features.agent.tool_concurrency import ToolBarrier
from app.features.agent.tools import ToolDefinition, ToolPermissionLevel


def _read(server: str) -> ToolDefinition:
    return ToolDefinition(
        name="read", description="合成", input_schema={}, output_schema={}, mcp_server_id=server
    )


async def test_connection_limit_does_not_block_other_connections() -> None:
    barrier = ToolBarrier()
    active: Counter[str] = Counter()
    release = asyncio.Event()
    other = asyncio.Event()

    async def read(server: str, n: int) -> None:
        async with barrier.enter(_read(server), str(n)) as ready:
            assert ready
            active[server] += 1
            if server == "b":
                other.set()
            await release.wait()
            active[server] -= 1

    async with asyncio.TaskGroup() as group:
        for n, server in enumerate(("a", "a", "a", "b")):
            group.create_task(read(server, n))
        await asyncio.wait_for(other.wait(), timeout=5)
        assert active == {"a": 2, "b": 1}
        release.set()


@pytest.mark.parametrize(
    "changes",
    [
        {"permission_level": ToolPermissionLevel.WRITE},
        {"side_effects": True},
        {"annotations_trusted": False, "idempotent": True},
    ],
)
async def test_unconfirmed_predecessor_blocks_exclusive_operation(
    changes: dict[str, object],
) -> None:
    barrier = ToolBarrier()
    exclusive = _read("a").model_copy(update=changes)
    barrier.begin_turn(["first", "second", "read"])
    async with barrier.enter(exclusive, "second") as ready:
        assert not ready
    # 失敗の後も独立した読み取りは許可する。次の応答では再び実行できる。
    async with barrier.enter(_read("a"), "read") as ready:
        assert ready
    barrier.begin_turn(["next"])
    async with barrier.enter(exclusive, "next") as ready:
        assert ready


async def test_cancelled_handler_prevents_overlap_even_after_turn_change() -> None:
    barrier = ToolBarrier()
    entered = asyncio.Event()

    async def write() -> None:
        async with barrier.enter(None, "write") as ready:
            assert ready
            entered.set()
            await asyncio.Event().wait()

    task = asyncio.create_task(write())
    await asyncio.wait_for(entered.wait(), timeout=5)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    barrier.begin_turn(["read"])
    async with barrier.enter(_read("a"), "read") as ready:
        assert not ready


@pytest.mark.parametrize("ids", [["same", "same"], [""], ["  "]])
async def test_ambiguous_call_ids_never_release_a_following_write(ids: list[str]) -> None:
    barrier = ToolBarrier()
    barrier.begin_turn([*ids, "next"])
    for call_id in ids:
        async with barrier.enter(_read("a"), call_id) as ready:
            assert not ready
        async with barrier.enter(None, call_id) as ready:
            assert not ready
    async with barrier.enter(None, "next") as ready:
        assert not ready
