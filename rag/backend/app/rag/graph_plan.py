"""管理者が指定した公開版に対してだけ、専用接続で計画を一度生成する。"""

import asyncio
import logging
from collections import deque
from contextlib import closing
from functools import lru_cache
from threading import Lock
from time import monotonic

from pydantic import ValidationError

from app.clients.graph_authorized import AuthorizedGraph, _head
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.clients.oracle_call_timeout import applied_call_timeout, db_call_timeout
from app.config import get_settings
from app.rag.graph_select_ai import SelectAIPolicy, SelectAIResult, _ready, select_ai_search
from app.schemas.graph_search import GraphSearchRequest

_lock = Lock()
_calls: deque[float] = deque()


@lru_cache(maxsize=1)
def _parse(raw: str) -> SelectAIPolicy | None:
    try:
        return SelectAIPolicy.model_validate_json(raw)
    except ValidationError:
        logging.getLogger(__name__).warning("graph_select_ai_invalid_policy")
        return None


def policy_for(keys: list[str]) -> SelectAIPolicy | None:
    settings = get_settings()
    if (
        settings.graph_select_ai_hourly_calls <= 0
        or len(keys) != 1
        or not settings.graph_select_ai_policy_json
    ):
        return None
    policy = _parse(settings.graph_select_ai_policy_json)
    return policy if policy and policy.enabled and keys == [policy.knowledge_base_id] else None


def capable(conn: OracleConnectionProtocol, kb: str) -> bool:
    policy = policy_for([kb])
    if not policy:
        return False
    try:
        head = _head(conn, kb)
        return bool(head and head["build_id"] == policy.build_id and _ready(conn, policy))
    except Exception:
        return False


def _reserve(policy: SelectAIPolicy, deadline: float) -> bool:
    # 失敗も 1 回に含める。予約はプロセス単位で、再起動をまたぐ総額の保証ではない。
    if policy_for([policy.knowledge_base_id]) != policy:
        return False
    limit = get_settings().graph_select_ai_hourly_calls
    with _lock:
        now = monotonic()
        while _calls and _calls[0] <= now - 3600:
            _calls.popleft()
        if now >= deadline or len(_calls) >= limit:
            return False
        _calls.append(now)
        return True


async def generate(
    graph: AuthorizedGraph, request: GraphSearchRequest, policy: SelectAIPolicy
) -> SelectAIResult | None:
    seconds = get_settings().graph_select_ai_timeout_seconds
    deadline = monotonic() + seconds

    def once() -> SelectAIResult:
        # 切断時にもモデルの呼び出しを再試行しない。
        with (
            closing(OracleClient().open_dedicated_connection()) as conn,
            db_call_timeout(seconds),
            applied_call_timeout(conn),
        ):
            return select_ai_search(
                conn,
                graph,
                request.model_copy(update={"strategy": "auto"}),
                policy=policy,
                reserve=lambda: _reserve(policy, deadline),
            )

    try:
        return await asyncio.wait_for(asyncio.to_thread(once), seconds)
    except Exception:
        return None
