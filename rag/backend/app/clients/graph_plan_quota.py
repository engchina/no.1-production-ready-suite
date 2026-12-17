"""Select AI 専用接続で、生成前にアプリケーション全体の直近 1 時間の利用枠を確保する。"""

from collections.abc import Callable
from time import monotonic

from app.clients.oracle import OracleConnectionProtocol, _execute, _execute_count

GRAPH_PLAN_QUOTA_SCHEMA = """
CREATE TABLE rag_global_graph_plan_calls (
    reserved_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);
""".strip()


def reserve_plan_call(
    conn: OracleConnectionProtocol, limit: int, deadline: float, *, validate: Callable[[], bool]
) -> bool:
    """呼び出しを再試行せず、確定が不明な場合も生成に進まない。"""
    if limit <= 0 or monotonic() >= deadline:
        return False
    try:
        # 初回の空表でも最後の 1 枠を別の接続と共有できるよう、確認と確保を直列化する。
        _execute(conn, "LOCK TABLE rag_global_graph_plan_calls IN EXCLUSIVE MODE WAIT 1", {})
        if monotonic() >= deadline:
            conn.rollback()
            return False
        _execute(
            conn,
            """DELETE FROM rag_global_graph_plan_calls
            WHERE reserved_at <= SYSTIMESTAMP - INTERVAL '1' HOUR""",
            {},
        )
        # 待機中に失効した要求は枠を使わない。ロック内ではモデルを呼ばない。
        if not validate() or monotonic() >= deadline:
            conn.rollback()
            return False
        count = _execute_count(
            conn,
            """INSERT INTO rag_global_graph_plan_calls (reserved_at)
            SELECT SYSTIMESTAMP FROM dual
            WHERE (SELECT COUNT(*) FROM rag_global_graph_plan_calls) < :max_calls""",
            {"max_calls": limit},
        )
        if count != 1 or monotonic() >= deadline:
            conn.rollback()
            return False
        # 時間切れやモデルの失敗も 1 回とする。生成中にロックを持ち続けない。
        conn.commit()
        return monotonic() < deadline
    except Exception:
        conn.rollback()
        raise
