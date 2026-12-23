"""Graph のモデル呼び出しの枠は、短いロックで確保し、確かめ直しで外れたら返す（#7058）。"""

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from math import inf
from threading import Barrier
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.clients import graph_call_quota as quota
from app.clients.oracle import OracleClient, _execute, _fetch_one


def _reserve(conn: Mock, deadline: float = inf) -> bool:
    return quota.reserve_call(
        conn, deadline, table="calls", insert="INSERT", binds={"m": 1}, validate=conn.check
    )


@pytest.fixture
def conn(monkeypatch: pytest.MonkeyPatch) -> Mock:
    conn = Mock()
    conn.insert.return_value = "row"
    monkeypatch.setattr(quota, "_execute", lambda _c, sql, _b: conn.sql(sql.split()[0]))
    monkeypatch.setattr(quota, "_insert", lambda _c, _sql, binds: conn.insert(binds))
    monkeypatch.setattr(quota, "_execute_count", lambda _c, _sql, binds: conn.release(binds))
    return conn


def _calls(conn: Mock) -> list[str]:
    return [call[0] for call in conn.mock_calls]


_HELD = ["sql", "sql", "insert", "commit"]


def test_validation_runs_after_the_lock_is_released(conn: Mock) -> None:
    conn.check.return_value = True
    assert _reserve(conn)
    assert _calls(conn) == [*_HELD, "check"]
    assert [call.args[0] for call in conn.sql.call_args_list] == ["LOCK", "DELETE"]


def test_full_quota_never_validates(conn: Mock) -> None:
    conn.insert.return_value = None
    assert not _reserve(conn)
    assert _calls(conn) == ["sql", "sql", "insert", "rollback"]


def test_invalid_request_returns_only_its_own_slot(conn: Mock) -> None:
    conn.check.return_value = False
    assert not _reserve(conn)
    assert _calls(conn) == [*_HELD, "check", "rollback", "release", "commit"]
    conn.release.assert_called_once_with({"row_id": "row"})


def test_validation_error_returns_the_slot_and_propagates(conn: Mock) -> None:
    conn.check.side_effect = LookupError
    with pytest.raises(LookupError):
        _reserve(conn)
    assert _calls(conn)[-3:] == ["rollback", "release", "commit"]


def test_failed_release_keeps_the_slot_and_never_generates(conn: Mock) -> None:
    conn.check.return_value = False
    conn.release.side_effect = ConnectionError
    assert not _reserve(conn)


def test_uncertain_commit_never_retries_or_validates(conn: Mock) -> None:
    conn.commit.side_effect = ConnectionError
    with pytest.raises(ConnectionError):
        _reserve(conn)
    assert _calls(conn) == [*_HELD, "rollback"]


@pytest.mark.parametrize(
    ("elapsed", "calls"),
    [
        (0, []),
        (1, ["sql", "rollback"]),
        (2, ["sql", "sql", "insert", "rollback"]),
        (3, [*_HELD, "check", "rollback", "release", "commit"]),
    ],
)
def test_deadline(
    conn: Mock, monkeypatch: pytest.MonkeyPatch, elapsed: int, calls: list[str]
) -> None:
    conn.check.return_value = True
    monkeypatch.setattr(quota, "monotonic", Mock(side_effect=[0] * elapsed + [10]))
    assert not _reserve(conn, 10)
    assert _calls(conn) == calls


@pytest.mark.usefixtures("oracle_db")
def test_slow_validation_does_not_block_other_requests_oracle() -> None:
    """全員の確認が重なるまで誰も終えない。確認の間ロックを持つと、枠が余っていても失敗する。"""
    table = "rag_t" + uuid4().hex[:16]
    insert = (
        f"INSERT INTO {table} (reserved_at) SELECT SYSTIMESTAMP FROM dual "
        f"WHERE (SELECT COUNT(*) FROM {table}) < :max_calls"
    )

    def take(validate: Callable[[], bool]) -> bool:
        with closing(OracleClient().open_dedicated_connection()) as own:
            return quota.reserve_call(
                own, inf, table=table, insert=insert, binds={"max_calls": 3}, validate=validate
            )

    with closing(OracleClient().open_dedicated_connection()) as conn:
        _execute(conn, f"CREATE TABLE {table} (reserved_at TIMESTAMP WITH TIME ZONE NOT NULL)", {})
        try:
            together = Barrier(3, timeout=30)

            def meet(result: bool) -> Callable[[], bool]:
                return lambda: together.wait() >= 0 and result

            with ThreadPoolExecutor(3) as pool:
                results = list(pool.map(take, [meet(True), meet(True), meet(False)]))
            assert results == [True, True, False]
            # 返した 1 枠だけが使え、上限は超えない。
            assert take(lambda: True)
            never = Mock()
            assert not take(never)
            never.assert_not_called()
            assert _fetch_one(conn, f"SELECT COUNT(*) AS n FROM {table}", {}) == {"n": 3}
        finally:
            conn.rollback()
            _execute(conn, f"DROP TABLE {table} PURGE", {})
