# SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES.
# All rights reserved.
# SPDX-License-Identifier: Apache-2.0
#
# NVIDIA/auto-ontology（コミット 7070611）の auto_ontology/semantic/visit_enter.py の値の採取
# （calculate_columns_profiling と、その下の _json_ready_sample・_sample_key・
# _keep_persisted_sample・_distinct_values_if_low_cardinality・_count_empty_columns・
# _date_shapes_seen・_catalog_names_by_label・_SamplingCircuitBreaker）と、
# auto_ontology/utils/sample_values.py の render_sample_value、auto_ontology/connectors/oracle.py の
# unsampled_column_types を写し、変更した（Production Ready NL2SQL #6355）。変更点:
# - SQL を Oracle の形にした（識別子は二重引用符で囲み、行の上限は `FETCH FIRST n ROWS ONLY`）。
#   sqlglot・pandas・connector の層をやめ、呼び出し側が渡す問い合わせの関数（oracledb の cursor）で
#   読む。
# - 採取の結果は DB に直接書かず、戻り値で返す（保存は呼び出し側の catalog の保存がまとめて行う）。
# - 個人情報の列と利用者が除外した列は、呼び出し側が名前で渡す（catalog の tag を読まない）。
# - 値は表示の文字列（render_sample_value）にして返す。
# - JSON の列の入れ子の鍵の採取（Postgres の JSONB 向け）は写さず、JSON・XMLTYPE・VECTOR などの
#   型を採取しない型に足した。
# - 日付の形式の推定は文字列の型の列だけにした（Oracle の DATE・TIMESTAMP は型で比べるため）。
# - 行の採取が表の全部の行を読んだとき（採取した行が上限より少ないとき）は、異なる値が少ない列の
#   全部の値がそろったとして `complete_values` を立てる（型を問わない）。異なる値が少ない
#   文字列の列の DISTINCT の確認で全部の値がそろったときも同じ。
# - 採取の打ち切り（circuit breaker）は 1 回の取得ごとに作る（process をまたいで持たない）。
# 出典と license は同じディレクトリの NOTICE と LICENSE。

"""表の列の値の採取（行の採取・頻度の上位の値・異なる値の割合・全部の値・全部 NULL・形式）。"""

from __future__ import annotations

import json
import logging
import re
from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import date, datetime
from datetime import time as dt_time
from decimal import Decimal
from typing import Any, Literal

from .date_format import infer_date_format

logger = logging.getLogger(__name__)

# Row cap for the per-column profiling sample.
PROFILING_SAMPLE_LIMIT = 1000
# Consecutive sample failures after which sampling is abandoned for the run.
MAX_CONSECUTIVE_SAMPLE_FAILURES = 3
# Most-common values kept per column.
PROFILING_TOP_N = 5
# Columns checked by one statement that counts their values (``count_empty_columns``).
EMPTY_COLUMN_COUNT_BATCH = 500
# Share of sampled non-null values that must be distinct for a column to count
# as unique. Below 1 so a stray duplicate or a dirty row does not hide a key;
# under 20 values it still means every value distinct.
UNIQUE_RATIO = 0.95
# String sample values longer than this are not persisted.
MAX_SAMPLE_VALUE_LEN = 30
# Declared data-type substrings whose sample values are not persisted.
EXCLUDED_SAMPLE_TYPES = ("date", "time", "timestamp", "datetime", "uuid")
# A column with at most this many distinct values is treated as categorical:
# its full distinct value set is captured instead of only the most-common values.
LOW_CARDINALITY_MAX = 25
# Declared data-type substrings treated as free/categorical text.
TEXT_SAMPLE_TYPES = ("char", "text", "string", "clob", "enum")
# Oracle の型のうち、行の採取に入れない型（LOB と LONG は全体を読み込むため。JSON・XMLTYPE・
# VECTOR・空間の型は表示の値にならないため）。
UNSAMPLED_COLUMN_TYPES = frozenset(
    {
        "CLOB",
        "NCLOB",
        "BLOB",
        "BFILE",
        "LONG",
        "LONG RAW",
        "JSON",
        "XMLTYPE",
        "VECTOR",
        "SDO_GEOMETRY",
        "ROWID",
        "UROWID",
    }
)
# 文字列の値に見られる日付の形（形の比較だけ。日と月の順は決めない）。
DATE_SHAPE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("YYYY-MM-DD", re.compile(r"^\d{4}-\d{2}-\d{2}")),
    ("YYYY/MM/DD", re.compile(r"^\d{4}/\d{1,2}/\d{1,2}$")),
    ("DD/MM/YYYY or MM/DD/YYYY (ambiguous)", re.compile(r"^\d{1,2}/\d{1,2}/\d{4}$")),
    ("DD/MM/YY or MM/DD/YY (ambiguous)", re.compile(r"^\d{2}/\d{2}/\d{2}$")),
    ("Mon DD, YYYY", re.compile(r"^[A-Za-z]{3,9} \d{1,2},? \d{4}$")),
)
# 時間切れ・接続の失敗の Oracle / python-oracledb のコード（打ち切りに数える失敗）。
_INFRASTRUCTURE_ERROR_CODES = (
    "DPY-4024",
    "DPY-4011",
    "DPY-6005",
    "DPI-1080",
    "ORA-03156",
    "ORA-03136",
    "ORA-03113",
    "ORA-03114",
    "ORA-12170",
)

