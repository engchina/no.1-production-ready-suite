"""評価の CHECK 証拠は現在のプロファイル範囲に限る（#6414）。"""

from contextlib import nullcontext
from unittest.mock import Mock

import pytest

from app.features.nl2sql.models import SchemaColumn, SchemaTable
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.schema_constraint_context import visible_check_constraint
from app.settings import get_settings


def _table() -> SchemaTable:
    return SchemaTable(
        owner="APP",
        table_name="SAMPLE",
        logical_name="",
        columns=[
            SchemaColumn(column_name=c, logical_name="", data_type="NUMBER") for c in ("N", "Mixed")
        ],
    )


def test_check_requires_complete_bound_expression() -> None:
    table = _table()
    long_condition = '"Mixed" > 0 ' + " " * 4000 + 'AND N >= "Mixed"'
    record = visible_check_constraint(table, long_condition, {"N", "Mixed"})
    assert record and record["condition"] == long_condition
    assert record["validated"] == "VALIDATED"
    table.columns[0].nullable = False
    assert visible_check_constraint(table, '("N" IS NOT NULL)', {"N"}) is None
    assert visible_check_constraint(table, '"Mixed" IS NOT NULL', {"Mixed"}) is not None
    assert visible_check_constraint(table, 'N IS NOT NULL OR "Mixed" IS NOT NULL', {"N", "Mixed"})
    for sql, columns in [
        ("N > HIDDEN", {"N", "HIDDEN"}),
        ("N > HIDDEN", {"N"}),
        ("MIXED > 0", {"Mixed"}),
        ("N > 0 AND", {"N"}),
        ("N > 0 /* 注記 */", {"N"}),
        ("N > 0; N < 1", {"N"}),
    ]:
        assert visible_check_constraint(table, sql, columns) is None


def test_dictionary_returns_only_verified_visible_checks(monkeypatch: pytest.MonkeyPatch) -> None:
    from unittest.mock import MagicMock

    adapter = OracleNl2SqlAdapter(get_settings())
    cursor = MagicMock()
    cursor.__iter__.return_value = iter(
        [
            ("APP", "SAMPLE", "ONE", "N > 0", "N"),
            ("APP", "SAMPLE", "TWO", "N > HIDDEN", "N"),
            ("APP", "SAMPLE", "TWO", "N > HIDDEN", "HIDDEN"),
        ]
    )
    connection = Mock()
    connection.cursor.return_value = nullcontext(cursor)
    monkeypatch.setattr(adapter, "pooled_connection", lambda: nullcontext(connection))
    records = adapter.evaluation_check_constraints([_table()])
    assert [item["condition"] for item in records] == ["N > 0"]
    query, binds = cursor.execute.call_args.args
    assert "c.status='ENABLED'" in query and "c.validated='VALIDATED'" in query
    assert "c.search_condition," in query and "search_condition_vc" not in query.lower()
    assert set(binds.values()) == {"APP", "SAMPLE"}
    cursor.execute.side_effect = RuntimeError("辞書を参照できません。")
    assert adapter.evaluation_check_constraints([_table()]) == []
