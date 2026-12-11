"""SQL 生成へ渡す、可視の列だけに閉じた構造化制約メタデータ。"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from .models import SchemaTable
from .object_identity import catalog_match_key


def schema_constraint_context(
    tables: Sequence[SchemaTable], *, include_validation: bool = False
) -> list[str]:
    """現在のスキーマに残った PK・UK・FK を列順を保って直列化する。"""
    visible = {catalog_match_key(table.owner, table.table_name): table for table in tables}
    columns = {
        key: {catalog_match_key(column.column_name) for column in table.columns}
        for key, table in visible.items()
    }
    records: list[dict[str, Any]] = []
    for key, table in visible.items():
        for constraint in table.constraint_details:
            if constraint.constraint_type not in {"P", "U", "R"}:
                continue
            local = [catalog_match_key(column) for column in constraint.columns]
            if not local or not set(local) <= columns[key]:
                continue
            record: dict[str, Any] = {
                "table": key,
                "type": {"P": "primary_key", "U": "unique_key", "R": "foreign_key"}[
                    constraint.constraint_type
                ],
                "columns": local,
                "status": constraint.status,
            }
            if include_validation:
                record["validated"] = constraint.validated
            if constraint.constraint_type == "R":
                if not constraint.referenced_owner or not constraint.referenced_table:
                    continue
                target = catalog_match_key(constraint.referenced_owner, constraint.referenced_table)
                remote = [catalog_match_key(column) for column in constraint.referenced_columns]
                # 複合キーを部分的に渡すと関係が変わるため、片側でも欠ける場合は全体を省く。
                if (
                    target not in visible
                    or len(local) != len(remote)
                    or not set(remote) <= columns[target]
                ):
                    continue
                record.update(referenced_table=target, referenced_columns=remote)
            records.append(record)
    if not records:
        return []
    return ["constraints:", *("- " + json.dumps(record, ensure_ascii=False) for record in records)]


def visible_check_constraint(
    table: SchemaTable, condition: str, columns: set[str]
) -> dict[str, Any] | None:
    """辞書の列一覧と条件式の両方が採点対象の物理列である場合だけ本文を渡す。"""
    from sqlglot import exp, parse
    from sqlglot.errors import SqlglotError

    visible = {c.column_name for c in table.columns}
    if not columns or not columns <= visible or not condition.strip():
        return None
    try:
        trees = parse(condition, read="oracle")
    except SqlglotError:
        return None
    if len(trees) != 1 or not isinstance(trees[0], exp.Condition):
        return None
    tree = trees[0]
    if tree.find(exp.Query, exp.Dot, exp.Star) or any(node.comments for node in tree.walk()):
        return None
    referenced = set()
    for col in tree.find_all(exp.Column):
        if len(col.parts) != 1 or not isinstance(col.this, exp.Identifier):
            return None
        referenced.add(col.name if col.this.quoted else col.name.upper())
    if referenced != columns:
        return None
    # Oracle は NOT NULL も CHECK として返す。同じ列の nullable=NO で既に伝わる。
    predicate = tree.unnest()
    if isinstance(predicate, exp.Not):
        operand = predicate.this.unnest()
        if (
            isinstance(operand, exp.Is)
            and isinstance(operand.this, exp.Column)
            and isinstance(operand.expression, exp.Null)
            and any(c.column_name in referenced and not c.nullable for c in table.columns)
        ):
            return None
    return {
        "table": catalog_match_key(table.owner, table.table_name),
        "type": "check",
        "columns": sorted(catalog_match_key(c) for c in columns),
        "condition": condition,
        "status": "ENABLED",
        "validated": "VALIDATED",
    }