ColumnSamplingStatus = Literal[
    "sampled", "pii", "excluded", "unsampled_type", "empty", "failed", "not_profiled"
]

# SQL を受け (結果の列の名前, 行) を返す問い合わせの関数（呼び出し側が cursor で作る）。
QueryFunction = Callable[[str], tuple[list[str], list[tuple[Any, ...]]]]


@dataclass(slots=True)
class ProfilingColumn:
    """採取する列（catalog の名前と宣言の型）。"""

    name: str
    data_type: str


@dataclass(slots=True)
class ColumnProfileResult:
    """1 列の採取の結果。"""

    status: ColumnSamplingStatus = "not_profiled"
    sample_values: list[str] = field(default_factory=list)
    distinct_ratio: float | None = None
    is_unique: bool | None = None
    complete_values: bool = False
    value_format: str = ""
    mixed_date_formats: list[str] = field(default_factory=list)


@dataclass(slots=True)
class TableProfileResult:
    """1 つの表の採取の結果（列の名前 → 結果）。"""

    columns: dict[str, ColumnProfileResult] = field(default_factory=dict)
    sampled_rows: int = 0
    warnings: list[str] = field(default_factory=list)


class SamplingCircuitBreaker:
    """Stop sampling a database that has stopped answering sample queries.

    A stalled engine fails every sample the same way and costs the full timeout
    each time. After ``MAX_CONSECUTIVE_SAMPLE_FAILURES`` in a row the rest of the
    run skips sampling. Only timeouts and connectivity failures count; a table
    that raises because of a permission or a type the driver cannot decode says
    nothing about the database. The empty-column count keeps a streak of its own,
    and tripping it stops the counting only.
    """

    def __init__(self) -> None:
        self._failures = 0
        self._tripped = False
        self._count_failures = 0
        self._count_tripped = False

    @property
    def is_open(self) -> bool:
        return self._tripped

    @property
    def count_is_open(self) -> bool:
        return self._count_tripped

    def record_success(self) -> None:
        self._failures = 0

    def record_count_success(self) -> None:
        self._count_failures = 0

    def record_failure(self, error: BaseException, *, counting: bool = False) -> bool:
        """Count *error* against the database. Returns whether it counted."""
        if not is_infrastructure_error(error):
            return False
        if counting:
            self._count_failures += 1
            if self._count_failures >= MAX_CONSECUTIVE_SAMPLE_FAILURES:
                self._count_tripped = True
            return True
        self._failures += 1
        if self._failures >= MAX_CONSECUTIVE_SAMPLE_FAILURES and not self._tripped:
            self._tripped = True
            logger.warning(
                "schema_profiling_sampling_disabled",
                extra={"failures": MAX_CONSECUTIVE_SAMPLE_FAILURES},
            )
        return True


def is_infrastructure_error(error: BaseException) -> bool:
    """時間切れ・接続の失敗か（権限・型の失敗は数えない）。"""
    if isinstance(error, TimeoutError):
        return True
    text = str(error)
    return any(code in text for code in _INFRASTRUCTURE_ERROR_CODES)


def quote_identifier(name: str) -> str:
    """Oracle の引用付きの識別子（catalog の名前をそのまま使う）。"""
    return '"' + name.replace('"', '""') + '"'


def qualify(owner: str, table_name: str) -> str:
    return (
        f"{quote_identifier(owner)}.{quote_identifier(table_name)}"
        if owner
        else (quote_identifier(table_name))
    )


