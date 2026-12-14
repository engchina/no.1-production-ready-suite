"""Profile 業務定義の静的検査。Oracle SQL AST と契約を検査し、SQL は実行しない。"""

from __future__ import annotations

from typing import Any, cast

import sqlglot
from sqlglot import exp

from .object_identity import object_match_key
from .ontology_definitions import (
    BusinessDefinition,
    DefinitionMapping,
)


def mapping_object_key(mapping: DefinitionMapping) -> str:
    """物理マッピングの `OWNER.OBJECT` 照合キー。

    mapping は SQL と同じ表記（引用なしは大文字、`"Mixed_Case"` は大文字小文字を保持）で解釈する。
    大文字化すると `SALES."Mixed_Case"` の定義が大文字の同名表 `SALES.MIXED_CASE` にも一致する
    （#573）。引用が不要な名前は従来のキー（大文字）と同じ値になる。
    """

    return f"{object_match_key(mapping.owner)}.{object_match_key(mapping.object_name)}"


def mapping_column_key(mapping: DefinitionMapping) -> str:
    """物理マッピングの列の照合 token（`mapping_object_key` と同じ規則）。"""

    return object_match_key(mapping.column_name)


def schema_objects(payload: dict[str, Any]) -> dict[str, set[str]]:
    """AI 構築 schema context の object → 列を、`object_identity` の照合キーで返す。"""

    return {
        f"{object_match_key(str(obj.get('owner', '')))}."
        f"{object_match_key(str(obj.get('object_name', '')))}": {
            object_match_key(
                str(
                    col.get("column_name", col.get("column", col.get("name", "")))
                    if isinstance(col, dict)
                    else col
                )
            )
            for col in obj.get("columns", [])
        }
        for obj in payload.get("objects", [])
    }


def checked_expression(sql: str, *, query: bool = False) -> exp.Expression:
    statements = sqlglot.parse(sql, read="oracle")
    if len(statements) != 1 or statements[0] is None:
        raise ValueError("単一の Oracle SQL 式が必要です。")
    tree = statements[0]
    if query and not isinstance(tree, exp.Select):
        raise ValueError("読み取り専用 SELECT が必要です。")
    if any(
        isinstance(node, (exp.DDL, exp.DML, exp.Command, exp.Into, exp.Lock))
        for node in tree.walk()
    ):
        raise ValueError("更新・DDL・ロックは許可されません。")
    # UDF/package/network functions require registered implementations, never AI SQL execution.
    if any(isinstance(node, exp.Anonymous) for node in tree.walk()):
        raise ValueError("未登録の SQL 関数は使用できません。")
    return cast(exp.Expression, tree)


def _type_family(value: str) -> str:
    """業務の型の比較のキー（整数は数値の一部。型名の大文字小文字は区別しない）。"""

    text = value.strip().casefold()
    return "number" if text in {"integer", "number"} else text


def _label(definitions: dict[str, BusinessDefinition], name: str) -> str:
    """参照先の表示名（無ければ API 名）。"""

    target = definitions.get(name)
    return target.name_ja if target is not None else name
