"""原文の推薦専用の接続で、直近 1 時間の利用枠を管理する。"""

import re
from collections.abc import Callable

from app.clients.graph_call_quota import reserve_call
from app.clients.oracle import OracleConnectionProtocol

GRAPH_RECOMMEND_QUOTA_SCHEMA = """
CREATE TABLE rag_global_graph_rec_calls (
    token_hash VARCHAR2(64) PRIMARY KEY,
    reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);
""".strip()


def reserve_recommend_call(
    conn: OracleConnectionProtocol,
    limit: int,
    deadline: float,
    *,
    token_hash: str,
    validate: Callable[[], bool],
) -> bool:
    """1 回の要求で枠を 1 つだけ使う。対象と設定は確保した後に再検証する。"""
    if limit <= 0 or not re.fullmatch(r"[0-9a-f]{64}", token_hash):
        return False
    return reserve_call(
        conn,
        deadline,
        table="rag_global_graph_rec_calls",
        insert="""INSERT INTO rag_global_graph_rec_calls (token_hash, reserved_at)
            SELECT :token_hash, SYSTIMESTAMP FROM dual
            WHERE NOT EXISTS (SELECT 1 FROM rag_global_graph_rec_calls WHERE token_hash=:token_hash)
              AND (SELECT COUNT(*) FROM rag_global_graph_rec_calls) < :max_calls""",
        binds={"token_hash": token_hash, "max_calls": limit},
        validate=validate,
    )
