"""構築者のセッションを引き継がず、期限の切れた Graph 構築を少量ずつ記録する。"""

import asyncio
import logging
from contextlib import closing
from functools import partial

from app.clients.graph_expiration import Pending, pending, process
from app.clients.oracle import OracleClient
from app.rag.request_context import system_access_context
from app.rag.system_schema_runtime import system_schema_runtime

_LOG = logging.getLogger(__name__)


def _run(target: Pending) -> None:
    with closing(OracleClient().open_dedicated_connection()) as conn:
        process(conn, target)


async def run_graph_expiration(stop: asyncio.Event) -> None:
    after: Pending | None = None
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
                _LOG.warning("期限の切れた Graph 構築を取得できません（%s）。", type(exc).__name__)
                continue
            if not targets:
                after = None
            for target in targets:
                if stop.is_set():
                    return
                after = target
                try:
                    await asyncio.to_thread(_run, target)
                except Exception as exc:
                    _LOG.warning(
                        "期限の切れた Graph 構築の記録を保留しました（%s）。", type(exc).__name__
                    )
