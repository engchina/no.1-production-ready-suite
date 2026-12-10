# SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES.
# SPDX-License-Identifier: Apache-2.0
"""auto-ontology（7070611）の概念・属性・semantic FK。Oracle と日本語の命名に変更。"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Sequence
from typing import Any, Literal

import sqlglot
from pydantic import BaseModel, ConfigDict, Field
from sqlglot import exp
from sqlglot.errors import SqlglotError
from sqlglot.optimizer.scope import traverse_scope

from .models import SchemaTable
from .object_identity import catalog_match_key, split_match_key
from .ontology_sql_validation import identifier_token


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Label(_Model):
    name: str = Field(min_length=1)
    synonyms: list[str] = Field(default_factory=list)


class ColumnLabel(Label):
    column: str


class ConceptLabels(Label):
    attributes: list[ColumnLabel]


class Attribute(ColumnLabel):
    description: str = ""
    examples: list[str] = Field(default_factory=list)
    format: str = ""
    embedding: list[float] = Field(default_factory=list)


class Concept(Label):
    table: str
    description: str = ""
    attributes: list[Attribute]
    embedding: list[float] = Field(default_factory=list)


class SemanticJoin(_Model):
    source: list[str] = Field(min_length=1)
    target: list[str] = Field(min_length=1)
    evidence: list[str] = Field(min_length=1)
    verified: Literal[True] = True
    is_default: bool = False


class ExampleQuestion(_Model):
    question: str
    sql: str
    embedding: list[float] = Field(default_factory=list)


class SemanticLayer(_Model):
    version: Literal[1] = 1
    concepts: list[Concept] = Field(min_length=1)
    joins: list[SemanticJoin]
    business_text: str = ""
    qa_pairs: list[ExampleQuestion] = Field(default_factory=list)


class Candidate(_Model):
    reason: str = Field(min_length=1)
    source: str
    target: str


class Candidates(_Model):
    joins: list[Candidate]


# 上流 semantic_fk.py / fk_values.py の下限。値の偶然の一致だけでは候補にしない。
MIN_CONTAINMENT = 0.9
MIN_MATCHED_VALUES = 3
Query = Callable[[str], tuple[list[str], list[tuple[Any, ...]]]]


def render_layer(layer: SemanticLayer) -> str:
    """Markdown のコードブロックは利用者が値を編集できる JSON。埋め込みは公開前に計算する。"""
    return (
        "# SQL 生成の意味層\n\n```json\n"
        + layer.model_dump_json(
            indent=2,
            exclude={
                "concepts": {
                    "__all__": {"embedding": True, "attributes": {"__all__": {"embedding"}}}
                },
                "qa_pairs": {"__all__": {"embedding"}},
            },
        )
        + "\n```\n"
    )


def parse_layer(markdown: str) -> SemanticLayer:
    header, block, tail = markdown.strip().partition("\n```json\n")
    if not block or header.strip() != "# SQL 生成の意味層" or not tail.endswith("\n```"):
        raise ValueError("意味層の JSON ブロックを確認してください。")
    return SemanticLayer.model_validate_json(tail.removesuffix("\n```"))


def catalog_fields(tables: Sequence[SchemaTable]) -> dict[str, tuple[SchemaTable, str]]:
    return {
        catalog_match_key(table.owner, table.table_name, col.column_name): (table, col.column_name)
        for table in tables
        for col in table.columns
    }


def _quoted(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _comparison_type(field: tuple[SchemaTable, str]) -> str:
    table, name = field
    column = next(col for col in table.columns if col.column_name == name)
    if column.profile and column.profile.sampling in {"excluded", "pii"}:
        return ""
    # Oracle の暗黙の文字列→数値変換や LOB の等値比較を行わない。
    data_type = column.data_type.upper().partition("(")[0].strip()
    if data_type in {"NUMBER", "FLOAT", "BINARY_FLOAT", "BINARY_DOUBLE", "INTEGER", "DECIMAL"}:
        return "NUMBER"
    if data_type in {"CHAR", "VARCHAR", "VARCHAR2"}:
        return "CHAR"
    if data_type in {"NCHAR", "NVARCHAR2"}:
        return "NCHAR"
    if data_type in {"RAW", "DATE"} or data_type.startswith("TIMESTAMP"):
        return data_type
    return ""


def verified_containment(
    source: list[str],
    target: list[str],
    fields: dict[str, tuple[SchemaTable, str]],
    query: Query,
) -> float | None:
    """カタログ中の識別子だけで Oracle SQL を作り、相異なる外部キーの含有率を確認する。"""
    if not source or len(source) != len(target) or any(k not in fields for k in [*source, *target]):
        return None
    s_table, t_table = fields[source[0]][0], fields[target[0]][0]
    if any(fields[k][0] is not s_table for k in source) or any(
        fields[k][0] is not t_table for k in target
    ):
        return None
    for left_col, right_col in zip(source, target, strict=True):
        family = _comparison_type(fields[left_col])
        if not family or family != _comparison_type(fields[right_col]):
            return None
    left = ", ".join(f"{_quoted(fields[k][1])} AS K{i}" for i, k in enumerate(source))
    present = " AND ".join(f"{_quoted(fields[k][1])} IS NOT NULL" for k in source)
    terms = " AND ".join(f"T.{_quoted(fields[k][1])} = S.K{i}" for i, k in enumerate(target))
    s_name = f"{_quoted(s_table.owner)}.{_quoted(s_table.table_name)}"
    t_name = f"{_quoted(t_table.owner)}.{_quoted(t_table.table_name)}"
    # distinct key と EXISTS により target の重複行で一致数が水増しされない。
    sql = (
        # 辞書から解決し個別に二重引用した識別子と固定の式だけを差し込む。
        f"WITH S AS (SELECT DISTINCT {left} FROM {s_name} WHERE {present}) "  # nosec B608
        f"SELECT COUNT(*), COUNT(CASE WHEN EXISTS (SELECT 1 FROM {t_name} T WHERE {terms}) "
        "THEN 1 END) FROM S"
    )
    _, rows = query(sql)
    total, matched = rows[0]
    return (
        matched / total
        if total and matched >= MIN_MATCHED_VALUES and matched / total >= MIN_CONTAINMENT
        else None
    )


def qa_join_pairs(
    sql: str, fields: dict[str, tuple[SchemaTable, str]]
) -> list[tuple[list[str], list[str]]]:
    """JOIN の ON に AND で並ぶ物理列の等値条件だけを、別名のスコープ内で読む。"""
    try:
        trees = sqlglot.parse(sql, read="oracle")
        if len(trees) != 1 or not isinstance(trees[0], exp.Query):
            return []
        scopes = traverse_scope(trees[0])
    except SqlglotError:
        return []
    table_keys = {catalog_match_key(t.owner, t.table_name) for t, _ in fields.values()}
    result: list[tuple[list[str], list[str]]] = []
    for scope in scopes:
        aliases: dict[str, str] = {}
        for _, (_, src) in scope.selected_sources.items():
            if not isinstance(src, exp.Table) or src.catalog:
                continue
            name, owner = identifier_token(src.this), identifier_token(src.args.get("db"))
            matches = [
                k
                for k in table_keys
                if split_match_key(k)[-1] == name and (not owner or k == f"{owner}.{name}")
            ]
            if len(matches) == 1:
                alias = src.args.get("alias")
                aliases[identifier_token(alias.this) if alias else name] = matches[0]
        for join in scope.expression.args.get("joins") or []:
            on = join.args.get("on")
            if on is None:
                continue
            groups: dict[tuple[str, str], list[tuple[str, str]]] = defaultdict(list)
            for term in on.flatten() if isinstance(on, exp.And) else [on]:
                if (
                    not isinstance(term, exp.EQ)
                    or not isinstance(term.left, exp.Column)
                    or not isinstance(term.right, exp.Column)
                ):
                    continue
                tables = [
                    aliases.get(identifier_token(col.args.get("table")), "")
                    for col in (term.left, term.right)
                ]
                cols = [
                    f"{tab}.{identifier_token(col.this)}"
                    for tab, col in zip(tables, (term.left, term.right), strict=True)
                ]
                if all(k in fields for k in cols) and tables[0] != tables[1]:
                    if tables[0] > tables[1]:
                        tables.reverse()
                        cols.reverse()
                    groups[tables[0], tables[1]].append((cols[0], cols[1]))
            result.extend(
                ([a for a, _ in pairs], [b for _, b in pairs]) for pairs in groups.values()
            )
    return result


def validate_layer(layer: SemanticLayer, tables: Sequence[SchemaTable]) -> None:
    fields = catalog_fields(tables)
    seen: set[str] = set()
    for concept in layer.concepts:
        if concept.table in seen or not concept.attributes:
            raise ValueError("同じ表の重複か、属性のない概念があります。")
        seen.add(concept.table)
        columns: set[str] = set()
        for attr in concept.attributes:
            key = f"{concept.table}.{attr.column}"
            if key not in fields or key in columns:
                raise ValueError("存在しない列か、重複する列があります。")
            columns.add(key)
            table, raw = fields[key]
            col = next(c for c in table.columns if c.column_name == raw)
            allowed = col.sample_values if col.profile and col.profile.sampling == "sampled" else []
            if any(value not in allowed for value in attr.examples):
                raise ValueError("採取が許可された値の例だけを指定してください。")
    refs = {f"{c.table}.{a.column}" for c in layer.concepts for a in c.attributes}
    for join in layer.joins:
        if len(join.source) != len(join.target) or not all(
            k in refs for k in [*join.source, *join.target]
        ):
            raise ValueError("結合の両端の列を確認してください。")
        for side in (join.source, join.target):
            if len({id(fields[k][0]) for k in side}) != 1 or len(set(side)) != len(side):
                raise ValueError("結合のそれぞれの側に、同じ表の異なる列を指定してください。")


def embed_layer(layer: SemanticLayer, embed: Callable[[list[str]], list[list[float]]]) -> None:
    entries: list[tuple[Concept | Attribute | ExampleQuestion, str]] = []
    for concept in layer.concepts:
        entries.append(
            (
                concept,
                " ".join([concept.table, concept.name, concept.description, *concept.synonyms]),
            )
        )
        entries.extend(
            (a, " ".join([concept.name, a.column, a.name, a.description, *a.synonyms]))
            for a in concept.attributes
        )
    entries.extend((qa, qa.question) for qa in layer.qa_pairs)
    for i in range(0, len(entries), 32):
        batch = entries[i : i + 32]
        for (item, _), vector in zip(batch, embed([text for _, text in batch]), strict=True):
            item.embedding = vector


def full_context(
    payload: dict[str, Any], allowed: dict[str, set[str]], columns: dict[str, set[str]]
) -> str:
    from app.settings import get_settings

    layer = SemanticLayer.model_validate(payload)
    complete = all(name in allowed and set(cols) <= allowed[name] for name, cols in columns.items())
    layer.concepts = [
        c.model_copy(
            update={"attributes": [a for a in c.attributes if a.column in allowed[c.table]]}
        )
        for c in layer.concepts
        if c.table in allowed
    ]
    layer.concepts = [c for c in layer.concepts if c.attributes]
    if not layer.concepts:
        return ""
    visible = {f"{c.table}.{a.column}" for c in layer.concepts for a in c.attributes}
    layer.joins = [j for j in layer.joins if all(k in visible for k in [*j.source, *j.target])]
    if not complete:
        layer.qa_pairs = []
        layer.business_text = ""

    if get_settings().oracle_deepsec_enabled:
        for concept in layer.concepts:
            for attribute in concept.attributes:
                attribute.examples = []
    return render_layer(layer)
