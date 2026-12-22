"""管理者が指定した公開版に対してだけ、専用接続で計画を一度生成する。"""

import asyncio
import logging
from collections.abc import Callable
from contextlib import closing
from functools import lru_cache
from threading import Event
from time import monotonic

from app.clients.graph_authorized import AuthorizedGraph, _head, load_authorized_graph
from app.clients.graph_plan_quota import reserve_plan_call
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.clients.oracle_call_timeout import applied_call_timeout, db_call_timeout
from app.config import get_settings
from app.rag.graph_search import search_graph
from app.rag.graph_select_ai import (
    SelectAIPolicy,
    SelectAIResult,
    _ready,
    compatible,
    parse_policy,
    select_ai_search,
    start_current,
    timed_out,
)
from app.schemas.graph_search import GraphSearchRequest


@lru_cache(maxsize=1)
def _parse(raw: str) -> SelectAIPolicy | None:
    try:
        return parse_policy(raw)
    except (ValueError, RecursionError):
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
        if not head or head["build_id"] != policy.build_id or not _ready(conn, policy):
            return False
        # policy_for が指定した単一の KB だけを読む。生成や実行枠の予約はしない。
        return compatible(load_authorized_graph(conn, knowledge_base_ids=[kb]), policy)
    except Exception:
        return False


def _reserve(
    conn: OracleConnectionProtocol,
    policy: SelectAIPolicy,
    deadline: float,
    *,
    validate: Callable[[], bool],
) -> bool:
    if policy_for([policy.knowledge_base_id]) != policy:
        return False
    limit = get_settings().graph_select_ai_hourly_calls

    def current() -> bool:
        return (
            validate()
            and policy_for([policy.knowledge_base_id]) == policy
            and get_settings().graph_select_ai_hourly_calls == limit
        )

    return reserve_plan_call(conn, limit, deadline, validate=current)


async def generate(
    graph: AuthorizedGraph,
    request: GraphSearchRequest,
    policy: SelectAIPolicy,
    *,
    still_current: Callable[[OracleConnectionProtocol], bool],
) -> SelectAIResult | None:
    seconds = get_settings().graph_select_ai_timeout_seconds
    deadline = monotonic() + seconds

    reserved = Event()
    binding_lost = False
    expired = False

    def bound(conn: OracleConnectionProtocol) -> bool:
        # DB 管理者が同名の Profile を付け替えると、アプリ側の設定や公開版だけでは検出できない。
        remaining = deadline - monotonic()
        if remaining <= 0:
            return False
        try:
            # 辞書の照合は SQL 1 件とし、DB 呼び出しごとの上限を最長 1 秒にする。
            with db_call_timeout(min(1.0, remaining)), applied_call_timeout(conn):
                return _ready(conn, policy)
        except Exception:
            return False

    def reserve(conn: OracleConnectionProtocol) -> bool:
        def validate() -> bool:
            nonlocal binding_lost, expired
            if not still_current(conn):
                return False
            binding_lost = not bound(conn)
            expired = not start_current(request)
            return not binding_lost and not expired

        if not _reserve(conn, policy, deadline, validate=validate):
            return False
        reserved.set()
        return monotonic() < deadline

    def once() -> SelectAIResult:
        # 切断時にもモデルの呼び出しを再試行しない。
        with (
            closing(OracleClient().open_dedicated_connection()) as conn,
            db_call_timeout(seconds),
            applied_call_timeout(conn),
        ):
            query = request.model_copy(update={"strategy": "keyword"})
            outcome = select_ai_search(
                conn, graph, query, policy=policy, reserve=lambda: reserve(conn)
            )
            if expired:
                return SelectAIResult(outcome.result, "start_invalid", outcome.model_calls)
            if binding_lost:
                # 予約拒否時のキーワード検索は再実行しない。
                return SelectAIResult(outcome.result, "unavailable", outcome.model_calls)
            if outcome.fallback_reason is None and not bound(conn):
                return SelectAIResult(
                    search_graph(graph, query), "unavailable", outcome.model_calls
                )
            return outcome

    try:
        return await asyncio.wait_for(asyncio.to_thread(once), seconds)
    except Exception as exc:
        # 予約前の接続・設定確認での失敗は、生成の時間切れとして扱わない。
        if reserved.is_set() and timed_out(exc):
            raise TimeoutError from exc
        return None
