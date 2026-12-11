"""カタログの表に値の採取の結果を載せる（#6355。この repo の自前のコード）。

DB 構造の再取得（変わった表だけ）と、データ準備の「情報を取得」（選んだ表だけ）が通る。
個人情報の列は規則（`pii_rules`。設定で LLM も）で判定して採らず、利用者の上書き
（`include` / `exclude`）を判定より優先する。
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping, Sequence
from contextlib import AbstractContextManager
from datetime import UTC, datetime

from ..models import SchemaColumn, SchemaColumnProfile, SchemaTable
from .pii_detector import PiiDetector
from .pii_rules import ColumnInput, PiiDecision
from .profiling import (
    ColumnProfileResult,
    ProfilingColumn,
    QueryFunction,
    SamplingCircuitBreaker,
    profile_table,
)

logger = logging.getLogger(__name__)

# (owner, object_name, column_name) → "include" / "exclude"
SamplingRules = Mapping[tuple[str, str, str], str]
QueryContext = Callable[[], AbstractContextManager[QueryFunction]]


def sampling_policy(
    table: SchemaTable, rules: SamplingRules, detector: PiiDetector
) -> tuple[dict[str, PiiDecision], dict[str, str | None], set[str], set[str]]:
    decisions = {
        column.column_name: decision
        for column, (_input, decision) in zip(
            table.columns,
            detector.detect_many(
                ColumnInput(
                    column_name=column.column_name,
                    table_name=table.table_name,
                    description=column.comment or None,
                )
                for column in table.columns
            ),
            strict=True,
        )
        # 上流と同じく、規則か LLM が確信度 0.9 以上で個人情報としたものだけ扱う。
        if decision.source != "fallback" and decision.should_auto_tag()
    }
    overrides = {
        column.column_name: rules.get((table.owner, table.table_name, column.column_name))
        for column in table.columns
    }
    pii_columns = {name for name in decisions if overrides.get(name) != "include"}
    excluded_columns = {name for name, value in overrides.items() if value == "exclude"}
    return decisions, overrides, pii_columns, excluded_columns


def profile_catalog_tables(
    tables: Sequence[SchemaTable],
    *,
    query_context: QueryContext,
    rules: SamplingRules,
    detector: PiiDetector,
    on_table: Callable[[], None] | None = None,
) -> tuple[list[SchemaTable], list[str]]:
    """表ごとに値を採り、列の `sample_values` と `profile` を入れ替えた表を返す。"""
    breaker = SamplingCircuitBreaker()
    profiled: list[SchemaTable] = []
    warnings: list[str] = []
    for table in tables:
        decisions, overrides, pii_columns, excluded_columns = sampling_policy(
            table, rules, detector
        )
        try:
            with query_context() as query:
                result = profile_table(
                    owner=table.owner,
                    table_name=table.table_name,
                    columns=[
                        ProfilingColumn(column.column_name, column.data_type)
                        for column in table.columns
                    ],
                    query=query,
                    breaker=breaker,
                    pii_columns=pii_columns,
                    excluded_columns=excluded_columns,
                )
            columns_result = result.columns
            table_warnings = result.warnings
        except Exception as exc:  # 接続できない表は採取の失敗として残し、構造は保存する
            breaker.record_failure(exc)
            columns_result = {}
            table_warnings = [f"値の採取に失敗しました: {type(exc).__name__}"]
            logger.warning(
                "schema_profiling_table_failed",
                extra={"error_code": type(exc).__name__},
            )
        warnings.extend(f"{table.owner}.{table.table_name}: {item}" for item in table_warnings)
        profiled.append(
            table.model_copy(
                update={
                    "profiled_at": datetime.now(UTC).isoformat(),
                    "columns": [
                        _profiled_column(
                            column,
                            columns_result.get(column.column_name)
                            or ColumnProfileResult(
                                status="failed" if table_warnings else "not_profiled"
                            ),
                            pii_category=(
                                decisions[column.column_name].category or "other"
                                if column.column_name in decisions
                                else ""
                            ),
                            pii_source=(
                                decisions[column.column_name].source
                                if column.column_name in decisions
                                else ""
                            ),
                            override=overrides.get(column.column_name),
                        )
                        for column in table.columns
                    ],
                }
            )
        )
        if on_table is not None:
            on_table()
    return profiled, warnings


def _profiled_column(
    column: SchemaColumn,
    result: ColumnProfileResult,
    *,
    pii_category: str,
    pii_source: str,
    override: str | None,
) -> SchemaColumn:
    return column.model_copy(
        update={
            "sample_values": list(result.sample_values),
            "profile": SchemaColumnProfile(
                sampling=result.status,
                pii_category=pii_category,
                pii_source="llm" if pii_source == "llm" else ("rules" if pii_category else ""),
                sampling_override=override if override in {"include", "exclude"} else None,
                distinct_ratio=result.distinct_ratio,
                is_unique=result.is_unique,
                complete_values=result.complete_values,
                value_format=result.value_format,
                mixed_date_formats=list(result.mixed_date_formats),
            ),
        }
    )
