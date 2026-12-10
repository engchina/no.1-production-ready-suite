# SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES.
# All rights reserved.
# SPDX-License-Identifier: Apache-2.0
#
# NVIDIA/auto-ontology（コミット 7070611）の auto_ontology/semantic/deterministic.py の列の説明の段
# （_DESCRIPTION_BATCH_SIZE・_DESCRIPTION_SYSTEM・lacks_description・_get_column_samples・
# _describe_column_batch・describe_columns）と、auto_ontology/semantic/models.py の
# ColumnDescription・ColumnDescriptionResult、auto_ontology/semantic/attribute_descriptions.py の
# 列の行の書き方（値の形式・参照先）を写し、変更した（Production Ready NL2SQL #6355）。変更点:
# - 指示（_DESCRIPTION_SYSTEM）を日本語に訳し、この repo の書式（`## Step N:`）にした。
#   説明は日本語で書く（auto-ontology の言語の指示の代わり）。
# - langchain の client をやめ、LLM の呼び出しを呼び出し側が渡す関数（この repo の
#   `call_with_model_purpose` と構造化出力の Enterprise AI の client）に差し替えた。
#   失敗は空にせず例外のまま返し、呼び出し側が規則ベースに切り替えて理由を示す。
# - 列の行に、値の形式と参照先（宣言された外部キー）を足した（attribute_descriptions.py の書き方）。
# - 表のコメントが無いときだけ、同じ呼び出しで表の説明（table_description）も書かせる。
# - 説明を DB に書かない（コメントの提案・アノテーションの "DESCRIPTION"・ontology の属性の説明の
#   入力として呼び出し側に返す）。
# 出典と license は同じディレクトリの NOTICE と LICENSE。

"""列の説明の段（DB のコメントが無い列だけ、業務の意味を 1 文で書く）。"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from pydantic import BaseModel, ConfigDict, Field

from .date_format import is_date_type

# Wide tables make the model emit one JSON object per column in a single
# structured-output response; large batches generate too many tokens and time
# out. Bucket columns into small batches so one slow/failed batch never wipes
# out the whole table's descriptions.
DESCRIPTION_BATCH_SIZE = 15
MAX_SAMPLES = 5
MAX_SAMPLE_LEN = 30

DESCRIPTION_SYSTEM_PROMPT = """\
## Step 1: 役割と目的を確かめる

あなたはデータアナリストです。セマンティックレイヤーのために、関係データベースの表の列を
文書化する。渡された各列について、その列が業務の言葉で何を表すかを簡潔な 1 文で書く。

## Step 2: 根拠を読んで説明を書く

- 列名・データ型・値の例・値の形式・参照先を根拠にする。
- 各説明は事実だけの 1 文にし、推測しない。
- 日本語で書く。
- 表の行の情報に「コメント: なし」とあるときだけ、
  表の 1 行が何を表すかを table_description に 1 文で書く。
  コメントがあるときは table_description を空にする。

## Step 3: 出力を確かめる

- 渡された列ごとに 1 件ずつ、物理名の列名をそのまま使って返す。"""


class ColumnDescription(BaseModel):
    """LLM-generated business description for a single column."""

    model_config = ConfigDict(extra="forbid")

    column_name: str = Field(description="物理名の列名（渡された列のどれか）")
    description: str = Field(default="", description="列が表すものを簡潔に書いた 1 文")


class ColumnDescriptionResult(BaseModel):
    """LLM output: business descriptions for a table's columns."""

    model_config = ConfigDict(extra="forbid")

    table_description: str = Field(
        default="", description="表の 1 行が何を表すかの 1 文（表のコメントがあれば空）"
    )
    descriptions: list[ColumnDescription] = Field(
        default_factory=list, description="渡された列ごとに 1 件"
    )


@dataclass(slots=True)
class DescribeColumn:
    """説明を書く列の根拠（値の例は採取を許した列だけ。個人情報・除外の列は空）。"""

    name: str
    data_type: str
    comment: str = ""
    sample_values: Sequence[str] = ()
    value_format: str = ""
    references: Sequence[str] = ()


@dataclass(slots=True)
class DescribeTable:
    owner_name: str
    table_name: str
    comment: str = ""
    columns: list[DescribeColumn] = field(default_factory=list)


