"""Select AI 専用接続で、生成前にアプリケーション全体の直近 1 時間の利用枠を確保する。"""

from collections.abc import Callable

from app.clients.graph_call_quota import reserve_call
from app.clients.oracle import OracleConnectionProtocol

GRAPH_PLAN_QUOTA_SCHEMA = """
CREATE TABLE rag_global_graph_plan_calls (
    reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);
""".strip()


def reserve_plan_call(
    conn: OracleConnectionProtocol, limit: int, deadline: float, *, validate: Callable[[], bool]
) -> bool:
    """呼び出しを再試行せず、確定が不明な場合も生成に進まない。"""
    return limit > 0 and reserve_call(
        conn,
        deadline,
        table="rag_global_graph_plan_calls",
        insert="""INSERT INTO rag_global_graph_plan_calls (reserved_at)
            SELECT SYSTIMESTAMP FROM dual
            WHERE (SELECT COUNT(*) FROM rag_global_graph_plan_calls) < :max_calls""",
        binds={"max_calls": limit},
        validate=validate,
    )
