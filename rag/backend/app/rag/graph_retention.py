"""構築者のセッションを引き継がず、Graph の回収を少量ずつ進める。"""

import asyncio
import logging
from contextlib import closing
from functools import partial

from app.clients.graph_retention import Retired, pending, retire
from app.clients.oracle import OracleClient
from app.rag.request_context import system_access_context
from app.rag.system_schema_runtime import system_schema_runtime

_LOG = logging.getLogger(__name__)


def _run(target: Retired) -> None:
    with closing(OracleClient().open_dedicated_connection()) as conn:
        retire(conn, target)


async def reclaim(targets: list[Retired]) -> int:
    """対象をすぐに回収し、残った数を返す。残りは run_graph_retention が続ける。"""
    remaining = 0
    for target in targets:
        try:
            await asyncio.to_thread(_run, target)
        except Exception as exc:
            remaining += 1
            _LOG.warning("Graph の回収を保留しました（%s）。", type(exc).__name__)
    return remaining


async def run_graph_retention(stop: asyncio.Event) -> None:
    after: tuple[str, str] | None = None
    with system_access_context():
        while not stop.is_set():
            try:
                await asyncio.wait_for(stop.wait(), timeout=300)
                return
            except TimeoutError:
                pass
            try:
                if not await system_schema_runtime.is_ready():
                    continue
                targets = await OracleClient()._run_transaction(partial(pending, after=after))
            except Exception as exc:
                _LOG.warning("Graph の回収対象を取得できません（%s）。", type(exc).__name__)
                continue
            if not targets:
                after = None
            for target in targets:
                if stop.is_set():
                    return
                after = target.kb, target.build
                await reclaim([target])
