"""Graph のモデル呼び出しの直近 1 時間の利用枠を、短いロックで 1 つ確保する（#7058）。"""

import logging
from collections.abc import Callable, Mapping
from time import monotonic
from typing import Any

from app.clients.oracle import OracleConnectionProtocol, _execute, _execute_count

_log = logging.getLogger(__name__)


def _insert(
    conn: OracleConnectionProtocol, statement: str, binds: Mapping[str, object]
) -> str | None:
    """1 行を足せたときだけ、その行の ROWID を返す。"""
    cursor: Any = conn.cursor()
    try:
        cursor.execute(statement, binds)
        return str(cursor.lastrowid) if cursor.rowcount == 1 else None
    finally:
        cursor.close()


def _release(conn: OracleConnectionProtocol, table: str, row_id: str) -> None:
    """自分の枠だけを返す。返せないときは使ったままにする（上限は超えない）。"""
    try:
        conn.rollback()
        _execute_count(conn, f"DELETE FROM {table} WHERE ROWID = :row_id", {"row_id": row_id})  # nosec B608
        conn.commit()
    except Exception:
        _log.warning("graph_call_quota_release_failed", exc_info=True)


def reserve_call(
    conn: OracleConnectionProtocol,
    deadline: float,
    *,
    table: str,
    insert: str,
    binds: Mapping[str, object],
    validate: Callable[[], bool],
) -> bool:
    """枠を確保して確定してから、ロックの外で権限・版・設定を確かめ直す。

    ``validate`` は Graph 全体を読み直すため数秒かかる。ロックの中で呼ぶと、枠が余っていても
    同時の要求が待ちきれない。確かめている間も枠は使用中と数えるので、上限を超えない。
    通らなければ枠を返す。``table`` と ``insert`` はコードの定数だけを渡す。
    """
    if monotonic() >= deadline:
        return False
    try:
        # 初回の空表でも最後の 1 枠を別の接続と共有できるよう、数えることと確保を直列化する。
        _execute(conn, f"LOCK TABLE {table} IN EXCLUSIVE MODE WAIT 5", {})
        if monotonic() >= deadline:
            conn.rollback()
            return False
        _execute(
            conn,
            f"DELETE FROM {table} WHERE reserved_at <= SYSTIMESTAMP - INTERVAL '1' HOUR",  # nosec B608
            {},
        )
        row_id = _insert(conn, insert, binds)
        if row_id is None or monotonic() >= deadline:
            conn.rollback()
            return False
        # 確定が不明な場合も再試行せず、生成に進まない。
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    valid = False
    try:
        valid = validate() and monotonic() < deadline
    finally:
        # 待つ間に失効した要求は枠を使わない。通った後の時間切れやモデルの失敗は 1 回と数える。
        if not valid:
            _release(conn, table, row_id)
    return valid
