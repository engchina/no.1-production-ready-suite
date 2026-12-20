"""既知の集計値を実際の照会結果・列名・打ち切りと照合する。"""

import os

import pytest

from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.security.request_actor import actor_scope

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="隔離 Oracle 用"
)

SOURCE = """
WITH groups_table(k) AS (
    SELECT 1 FROM dual UNION ALL SELECT 2 FROM dual UNION ALL SELECT 3 FROM dual
), amounts(k, v) AS (
    SELECT 1, 0.10 FROM dual UNION ALL SELECT 1, 0.20 FROM dual
    UNION ALL SELECT 2, CAST(NULL AS NUMBER) FROM dual
)
SELECT g.k AS id, COUNT(a.k) AS n, COUNT(a.v) AS n, SUM(a.v) AS amount,
       COALESCE(SUM(a.v),0) AS n_2
FROM groups_table g LEFT JOIN amounts a ON a.k = g.k
WHERE g.k >= TO_NUMBER(:start_key)
GROUP BY g.k ORDER BY g.k
"""


@pytest.mark.parametrize("start,limit", [(1, 2), (1, 3), (2, 10), (4, 1)])
def test_aggregate_with_empty_group_and_duplicate_labels(
    live_catalog_adapter: OracleNl2SqlAdapter, start: int, limit: int
) -> None:
    expected = [
        {"ID": 1, "N": 2, "N_3": 2, "AMOUNT": 0.3, "N_2": 0.3},
        {"ID": 2, "N": 1, "N_3": 0, "AMOUNT": None, "N_2": 0},
        {"ID": 3, "N": 0, "N_3": 0, "AMOUNT": None, "N_2": 0},
    ][start - 1 :]
    with actor_scope("reader"):
        result = live_catalog_adapter.execute_select(
            SOURCE, limit, scalar_binds={"start_key": str(start)}
        )
    assert result.columns == ["ID", "N", "N_3", "AMOUNT", "N_2"]
    assert result.rows == expected[:limit]
    assert result.truncated == (len(expected) > limit)


def test_same_instant_across_midnight(live_catalog_adapter: OracleNl2SqlAdapter) -> None:
    sql = """
    SELECT TO_CHAR(SYS_EXTRACT_UTC(TO_TIMESTAMP_TZ(:instant,
           'YYYY-MM-DD HH24:MI:SS TZH:TZM')), 'YYYY-MM-DD HH24:MI:SS') AS utc_value
    FROM dual
    """
    with actor_scope("reader"):
        for instant in ("2024-03-01 00:30:00 +09:00", "2024-02-29 15:30:00 +00:00"):
            result = live_catalog_adapter.execute_select(sql, 1, scalar_binds={"instant": instant})
            assert result.rows == [{"UTC_VALUE": "2024-02-29 15:30:00"}]
