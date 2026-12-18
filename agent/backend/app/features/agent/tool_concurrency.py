"""同じ Run の SDK 呼び出しで信頼した読み取りだけを重ねる（#2631）。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterable
from contextlib import asynccontextmanager, nullcontext

from app.features.agent.tools import ToolDefinition

# SDK の実行枠と、そのうち同一接続の読み取りを同時に送る上限。
RUN_SLOTS = 4
CONNECTION_READS = 2
PREDECESSOR_FAILED = "tool.predecessor_incomplete"


class ToolBarrier:
    """SDK が開始した順に入場する。書き込みの後ろの読み取りは追い越さない。

    SDK が承認待ちなどで実行しなかった呼び出しもある。先行する呼び出しの成功を
    確かめられないときは、後続の書き込みを待ち続けず、モデルへ未実行を返す。
    """

    def __init__(self) -> None:
        self._entrance = asyncio.Lock()
        self._idle = asyncio.Event()
        self._idle.set()
        self._active = 0
        self._connections: dict[str, asyncio.Semaphore] = {}
        self._pending: dict[str, None] = {}
        self._interrupted = False

    def begin_turn(self, call_ids: Iterable[str]) -> None:
        self._pending = dict.fromkeys(call_ids)

    def succeeded(self, call_id: str) -> None:
        self._pending.pop(call_id, None)

    @asynccontextmanager
    async def enter(self, definition: ToolDefinition | None, call_id: str) -> AsyncIterator[bool]:
        read = definition is not None and definition.trusted_read_only
        server = definition.mcp_server_id if definition is not None else None
        # 直列の操作は実行中も入口を保持する。読み取りは入場が済めば次へ譲る。
        async with self._entrance:
            if not read:
                await self._idle.wait()
                ready = not self._interrupted and next(iter(self._pending), call_id) == call_id
                try:
                    yield ready
                except asyncio.CancelledError:
                    # SDK の時間切れでも to_thread の handler は動いている可能性がある。
                    self._interrupted = True
                    raise
                return
            # 接続の枠を待つ間も先行する読み取りに数え、別の接続の読み取りは待たせない。
            slot = (
                self._connections.setdefault(server, asyncio.Semaphore(CONNECTION_READS))
                if server
                else nullcontext()
            )
            self._active += 1
            self._idle.clear()
        try:
            async with slot:
                try:
                    yield not self._interrupted
                except asyncio.CancelledError:
                    self._interrupted = True
                    raise
        finally:
            self._active -= 1
            if not self._active:
                self._idle.set()
