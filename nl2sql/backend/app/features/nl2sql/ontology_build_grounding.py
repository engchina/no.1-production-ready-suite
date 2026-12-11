"""構築候補のリンクと列対応を、入力 SQL とスキーマの物理列へ接地する。SQL は実行しない。"""

from typing import Any

import sqlglot
from sqlglot import exp

from .object_identity import split_match_key
from .ontology_definition_validation import (
    checked_expression,
    mapping_column_key,
    mapping_object_key,
    schema_objects,
)
from .ontology_definitions import BusinessDefinition
from .ontology_sql_validation import (
    canonical_expression,
    physical_column,
)


def remove_repeated_join_mappings(
    definitions: list[BusinessDefinition], schema: dict[str, Any] | None
) -> None:
    """AI がリンクの結合式を両端の列対応にも写した場合、列参照だけを残す。"""
    physical = schema_objects(schema or {})
    for link in definitions:
        if (
            link.kind != "link_type"
            or link.origin != "ai"
            or not any(m.expression_sql for m in link.mappings)
        ):
            continue
        try:
            join = checked_expression(link.join_expression_sql)
            if (
                not isinstance(join, (exp.Predicate, exp.And, exp.Or))
                or join.find(exp.Query) is not None
            ):
                continue
            refs = {physical_column(col, physical) for col in join.find_all(exp.Column)}
            if len({tuple(split_match_key(ref)[:-1]) for ref in refs}) < 2:
                continue
            join_sql = canonical_expression(join, physical)
        except (ValueError, sqlglot.errors.SqlglotError):
            continue
        for mapping in link.mappings:
            key = f"{mapping_object_key(mapping)}.{mapping_column_key(mapping)}"
            if key not in refs or not mapping.expression_sql:
                continue
            try:
                local = checked_expression(mapping.expression_sql)
                if canonical_expression(local, physical) == join_sql:
                    mapping.expression_sql = ""
            except (ValueError, sqlglot.errors.SqlglotError):
                # 解釈できない式を取り除かず、公開前の検査に渡す。
                continue
