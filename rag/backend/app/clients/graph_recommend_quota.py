"""原文の推薦専用の接続で、直近 1 時間の利用枠と確認の一回性を管理する。"""

import re
from collections.abc import Callable
from time import monotonic

from app.clients.oracle import OracleConnectionProtocol, _execute, _execute_count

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
    """同じ確認の再利用を防ぐ。確認の有効期間は保持期間より短くし、ロック内で再検証する。"""
    if limit <= 0 or not re.fullmatch(r"[0-9a-f]{64}", token_hash) or monotonic() >= deadline:
        return False
    try:
        # 空表でも最後の 1 枠と確認の消費を直列化する。モデルはロック解放後に呼ぶ。
        _execute(conn, "LOCK TABLE rag_global_graph_rec_calls IN EXCLUSIVE MODE WAIT 1", {})
        if monotonic() >= deadline or not validate() or monotonic() >= deadline:
            conn.rollback()
            return False
        _execute(
            conn,
            """DELETE FROM rag_global_graph_rec_calls
            WHERE reserved_at <= SYSTIMESTAMP - INTERVAL '1' HOUR""",
            {},
        )
        count = _execute_count(
            conn,
            """INSERT INTO rag_global_graph_rec_calls (token_hash, reserved_at)
            SELECT :token_hash, SYSTIMESTAMP FROM dual
            WHERE NOT EXISTS (SELECT 1 FROM rag_global_graph_rec_calls WHERE token_hash=:token_hash)
              AND (SELECT COUNT(*) FROM rag_global_graph_rec_calls) < :max_calls""",
            {"token_hash": token_hash, "max_calls": limit},
        )
        if count != 1 or monotonic() >= deadline:
            conn.rollback()
            return False
        # 確定後の時間切れや生成失敗でも同じ確認では再試行しない。
        conn.commit()
        return monotonic() < deadline
    except Exception:
        conn.rollback()
        raise
