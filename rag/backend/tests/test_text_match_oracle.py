"""表記をそろえて比べる SQL が、実 Oracle で Python の `match_key` と同じ結果になる（#7419）。"""

import json
from pathlib import Path

import pytest
from pr_backend_core.text_match import match_contains_sql, match_key, match_key_sql

from app.clients.oracle import OracleClient, OracleConnectionProtocol, _fetch_all

SAMPLES = json.loads(
    (
        Path(__file__).parents[3] / "platform/packages/backend_core/tests/text_match_samples.json"
    ).read_text("utf-8")
)
TEXTS = sorted({text for pair in SAMPLES["same"] + SAMPLES["different"] for text in pair})


@pytest.mark.usefixtures("oracle_db")
async def test_sql_matches_python_and_never_returns_unrelated_rows() -> None:
    # 2 つの列を `OR` でつなぐ形も確かめる。`XMLEXISTS` は、この形で含まない行まで返した。
    pairs = [*((text, None) for text in TEXTS), (None, "説明"), (None, None), ("DEFAULT", "既定")]
    rows = " UNION ALL ".join(
        f"SELECT {i} AS id,CAST(:a{i} AS VARCHAR2(200)) AS a,CAST(:b{i} AS VARCHAR2(200)) AS b "
        "FROM dual"
        for i in range(len(pairs))
    )
    binds = {f"{side}{i}": pair[n] for i, pair in enumerate(pairs) for n, side in enumerate("ab")}
    either = f"({match_contains_sql('a', 'q')} OR {match_contains_sql('b', 'q')})"

    def check(connection: OracleConnectionProtocol) -> None:
        keys = _fetch_all(connection, f"SELECT id,{match_key_sql('a')} AS key FROM ({rows})", binds)
        assert {row["id"]: row["key"] or "" for row in keys} == {
            i: match_key(a) for i, (a, _) in enumerate(pairs)
        }
        for query in ("無関係の語", "説明", *TEXTS):
            key = match_key(query)
            if not key:
                continue
            found = _fetch_all(
                connection, f"SELECT id FROM ({rows}) WHERE {either}", {**binds, "q": key}
            )
            assert {row["id"] for row in found} == {
                i for i, pair in enumerate(pairs) if any(key in match_key(text) for text in pair)
            }, query

    await OracleClient()._run_transaction(check)