def with_row_limit(sql: str, limit: int) -> str:
    """Oracle の行の上限（`FETCH FIRST n ROWS ONLY`。12.1 以降）。"""
    return f"{sql} FETCH FIRST {int(limit)} ROWS ONLY"


def base_type(data_type: str | None) -> str:
    """型の名前の基本の部分（`TIMESTAMP(6)` → `TIMESTAMP`、`VARCHAR2(20 CHAR)` → `VARCHAR2`）。"""
    return str(data_type or "").split("(", 1)[0].strip().upper()


def is_unsampled_type(data_type: str | None) -> bool:
    return base_type(data_type) in UNSAMPLED_COLUMN_TYPES


def is_excluded_sample_type(data_type: str | None) -> bool:
    """Whether a column's declared type disqualifies it from sample storage."""
    if not data_type:
        return False
    lowered = data_type.lower()
    return any(token in lowered for token in EXCLUDED_SAMPLE_TYPES)


def is_text_sample_type(data_type: str | None) -> bool:
    """Whether a column's declared type is free/categorical text."""
    if not data_type:
        return False
    lowered = data_type.lower()
    return any(token in lowered for token in TEXT_SAMPLE_TYPES)


def date_shapes_seen(values: Sequence[Any]) -> list[str]:
    """Distinct recognized date/timestamp shapes among *values*, in first-seen order.

    Non-string values are skipped. A value that matches none of the patterns is
    ignored rather than counted as "no date shape" for the whole column: this
    only exists to catch a column mixing more than one *recognized* shape.
    """
    shapes: list[str] = []
    for value in values:
        if not isinstance(value, str):
            continue
        for label, pattern in DATE_SHAPE_PATTERNS:
            if pattern.match(value):
                if label not in shapes:
                    shapes.append(label)
                break
    return shapes


def json_ready_sample(value: Any) -> Any:
    """Convert a live database value to a JSON-serializable Python native."""
    unwrap = getattr(value, "item", None)
    if callable(unwrap) and not isinstance(value, str | bytes | bytearray):
        # numpy 以外の item() が失敗したら、元の値のまま扱う。
        with suppress(Exception):
            value = unwrap()
    if value is None or isinstance(value, bool | int | float | str):
        return value
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, datetime | date | dt_time):
        return value.isoformat()
    if isinstance(value, bytes | bytearray):
        return value.decode("utf-8", errors="replace")
    if isinstance(value, dict):
        return {str(k): json_ready_sample(v) for k, v in value.items()}
    if isinstance(value, list | tuple | set | frozenset):
        return [json_ready_sample(v) for v in value]
    return str(value)