# (system_prompt, prompt) を受け、ColumnDescriptionResult の JSON の文字列を返す関数。
GenerateJson = Callable[[str, str], str]


def lacks_description(name: str, comment: str) -> bool:
    """Whether a column's own description is blank or merely repeats its name."""
    description = (comment or "").strip()
    return not description or description.casefold() == (name or "").casefold()


def column_line(column: DescribeColumn, *, is_date: bool) -> str:
    """1 列の行（`- NAME (TYPE) — 値の例: …; 値の形式: …; 参照先: …`）。

    Date/time columns get no samples — concrete dates add no business meaning.
    """
    facts: list[str] = []
    if not is_date:
        samples = [value for value in column.sample_values if len(value) <= MAX_SAMPLE_LEN][
            :MAX_SAMPLES
        ]
        if samples:
            facts.append(f"値の例: {', '.join(samples)}")
    if column.value_format:
        facts.append(f"値の形式: {column.value_format}")
    if column.references:
        facts.append(f"参照先: {', '.join(sorted(column.references))}")
    line = f"  - {column.name} ({column.data_type or 'unknown'})"
    return f"{line} — {'; '.join(facts)}" if facts else line


def description_prompt(
    table: DescribeTable, columns: Sequence[DescribeColumn], *, ask_table_description: bool = True
) -> str:
    """1 回の呼び出しの入力（表の行と列の行）。

    表の説明を求めない呼び出し（2 回目以降）は、表のコメントの有無を書かない。
    """
    table_comment = table.comment.strip()
    if table_comment:
        table_note = f"（コメント: {table_comment}）"
    elif ask_table_description:
        table_note = "（コメント: なし）"
    else:
        table_note = ""
    lines = [
        f"表: {table.owner_name}.{table.table_name}{table_note}",
        "列:",
        *(column_line(column, is_date=is_date_type(column.data_type)) for column in columns),
    ]
    return "\n".join(lines)


def resolve_descriptions(
    result: ColumnDescriptionResult, requested_names: Sequence[str]
) -> dict[str, str]:
    """Key the model's answers by the requested physical column names.

    When a column name contains spaces or parentheses, the model sometimes echoes
    the annotation back as the column_name (e.g. "Academic Year (TEXT)"). Resolve
    each returned name to the requested physical name: exact match first, then
    the longest requested name the returned string starts with.
    """
    requested_set = set(requested_names)
    out: dict[str, str] = {}
    for item in result.descriptions:
        raw = item.column_name or ""
        desc = (item.description or "").strip()
        if not desc:
            continue
        if raw in requested_set:
            out.setdefault(raw, desc)
            continue
        prefixes = [name for name in requested_names if name and raw.startswith(name)]
        if prefixes:
            out.setdefault(max(prefixes, key=len), desc)
    return out


@dataclass(slots=True)
class TableDescriptions:
    table_description: str = ""
    columns: dict[str, str] = field(default_factory=dict)


def describe_table_columns(
    table: DescribeTable,
    generate: GenerateJson,
    *,
    batch_size: int = DESCRIPTION_BATCH_SIZE,
) -> TableDescriptions:
    """コメントの無い列（と、コメントの無い表）の説明を、15 列ずつの呼び出しで書かせる。

    DB のコメントがある列は呼び出しに入れない（DB のコメントを正とする）。呼び出しの失敗は
    例外のまま返す（呼び出し側が規則ベースに切り替える）。
    """
    undocumented = [
        column for column in table.columns if lacks_description(column.name, column.comment)
    ]
    needs_table = lacks_description(table.table_name, table.comment)
    result = TableDescriptions()
    if not undocumented and not needs_table:
        return result
    batches = [
        undocumented[index : index + batch_size]
        for index in range(0, len(undocumented), batch_size)
    ] or [[]]
    for position, batch in enumerate(batches):
        raw = generate(
            DESCRIPTION_SYSTEM_PROMPT,
            description_prompt(table, batch, ask_table_description=position == 0 and needs_table),
        )
        parsed = ColumnDescriptionResult.model_validate_json(raw)
        if position == 0 and needs_table:
            result.table_description = parsed.table_description.strip()
        result.columns.update(resolve_descriptions(parsed, [column.name for column in batch]))
    return result
