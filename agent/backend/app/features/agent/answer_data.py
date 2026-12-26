"""保存したSQL結果の行・列参照を回答へ展開する。値はモデルから受け取らない。"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from numbers import Number
from typing import Any

from .answer_data_projection import TableProjectionError, selected_positions
from .answer_data_tables import (
    BoundCell,
    ReferenceTableError,
    data_detection_text,
    render_reference_tables,
)
from .chart_spec import (
    CHART_TYPES,
    MAX_CHART_CATEGORIES,
    MAX_CHART_LABEL_CHARS,
    MAX_CHART_SERIES,
    MAX_PIE_CATEGORIES,
    PIE,
    ChartSpec,
    chart_data,
    chart_data_issues,
    chart_issues,
)
from .table_text import Column, column_values

_REFERENCE = re.compile(
    r"\[\[(cell|quantity|table):((?:[a-f0-9]{24}|T[1-9]\d*)"
    r"(?::R[1-9]\d*:C[1-9]\d*|:rows=[^:\]\r\n]*:cols=[^:\]\r\n]*"
    r"(?::(?:layout|chart)=[^:\]\r\n]*)?)?)\]\]"
)
# 展開した表の直前に置く、グラフの種類の印（#7267）。値は持たない（画面は直後の表の値で描く）。
_CHART_MARK = re.compile(r"<!--\s*chart:[^\r\n]*?-->[ \t]*\n?")
REGISTRY_KEY = "_answer_data_references"
_JSON_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?\Z")
_NUMBER = re.compile(r"(?<![\w])[-+]?\d+(?:[.,]\d+)*(?![\w])")

DATA_INSTRUCTIONS = (
    "## Step 1: 取得した表を参照する\n"
    "- 全行・全列はanswer_data.tableを単独行に置いて表示します。"
    "\n- 一部の行・列は [[table:T1:rows=1-8:cols=1,2,4]] の投影参照で選びます。"
    "\n- 行・列は1始まりで、*は全件、昇順の範囲やカンマ列挙は指定順に表示します。"
    "列番号はcolumn_refsを使います。"
    "\n- render_charsのwholeは全表のMarkdown文字数、columnsは列番号順のheader文字数と"
    "values合計文字数（罫線・区切りを除く）です。画面の字数やtoken数ではありません。"
    "回答の分量に合わせた行列の選択に使います。"
    "\n- 項目を縦に並べる表は [[table:T1:rows=1:cols=2-4:layout=vertical]] と指定します。"
    "\n- 値・見出し・項目名を手書きせず表の参照を優先してください。\n\n"
    "## Step 2: 本文の値を参照する\n"
    "cellsの [[cell:T1:R2:C3]] を使って値を表示します。"
)


CHART_INSTRUCTIONS = (
    "\n\n## Step 3: 表をグラフで見せる\n"
    "- 投影参照の終わりに chart を付けると、グラフと、同じ値の表が並んで表示されます。"
    "単独行に [[table:T1:rows=1-8:cols=1,2:chart=column]] と置きます。"
    "表も出るので、同じ範囲の表の参照を別に置きません。"
    "\n- colsの1つ目の列が項目の名前、2つ目からの列が系列（数値だけの列）になります。"
    "\n- 種類は " + " / ".join(f"{name}（{label}）" for name, label in CHART_TYPES.items()) + "。"
    f"\n- 項目（行）は {MAX_CHART_CATEGORIES} 個まで（{PIE} は {MAX_PIE_CATEGORIES} 個まで）、"
    f"系列は {MAX_CHART_SERIES} 個まで（{PIE} は 1 個）、項目と系列の名前は "
    f"{MAX_CHART_LABEL_CHARS} 文字までです。"
)


class DataReferenceError(ValueError):
    pass


def _key(step_id: str, value: Any) -> str:
    encoded = json.dumps([step_id, value], ensure_ascii=False, sort_keys=True, default=str)
    return hashlib.sha256(encoded.encode()).hexdigest()[:24]


def _rows(output: Mapping[str, Any]) -> list[dict[str, Any]]:
    if output.get("status") != "done" or output.get("error_code"):
        return []
    rows = output.get("rows")
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def _is_result(output: Mapping[str, Any]) -> bool:
    return (
        output.get("status") == "done"
        and not output.get("error_code")
        and isinstance(output.get("rows"), list)
    )


def _result_key(step_id: str, output: Mapping[str, Any]) -> str:
    rows = _rows(output)
    value: list[Any] = [_column_order(output, rows), rows]
    if output.get("column_metadata"):
        value.append(output["column_metadata"])
    return _key(step_id, value)


def _cell_key(step_id: str, index: int, column: str, value: Any, revision: str | None) -> str:
    identity = [index, column, value]
    if revision is not None:
        identity.append(revision)
    return _key(step_id, identity)


def _column_units(output: Mapping[str, Any], columns: list[str]) -> dict[str, str]:
    metadata = output.get("column_metadata")
    if not metadata:
        return {}
    if not isinstance(metadata, list) or len(metadata) != len(columns):
        raise DataReferenceError("列の型情報が取得結果の列に対応していません。")
    units: dict[str, str] = {}
    for column, entry in zip(columns, metadata, strict=True):
        if not isinstance(entry, dict) or entry.get("name") != column:
            raise DataReferenceError("列の型情報が取得結果の列に対応していません。")
        if entry.get("unit_status") == "known":
            unit = entry.get("unit")
            if not isinstance(unit, str) or not unit.strip():
                raise DataReferenceError("単位が確定した列に単位の値がありません。")
            units[column] = unit
    return units


def _quantity_value(value: Any) -> bool:
    # NL2SQLは精度を失う巨大整数をJSON数値形式の文字列で返す。floatへ戻さない。
    return (
        value is None
        or isinstance(value, Number)
        and not isinstance(value, bool)
        or isinstance(value, str)
        and _JSON_NUMBER.fullmatch(value) is not None
    )


def data_results(step_id: str, output: Mapping[str, Any]) -> list[tuple[str, Mapping[str, Any]]]:
    """1 つの step の結果にある表と、その表の ID。

    結果そのものが表（NL2SQL）なら step の ID。`tables` に複数の表を持つ結果（`sandbox_run` の
    集計結果の CSV。#7267）は、表ごとに番号を付ける。
    """
    results = [(step_id, output)] if _is_result(output) else []
    tables = output.get("tables")
    if isinstance(tables, list):
        results += [
            (f"{step_id}#{number}", table)
            for number, table in enumerate(tables, start=1)
            if isinstance(table, dict) and _is_result(table)
        ]
    return results


def register_data_result(metadata: dict[str, Any], step_id: str, output: Mapping[str, Any]) -> None:
    """実行の保存 lock 内で登録する。圧縮したメッセージから番号を作り直さない。"""
    for result_id, result in data_results(step_id, output):
        entries = metadata.setdefault(REGISTRY_KEY, [])
        if not isinstance(entries, list):
            raise DataReferenceError("保存したデータ参照の対応表が不正です。")
        if any(entry["step_id"] == result_id for entry in entries):
            continue
        entries.append(
            {
                "step_id": result_id,
                "key": _result_key(result_id, result),
                "number": max((entry["number"] for entry in entries), default=0) + 1,
            }
        )


def with_table_references(
    step_id: str, output: Mapping[str, Any], *, metadata: Mapping[str, Any]
) -> dict[str, Any]:
    """`tables` の表ごとに、モデルが回答で使う参照（`answer_data`）を付けた結果。"""
    references = {
        id(table): model_data_references(result_id, table, metadata=metadata)
        for result_id, table in data_results(step_id, output)
    }
    return {
        **output,
        "tables": [
            {**table, "answer_data": references[id(table)]} if id(table) in references else table
            for table in output.get("tables") or []
        ],
    }


def model_data_references(
    step_id: str, output: Mapping[str, Any], *, metadata: Mapping[str, Any] | None = None
) -> dict[str, Any] | None:
    if not _is_result(output):
        return None
    rows = _rows(output)
    columns = _column_order(output, rows)
    key = _result_key(step_id, output)
    units = _column_units(output, columns)
    number = None
    if metadata is not None:
        number = next(
            (
                entry["number"]
                for entry in metadata.get(REGISTRY_KEY, [])
                if entry["step_id"] == step_id and entry["key"] == key
            ),
            None,
        )
        if number is None:
            raise DataReferenceError("保存した結果のデータ参照が登録されていません。")
    references: dict[str, Any] = {
        "table": f"[[table:T{number}]]" if number is not None else "[[table:" + key + "]]",
        "columns": columns,
        "column_refs": {column: index + 1 for index, column in enumerate(columns)},
        "row_count": len(rows),
        "render_chars": _render_chars(columns, rows),
        "cells": [
            {
                column: (
                    f"[[cell:T{number}:R{index + 1}:C{columns.index(column) + 1}]]"
                    if number is not None
                    else "[[cell:"
                    + _cell_key(
                        step_id,
                        index,
                        column,
                        value,
                        key if output.get("column_metadata") else None,
                    )
                    + "]]"
                )
                for column, value in row.items()
            }
            for index, row in enumerate(rows)
        ],
    }
    if units:
        references["quantity_columns"] = {
            column: {"column": columns.index(column) + 1, "unit": unit}
            for column, unit in units.items()
        }
    return references


def _display(value: Any) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _markdown(value: Any) -> str:
    return (
        _display(value)
        .replace("\\", "\\\\")
        .replace("|", "\\|")
        .replace("\r", " ")
        .replace("\n", " ")
    )


def _column_order(output: Mapping[str, Any], rows: list[dict[str, Any]]) -> list[str]:
    columns = output.get("columns", [])
    names = (
        [column.get("name") if isinstance(column, dict) else column for column in columns]
        if isinstance(columns, list)
        else []
    )
    return list(
        dict.fromkeys(
            [name for name in names if isinstance(name, str)]
            + [column for row in rows for column in row]
        )
    )


def _table(
    columns: list[str], rows: list[dict[str, Any]], *, headers: list[str] | None = None
) -> str:
    if not columns:
        return "取得した行はありません。"
    return "\n".join(
        [
            "| " + " | ".join(_markdown(column) for column in (headers or columns)) + " |",
            "| " + " | ".join("---" for _ in columns) + " |",
            *(
                "| " + " | ".join(_markdown(row.get(column)) for column in columns) + " |"
                for row in rows
            ),
        ]
    )


def _render_chars(columns: list[str], rows: list[dict[str, Any]]) -> dict[str, Any]:
    """表のMarkdownだけをUnicode符号位置で数え、列ごとの合計を付ける。"""
    return {
        "metric": "markdown_codepoints",
        "whole": len(_table(columns, rows)),
        "columns": [
            {
                "header": len(_markdown(column)),
                "values": sum(len(_markdown(row.get(column))) for row in rows),
            }
            for column in columns
        ],
    }


# グラフにできない理由（`chart_spec` の誤りの種類 → 利用者が読む文）。
_CHART_PROBLEMS = {
    "enum": "対応していない種類です",
    "count": f"値の列は {MAX_CHART_SERIES} 個まで、円は 1 個です",
    "not_number": "数値でない値が含まれています",
    "required": "項目の無い行があるか、行がありません",
    "too_many": f"項目は {MAX_CHART_CATEGORIES} 個まで、円は {MAX_PIE_CATEGORIES} 個までです",
    "too_long": f"項目と列の名前は {MAX_CHART_LABEL_CHARS} 文字までです",
    "empty": "値がすべて空の列があります",
    "pie_values": "円は、空の値・負の値があるか、合計が 0 だと描けません",
}


def _chart_problem(kind: str, columns: list[str], rows: list[dict[str, Any]]) -> str | None:
    """この表をグラフにできない理由（できるなら None）。1 つ目の列が項目、残りが系列。"""
    values: list[Sequence[Any]] = []
    types: list[str] = []
    for column in columns:
        cells = [None if row.get(column) == "" else row.get(column) for row in rows]
        numbers = column_values("", Column(header=column, type="number"), cells, [])
        types.append("text" if numbers is None else "number")
        values.append(cells if numbers is None else numbers)
    spec = ChartSpec(type=kind, category_column=1, series_columns=range(2, len(columns) + 1))
    issues = chart_issues("chart", spec, types, len(rows), rows_at="rows")
    if not issues:
        texts = [
            ["" if row.get(column) is None else _display(row[column]) for row in rows]
            for column in columns
        ]
        data = chart_data(spec, columns, [None] * len(columns), texts, values)
        issues = chart_data_issues(spec, data, columns_at="columns")
    return _CHART_PROBLEMS.get(issues[0].code, "指定に合う列がありません") if issues else None


@dataclass(frozen=True)
class DataIndex:
    cells: dict[str, Any]
    tables: dict[str, tuple[list[str], list[dict[str, Any]]]]

    aliases: dict[str, str] = field(default_factory=dict)

    units: dict[str, str] = field(default_factory=dict)
    positions: dict[str, tuple[str, int, str]] = field(default_factory=dict)
    trusted_sources: frozenset[str] = field(default_factory=frozenset)
    # 業務データ（NL2SQL）の結果があるか。あれば、数値を手で書いた表も差し戻す。`sandbox_run` の
    # 集計だけの Run は差し戻さない（同じ回答に、資料のレビューの指摘の表などが並ぶ。#7267）。
    checks_written_tables: bool = True

    def _cell(self, marker: re.Match[str]) -> tuple[str, Any]:
        kind, alias = marker.groups()
        key = self.aliases.get(alias, alias)
        if kind not in {"cell", "quantity"} or key not in self.cells:
            raise DataReferenceError("取得した行・列に存在しないデータ参照です。")
        value = self.cells[key]
        has_unit = key in self.units and _quantity_value(value)
        if kind == "quantity" and not has_unit:
            raise DataReferenceError("単位が確定していない値です。cellsの参照を使用してください。")
        return key, value

    def _bound_cell(self, text: str) -> BoundCell:
        marker = _REFERENCE.fullmatch(text.strip())
        if marker is None or marker[1] == "table":
            raise DataReferenceError("表の各セルにはcellsの参照だけを使用してください。")
        key, value = self._cell(marker)
        if key not in self.positions:
            raise DataReferenceError("表の参照に対応する元の位置がありません。")
        table, row, column = self.positions[key]
        return BoundCell(table, row, column, value, self.units.get(key))

    def _render_table(self, alias: str) -> str:
        base, projection, selectors = alias.partition(":rows=")
        key = self.aliases.get(base, base)
        if key not in self.tables:
            raise DataReferenceError("この実行に無い表の参照です。")
        columns, rows = self.tables[key]
        headers = columns
        if not projection:
            return _table(columns, rows, headers=headers)
        if selectors.count(":cols=") != 1:
            raise DataReferenceError("表の投影はrowsとcolsを指定してください。")
        row_spec, column_spec = selectors.split(":cols=")
        column_spec, with_chart, chart = column_spec.partition(":chart=")
        column_spec, explicit_layout, layout = column_spec.partition(":layout=")
        if not explicit_layout:
            layout = "horizontal"
        layout = layout.strip()
        if layout not in {"horizontal", "vertical"}:
            raise DataReferenceError("表のlayoutはhorizontalかverticalを指定してください。")
        try:
            selected_rows = selected_positions(row_spec, len(rows))
            selected_columns = selected_positions(column_spec, len(columns))
        except TableProjectionError as exc:
            raise DataReferenceError(str(exc)) from exc
        if layout == "vertical":
            if not selected_rows or not selected_columns:
                return "取得した行はありません。"
            value_keys = [f"value{index}" for index in range(len(selected_rows))]
            vertical_rows = [
                {
                    "label": headers[column],
                    **{
                        value_key: rows[row].get(columns[column])
                        for value_key, row in zip(value_keys, selected_rows, strict=True)
                    },
                }
                for column in selected_columns
            ]
            return _table(
                ["label", *value_keys],
                vertical_rows,
                headers=["項目", "値"]
                if len(selected_rows) == 1
                else ["項目", *(f"R{row + 1}" for row in selected_rows)],
            )
        chosen = [columns[index] for index in selected_columns]
        chosen_rows = [rows[index] for index in selected_rows]
        table = _table(chosen, chosen_rows)
        if not with_chart:
            return table
        # グラフにできない指定でも、値の表は出し、描かなかった理由を添える（Run は失敗にしない）。
        kind = chart.strip()
        problem = _chart_problem(kind, chosen, chosen_rows)
        if problem is not None:
            return f"{table}\n\nグラフは表示していません（{problem}）。"
        return f"<!-- chart:{kind} -->\n{table}"

    def render(self, answer: str) -> str:
        # グラフの印は表の参照の展開だけが付ける。モデルが書いた印で、手書きの表を描かない。
        answer = _CHART_MARK.sub("", answer)
        remainder = _REFERENCE.sub("", answer)
        if any(prefix in remainder for prefix in ("[[cell:", "[[quantity:", "[[table:")):
            raise DataReferenceError(
                "データ参照の形式が不正です。取得結果の参照を使用してください。"
            )
        for line in answer.splitlines():
            for marker in _REFERENCE.finditer(line):
                if marker[1] == "table" and line.strip() != marker[0]:
                    raise DataReferenceError("table参照は単独の行に置いてください。")
        if not self.tables:
            if _REFERENCE.search(answer):
                raise DataReferenceError("この実行に無いデータ参照です。")
            return answer

        def replace(marker: re.Match[str]) -> str:
            kind, alias = marker.groups()
            if kind == "table":
                return self._render_table(alias)
            _key, value = self._cell(marker)
            return _markdown(value)

        try:
            return render_reference_tables(
                answer,
                resolve=self._bound_cell,
                render_scalar=lambda text: _REFERENCE.sub(replace, text),
                markdown=_markdown,
                is_reference_data=lambda text: bool(
                    _REFERENCE.search(text)
                    or self.checks_written_tables
                    and _NUMBER.search(
                        data_detection_text(text, trusted_sources=self.trusted_sources)
                    )
                ),
            )
        except ReferenceTableError as exc:
            raise DataReferenceError(str(exc)) from exc


def has_data_reference(text: str) -> bool:
    """回答の形式契約にあるデータ参照を含むか。実在はDataIndexで別途検証する。"""
    return _REFERENCE.search(text) is not None


def data_index(
    steps: Sequence[Any],
    metadata: Mapping[str, Any] | None = None,
    *,
    trusted_sources: Collection[str] = (),
) -> DataIndex:
    checks_written_tables = False
    cells: dict[str, Any] = {}
    tables: dict[str, tuple[list[str], list[dict[str, Any]]]] = {}
    aliases: dict[str, str] = {}
    units: dict[str, str] = {}
    positions: dict[str, tuple[str, int, str]] = {}
    for step in steps:
        result = step.tool_result
        if step.status != "completed" or result is None or not result.success:
            continue
        if not isinstance(result.output, dict):
            continue
        for result_id, output in data_results(step.id, result.output):
            rows = _rows(output)
            columns = _column_order(output, rows)
            table_key = _result_key(result_id, output)
            number = next(
                (
                    entry["number"]
                    for entry in (metadata or {}).get(REGISTRY_KEY, [])
                    if entry["step_id"] == result_id and entry["key"] == table_key
                ),
                None,
            )
            if number is None and result_id != step.id:
                # `tables` は、登録したもの（`sandbox_run` の結果）だけを参照の対象にする。
                continue
            checks_written_tables = checks_written_tables or result_id == step.id
            column_units = _column_units(output, columns)
            tables[table_key] = (columns, rows)
            if number is not None:
                aliases[f"T{number}"] = table_key
            for index, row in enumerate(rows):
                for column, value in row.items():
                    cell_key = _cell_key(
                        result_id,
                        index,
                        column,
                        value,
                        table_key if output.get("column_metadata") else None,
                    )
                    cells[cell_key] = value
                    positions[cell_key] = (table_key, index, column)
                    if column in column_units:
                        units[cell_key] = column_units[column]
                    if number is not None:
                        aliases[f"T{number}:R{index + 1}:C{columns.index(column) + 1}"] = cell_key
    return DataIndex(
        cells=cells,
        tables=tables,
        aliases=aliases,
        units=units,
        positions=positions,
        trusted_sources=frozenset(trusted_sources),
        checks_written_tables=checks_written_tables,
    )