def sample_key(value: Any) -> str:
    """Stable grouping key for a sample value, including unhashable ones."""
    try:
        return json.dumps(value, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return str(value)


def keep_persisted_sample(value: Any) -> bool:
    """Whether a profiled value is short enough to persist as a sample."""
    if isinstance(value, bool | int | float):
        return True
    if isinstance(value, str):
        return len(value) <= MAX_SAMPLE_VALUE_LEN
    return len(sample_key(value)) <= MAX_SAMPLE_VALUE_LEN


def render_sample_value(value: Any) -> str:
    """Render one sample value as display text."""
    if isinstance(value, str):
        return value
    if value is not None and not isinstance(value, dict | list | tuple):
        return str(value)
    try:
        return json.dumps(value, sort_keys=True, default=str, ensure_ascii=False)
    except (TypeError, ValueError):
        return str(value)


def catalog_names_by_label(labels: Sequence[Any], catalog_names: Sequence[str]) -> dict[Any, str]:
    """Map the sample's column labels to the table's catalog column names.

    A label equal to a catalog name is that column; otherwise a label whose
    case-folded form equals the case-folded name of exactly one catalog column
    is that column. A label left without a column, or sharing one with another
    label, is absent from the result and is not profiled.
    """
    names = set(catalog_names)
    names_by_folded: dict[str, list[str]] = defaultdict(list)
    for name in names:
        names_by_folded[name.casefold()].append(name)
    label_texts = {str(label) for label in labels}

    targets: list[str | None] = []
    for label in labels:
        text = str(label)
        if text in names:
            targets.append(text)
            continue
        alike = names_by_folded.get(text.casefold(), [])
        folds_to_one = len(alike) == 1 and alike[0] not in label_texts
        targets.append(alike[0] if folds_to_one else None)

    claims = Counter(target for target in targets if target is not None)
    return {
        label: target
        for label, target in zip(labels, targets, strict=True)
        if target is not None and claims[target] == 1
    }


def _read_count(value: Any) -> int | None:
    value = json_ready_sample(value)
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    if value >= 0 and float(value).is_integer():
        return int(value)
    return None


def count_empty_columns(
    query: QueryFunction,
    qualified: str,
    candidates: list[str],
    breaker: SamplingCircuitBreaker,
) -> list[str]:
    """The *candidates* that hold no value in any row of the table.

    One ``COUNT(*)`` and one ``COUNT(<column>)`` per candidate, in a statement
    per ``EMPTY_COLUMN_COUNT_BATCH`` columns, read by position. A column is
    empty when its count is zero in a statement that counted at least one row.
    A failure ends the counting for the table and leaves the rest unproven.
    """
    empty: list[str] = []
    for start in range(0, len(candidates), EMPTY_COLUMN_COUNT_BATCH):
        if breaker.is_open or breaker.count_is_open:
            break
        batch = candidates[start : start + EMPTY_COLUMN_COUNT_BATCH]
        counts = ", ".join(
            f"COUNT({quote_identifier(name)}) AS AO_C{position}"
            for position, name in enumerate(batch)
        )
        try:
            # 識別子は catalog の名前を引用したもの（利用者の入力を含まない）。
            _labels, rows = query(
                f"SELECT COUNT(*) AS AO_N_ROWS, {counts} FROM {qualified}"  # nosec B608
            )
            row = rows[0]
            n_rows = _read_count(row[0])
            non_null = [_read_count(row[index + 1]) for index in range(len(batch))]
        except Exception as exc:
            breaker.record_failure(exc, counting=True)
            break
        if n_rows:
            empty += [name for name, count in zip(batch, non_null, strict=True) if count == 0]
    else:
        breaker.record_count_success()
    return empty


def distinct_values_if_low_cardinality(
    query: QueryFunction,
    qualified: str,
    column_name: str,
    cap: int,
    breaker: SamplingCircuitBreaker,
) -> list[Any] | None:
    """Return the full distinct value set for a low-cardinality column.

    Runs ``SELECT DISTINCT <col> ... FETCH FIRST cap + 1 ROWS ONLY``. Returns
    ``None`` for high-cardinality columns (more than *cap* distinct values) or on
    any error, so the caller falls back to the most-common values.
    """
    quoted = quote_identifier(column_name)
    sql = with_row_limit(
        f"SELECT DISTINCT {quoted} FROM {qualified} WHERE {quoted} IS NOT NULL",  # nosec B608
        cap + 1,
    )
    try:
        _labels, rows = query(sql)
    except Exception as exc:
        breaker.record_failure(exc)
        return None
    values = [json_ready_sample(row[0]) for row in rows]
    if len(values) > cap:
        return None
    return values


def profile_table(
    *,
    owner: str,
    table_name: str,
    columns: Sequence[ProfilingColumn],
    query: QueryFunction,
    breaker: SamplingCircuitBreaker,
    pii_columns: set[str] | frozenset[str] = frozenset(),
    excluded_columns: set[str] | frozenset[str] = frozenset(),
) -> TableProfileResult:
    """Profile a table's columns from a live sample of up to 1000 rows.

    Columns judged as personal information (``pii_columns``) and columns the user
    excluded (``excluded_columns``) are left out of the ``SELECT`` itself, so
    their values never leave the database. Columns whose type is not sampled
    (LOB・LONG など) are left out too.

    Runs ``SELECT <columns> ... FETCH FIRST 1000 ROWS ONLY`` and, for every
    column, computes an ``is_unique`` flag (at least 95% of non-null values
    distinct, the measured share kept as ``distinct_ratio``) and the 5
    most-common values. For non-unique text columns whose sample yields fewer
    than 5 distinct values, runs a ``SELECT DISTINCT`` probe to capture rare
    values the row prefix may have missed. A column that is NULL in every sampled
    row is counted over the whole table; one that holds no value there is marked
    ``empty``.
    """
    result = TableProfileResult()
    qualified = qualify(owner, table_name)
    type_by_column = {column.name: column.data_type for column in columns}
    for column in columns:
        if column.name in pii_columns:
            result.columns[column.name] = ColumnProfileResult(status="pii")
        elif column.name in excluded_columns:
            result.columns[column.name] = ColumnProfileResult(status="excluded")
        elif is_unsampled_type(column.data_type):
            result.columns[column.name] = ColumnProfileResult(status="unsampled_type")
    selectable = [column.name for column in columns if column.name not in result.columns]
    if not selectable:
        return result
    if breaker.is_open:
        result.warnings.append("値の採取を打ち切ったため、この表の値を採りませんでした。")
        return result

    select_list = ", ".join(quote_identifier(name) for name in selectable)
    sql = with_row_limit(f"SELECT {select_list} FROM {qualified}", PROFILING_SAMPLE_LIMIT)  # nosec B608
    try:
        labels, rows = query(sql)
    except Exception as exc:
        breaker.record_failure(exc)
        for name in selectable:
            result.columns[name] = ColumnProfileResult(status="failed")
        result.warnings.append(f"値の採取に失敗しました: {type(exc).__name__}")
        return result
    breaker.record_success()
    result.sampled_rows = len(rows)
    whole_table = len(rows) < PROFILING_SAMPLE_LIMIT

    # A label may map only to a column that was allowed into the sample.
    catalog_name_by_label = catalog_names_by_label(labels, selectable)
    values_by_label: dict[str, list[Any]] = {str(label): [] for label in labels}
    for row in rows:
        for label, value in zip(labels, row, strict=False):
            if value is not None:
                values_by_label[str(label)].append(json_ready_sample(value))

    all_null = [
        catalog_name_by_label[label]
        for label in labels
        if label in catalog_name_by_label and not values_by_label[str(label)]
    ]
    empty_set: set[str] = set()
    if all_null and rows:
        empty_set = set(count_empty_columns(query, qualified, all_null, breaker))

    for label in labels:
        col_name = catalog_name_by_label.get(label)
        if col_name is None:
            continue
        values = values_by_label[str(label)]
        if col_name in empty_set:
            result.columns[col_name] = ColumnProfileResult(status="empty")
            continue
        keys = [sample_key(value) for value in values]
        distinct_ratio = len(set(keys)) / len(keys) if keys else None
        is_unique = distinct_ratio is not None and distinct_ratio >= UNIQUE_RATIO
        first_by_key: dict[str, Any] = {}
        for key, value in zip(keys, values, strict=True):
            first_by_key.setdefault(key, value)
        ranked = [first_by_key[key] for key, _ in Counter(keys).most_common()]
        top_n = ranked[:PROFILING_TOP_N]
        declared_type = type_by_column.get(col_name)

        col_values = top_n
        complete_values = False
        if whole_table and keys and not is_unique and len(ranked) <= LOW_CARDINALITY_MAX:
            col_values = ranked
            complete_values = True
        elif (
            not is_unique
            and keys
            and len(top_n) < PROFILING_TOP_N
            and is_text_sample_type(declared_type)
        ):
            distinct_vals = distinct_values_if_low_cardinality(
                query, qualified, col_name, LOW_CARDINALITY_MAX, breaker
            )
            if distinct_vals is not None:
                merged = list(top_n)
                seen_keys = {sample_key(value) for value in merged}
                for value in distinct_vals:
                    key = sample_key(value)
                    if key not in seen_keys:
                        seen_keys.add(key)
                        merged.append(value)
                col_values = merged
                complete_values = True

        value_format = ""
        mixed: list[str] = []
        if is_text_sample_type(declared_type):
            value_format = infer_date_format(values) or ""
            shapes = date_shapes_seen(values)
            if len(shapes) > 1:
                mixed = shapes

        sample_values: list[str] = []
        if not is_excluded_sample_type(declared_type):
            sample_values = [
                render_sample_value(value) for value in col_values if keep_persisted_sample(value)
            ]
            if complete_values and len(sample_values) != len(col_values):
                # 長い値を落とした一覧は全部の値ではない。
                complete_values = False
        result.columns[col_name] = ColumnProfileResult(
            status="sampled",
            sample_values=sample_values,
            distinct_ratio=distinct_ratio,
            is_unique=is_unique if keys else None,
            complete_values=complete_values,
            value_format=value_format,
            mixed_date_formats=mixed,
        )
    for name in selectable:
        result.columns.setdefault(name, ColumnProfileResult(status="not_profiled"))
    return result
