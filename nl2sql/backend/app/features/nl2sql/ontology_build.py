"""業務プロファイルの意味層を構築し、確認用の Markdown 下書きに保存する。

受付時の入力と job を永続化し、thread と独立 worker が同じ処理を実行する。
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, cast, get_args
from uuid import uuid4

from pr_backend_core.bounded_calls import BoundedCallAborted
from sqlglot import parse_one

from app.features.nl2sql.models import Nl2SqlProfile, SchemaCatalog, SchemaTable
from app.features.nl2sql.object_identity import (
    catalog_match_key,
    format_object_part,
    object_name_tokens,
)
from app.features.nl2sql.ontology_definition_service import definition_fingerprint
from app.features.nl2sql.ontology_definitions import DefinitionPhase
from app.features.nl2sql.ontology_models import (
    OntologyBuildEvent,
    OntologyBuildJob,
    OntologyBuildPhase,
    OntologyBuildStatus,
    OntologyBuildStep,
    OntologyBuildStepName,
    OntologyBuildStepStatus,
    OntologySourceDocument,
    OntologySourceProgress,
    OntologySourceStatus,
    QaPair,
    utc_now,
)
from app.features.nl2sql.ontology_observability import record_job
from app.features.nl2sql.ontology_service import (
    OntologyNotFoundError,
    OntologyStateConflictError,
    OntologyVersionConflictError,
)
from app.features.nl2sql.ontology_sources import (
    OntologySourceStorage,
)
from app.features.nl2sql.ontology_store import (
    OntologyVersionConflict,
    canonical_json,
    physical_identity_part,
)
from app.features.nl2sql.sql_semantics import parse_oracle_sql
from app.settings import get_settings

logger = logging.getLogger(__name__)

_ONTOLOGY_BUILD_LLM_CONTEXT_MAX_CHARS = 100_000
_LLM_CONTEXT_HEADROOM_CHARS = 512
_QA_SQL_EXAMPLE_SECTION_TITLE = "## Q/A SQL 例"
_QA_SQL_PATTERN_SECTION_TITLE = "## Q/A SQL 構造パターン"
_QA_SQL_EXAMPLE_BLOCK_RE = re.compile(
    rf"^{re.escape(_QA_SQL_EXAMPLE_SECTION_TITLE)}\s*\n```jsonl?\s*\n(?P<body>.*?)\n```",
    flags=re.MULTILINE | re.DOTALL,
)
_QA_SQL_PATTERN_BLOCK_RE = re.compile(
    rf"^{re.escape(_QA_SQL_PATTERN_SECTION_TITLE)}\s*\n```jsonl?\s*\n(?P<body>.*?)\n```",
    flags=re.MULTILINE | re.DOTALL,
)
_QA_SQL_EXAMPLE_MAX_PROMPT_COUNT = 3
_QA_SQL_PATTERN_MAX_PROMPT_COUNT = 3


# --- DB schema scope / profile view スコープの解決 -------------------------------------------


@dataclass(frozen=True)
class OntologyBuildSchemaContext:
    schema_context: str
    object_count: int
    column_count: int
    schema_fingerprint: str
    warnings: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def _context_name(value: str) -> str:
    """カタログ上の owner / object / column 名を、AI 構築の schema context に載せる表記にする。

    ontology node の technical_name と同じ `physical_identity_part`。大文字化しても変わらない名前
    （`ORDERS`、`売上`）はそのまま、小文字を含む名前だけ `"Mixed_Case"` と SQL の引用表記にする。
    LLM 出力と Q/A SQL の参照は `object_match_key`（引用規則）で照合するため、大文字の同名表
    `SALES.MIXED_CASE` と取り違えない（#573）。引用が不要な名前の表記は従来と同じ値になる。
    """

    return physical_identity_part(value)


def _schema_object_kind(table: SchemaTable) -> str:
    return "view" if "view" in table.table_type.casefold() else "table"


def _schema_object_label(table: SchemaTable) -> str:
    owner = _context_name(table.owner or "APP")
    name = _context_name(table.table_name)
    return f"{owner}.{name}" if owner else name


def _catalog_object_part(value: str) -> str:
    """カタログ上の名前を Profile object と照合する token にする（引用名の大文字小文字を保つ）。"""

    try:
        return format_object_part(value)
    except ValueError:
        return value


def _resolve_catalog_object(
    raw_name: str,
    *,
    object_kind: str,
    candidates: list[SchemaTable],
) -> tuple[SchemaTable | None, str | None]:
    # Profile object は object_identity の canonical 修飾名。引用符を外して大文字化すると
    # `SALES."Mixed_Case"` が大文字の同名表 `SALES.MIXED_CASE` にも一致する（#561）。
    try:
        parts = object_name_tokens(raw_name)
    except ValueError:
        parts = []
    owner = parts[-2] if len(parts) >= 2 else ""
    object_name = parts[-1] if parts else ""
    matches = [
        table
        for table in candidates
        if _schema_object_kind(table) == object_kind
        and _catalog_object_part(table.table_name) == object_name
        and (not owner or _catalog_object_part(table.owner or "APP") == owner)
    ]
    if len(matches) > 1:
        qualified = ", ".join(sorted(_schema_object_label(table) for table in matches))
        return (
            None,
            f"「{raw_name}」は DB schema catalog 内で複数 object に一致します: {qualified}。"
            "owner 付きの object 名を Profile に設定してください。",
        )
    if not matches:
        return (
            None,
            f"「{raw_name}」を DB schema catalog の {object_kind} として解決できません。"
            "DB 構造を再取得するか、Profile の対象 object 名(owner 付き)を確認してください。",
        )
    return matches[0], None


def _selected_schema_objects(
    profile: Nl2SqlProfile,
    catalog: SchemaCatalog,
) -> tuple[list[SchemaTable], list[str], list[str]]:
    if not profile.allowed_tables and not profile.allowed_views:
        return sorted(catalog.tables, key=_schema_object_label), [], []

    selected: dict[tuple[str, str, str], SchemaTable] = {}
    warnings: list[str] = []
    errors: list[str] = []
    for raw_name, object_kind in [
        *((name, "table") for name in profile.allowed_tables),
        *((name, "view") for name in profile.allowed_views),
    ]:
        table, message = _resolve_catalog_object(
            raw_name,
            object_kind=object_kind,
            candidates=catalog.tables,
        )
        if message:
            if "複数 object" in message:
                errors.append(message)
            else:
                warnings.append(message)
            continue
        if table is None:
            continue
        key = (
            _catalog_object_part(table.owner or "APP"),
            _catalog_object_part(table.table_name),
            _schema_object_kind(table),
        )
        selected[key] = table
    return sorted(selected.values(), key=_schema_object_label), warnings, errors


def _constraint_cardinality(detail: Any, source_table: SchemaTable) -> str:
    # 制約の列はカタログ上の名前どうしで比べる（`"Amount"` と `AMOUNT` を同じ列にしない）。
    source_columns = tuple(detail.columns)
    unique_column_sets = {
        tuple(constraint.columns)
        for constraint in source_table.constraint_details
        if constraint.constraint_type in {"P", "U"}
    }
    return "one_to_one" if source_columns in unique_column_sets else "many_to_one"


def build_schema_context_from_catalog(
    profile: Nl2SqlProfile,
    catalog: SchemaCatalog,
) -> OntologyBuildSchemaContext:
    """AI 構築 input 用に、Profile scope の DB schema 情報を catalog から直接作る。"""

    selected_objects, warnings, errors = _selected_schema_objects(profile, catalog)
    selected_keys = {
        catalog_match_key(table.owner or "APP", table.table_name) for table in selected_objects
    }
    objects: list[dict[str, Any]] = []
    relationships: list[dict[str, Any]] = []
    for table in selected_objects:
        catalog_owner = table.owner or "APP"
        owner = _context_name(catalog_owner)
        object_name = _context_name(table.table_name)
        qualified_name = f"{owner}.{object_name}" if owner else object_name
        objects.append(
            {
                "object": qualified_name,
                "owner": owner,
                "object_name": object_name,
                "object_type": _schema_object_kind(table),
                "logical_name": table.logical_name,
                "comment": table.comment,
                "row_count": table.row_count,
                "columns": [
                    {
                        "column": _context_name(column.column_name),
                        "qualified_column": (
                            f"{qualified_name}.{_context_name(column.column_name)}"
                        ),
                        "data_type": column.data_type,
                        "nullable": column.nullable,
                        "ordinal": ordinal,
                        "logical_name": column.logical_name,
                        "comment": column.comment,
                    }
                    for ordinal, column in enumerate(table.columns, start=1)
                ],
                "constraints": [
                    {
                        "constraint_name": detail.constraint_name,
                        "constraint_type": detail.constraint_type,
                        "columns": [_context_name(column) for column in detail.columns],
                    }
                    for detail in table.constraint_details
                    if detail.constraint_type in {"P", "U", "C"}
                ],
            }
        )
        for detail in table.constraint_details:
            if detail.constraint_type != "R" or not detail.referenced_table:
                continue
            catalog_target_owner = detail.referenced_owner or catalog_owner
            if catalog_match_key(catalog_target_owner, detail.referenced_table) not in (
                selected_keys
            ):
                continue
            target = (
                f"{_context_name(catalog_target_owner)}.{_context_name(detail.referenced_table)}"
            )
            relationships.append(
                {
                    "id": detail.constraint_name,
                    "kind": "foreign_key",
                    "source_object": qualified_name,
                    "target_object": target,
                    "relationship_name_ja": f"{qualified_name} → {target}",
                    "description_ja": f"Oracle 外部キー {detail.constraint_name}",
                    "cardinality": _constraint_cardinality(detail, table),
                    "review_status": "approved" if detail.status == "ENABLED" else "proposed",
                    "allowed_path": True,
                    "join_conditions": [
                        {
                            "left": f"{qualified_name}.{_context_name(left)}",
                            "right": f"{target}.{_context_name(right)}",
                            "operator": "=",
                            "ordinal": ordinal,
                            "expression": (
                                f"{qualified_name}.{_context_name(left)} = "
                                f"{target}.{_context_name(right)}"
                            ),
                        }
                        for ordinal, (left, right) in enumerate(
                            zip(detail.columns, detail.referenced_columns, strict=False),
                            start=1,
                        )
                    ],
                }
            )

    for dependency in catalog.view_dependencies:
        catalog_source_owner = dependency.owner or "APP"
        catalog_target_owner = dependency.referenced_owner or catalog_source_owner
        if catalog_match_key(catalog_source_owner, dependency.view_name) not in selected_keys:
            continue
        if catalog_match_key(catalog_target_owner, dependency.referenced_name) not in selected_keys:
            continue
        source = f"{_context_name(catalog_source_owner)}.{_context_name(dependency.view_name)}"
        target = (
            f"{_context_name(catalog_target_owner)}.{_context_name(dependency.referenced_name)}"
        )
        relationships.append(
            {
                "id": f"view_dependency:{source}:{target}",
                "kind": "view_dependency",
                "source_object": source,
                "target_object": target,
                "relationship_name_ja": "参照",
                "description_ja": "Oracle ビュー依存関係",
                "cardinality": "unknown",
                "review_status": "approved",
                "allowed_path": True,
                "join_conditions": [],
            }
        )

    schema_context = json.dumps(
        {
            "profile": {"id": profile.id, "name": profile.name},
            "objects": sorted(objects, key=lambda item: str(item["object"])),
            "relationships": sorted(
                relationships,
                key=lambda item: (
                    str(item["kind"]),
                    str(item["source_object"]),
                    str(item["target_object"]),
                    str(item["id"]),
                ),
            ),
            "warnings": warnings,
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    return OntologyBuildSchemaContext(
        schema_context=schema_context,
        object_count=len(objects),
        column_count=sum(len(item["columns"]) for item in objects),
        schema_fingerprint=hashlib.sha256(
            json.dumps(
                {"objects": objects, "relationships": relationships},
                ensure_ascii=False,
                sort_keys=True,
            ).encode("utf-8")
        ).hexdigest(),
        warnings=warnings,
        errors=errors,
    )


# --- Markdown output --------------------------------------------------------------------------


def _markdown_json_payloads(markdown: str, block_pattern: re.Pattern[str]) -> list[object]:
    payloads: list[object] = []
    for match in block_pattern.finditer(markdown):
        body = match.group("body").strip()
        if not body:
            continue
        if body.startswith("["):
            try:
                loaded = json.loads(body)
            except json.JSONDecodeError:
                continue
            if isinstance(loaded, list):
                payloads.extend(loaded)
            continue
        for line in body.splitlines():
            cleaned = line.strip()
            if not cleaned:
                continue
            try:
                payloads.append(json.loads(cleaned))
            except json.JSONDecodeError:
                continue
    return payloads


def _qa_pair_from_markdown_payload(payload: object) -> QaPair | None:
    if not isinstance(payload, Mapping):
        return None
    question = str(payload.get("question") or "").strip()
    sql = str(payload.get("sql") or "").strip()
    note_ja = str(payload.get("note_ja") or "").strip()
    if not question or not sql:
        return None
    if sql.split(None, 1)[0].upper() not in {"SELECT", "WITH"}:
        return None
    return QaPair(question=question, sql=sql, note_ja=note_ja)


def qa_sql_examples_from_markdown(markdown: str) -> list[QaPair]:
    """Published Markdown に保存された Q/A SQL 例を、指示ではなくデータとして復元する。"""

    examples: list[QaPair] = []
    seen: set[tuple[str, str]] = set()
    for payload in _markdown_json_payloads(markdown, _QA_SQL_EXAMPLE_BLOCK_RE):
        pair = _qa_pair_from_markdown_payload(payload)
        if pair is None:
            continue
        key = (pair.question, pair.sql)
        if key in seen:
            continue
        seen.add(key)
        examples.append(pair)
    return examples


def _normalize_question_for_example_match(value: str) -> str:
    return "".join(character.lower() for character in value if not character.isspace())


def _question_ngrams(value: str) -> set[str]:
    normalized = _normalize_question_for_example_match(value)
    if not normalized:
        return set()
    if len(normalized) == 1:
        return {normalized}
    return {normalized[index : index + 2] for index in range(len(normalized) - 1)}


def _question_example_score(question: str, example_question: str) -> float:
    left = _normalize_question_for_example_match(question)
    right = _normalize_question_for_example_match(example_question)
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    if left in right or right in left:
        return 0.92
    left_terms = _question_ngrams(left)
    right_terms = _question_ngrams(right)
    if not left_terms or not right_terms:
        return 0.0
    return len(left_terms & right_terms) / len(left_terms | right_terms)


def select_qa_sql_examples_from_markdown(
    markdown: str,
    question: str,
    *,
    limit: int = _QA_SQL_EXAMPLE_MAX_PROMPT_COUNT,
    min_score: float = 0.2,
) -> list[QaPair]:
    """現在の質問に近い Q/A SQL 例だけを SQL 生成 context 用に選ぶ。"""

    ranked: list[tuple[float, int, QaPair]] = []
    for index, pair in enumerate(qa_sql_examples_from_markdown(markdown)):
        score = _question_example_score(question, pair.question)
        if score >= min_score:
            ranked.append((score, index, pair))
    ranked.sort(key=lambda item: (-item[0], item[1]))
    return [pair for _score, _index, pair in ranked[: max(0, limit)]]


def _unique_values(values: Sequence[str], *, limit: int) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        cleaned = " ".join(str(value or "").split())
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        result.append(cleaned)
        if len(result) >= limit:
            break
    return result


def _qa_sql_pattern_id(pattern: Mapping[str, Any]) -> str:
    payload = {key: value for key, value in pattern.items() if key != "pattern_id"}
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)
    return f"qa_pattern_{hashlib.sha256(canonical.encode('utf-8')).hexdigest()[:12]}"


def _format_pattern_values(values: object, *, limit: int = 5) -> str:
    if not isinstance(values, Sequence) or isinstance(values, str):
        return ""
    cleaned = _unique_values([str(value) for value in values], limit=limit)
    return ", ".join(cleaned)


def _qa_sql_generation_rules_from_pattern(pattern: Mapping[str, Any]) -> list[str]:
    rules: list[str] = []
    tables = _format_pattern_values(pattern.get("physical_tables"))
    if tables:
        rules.append(f"使用表候補は {tables} を優先して確認する。")
    joins = _format_pattern_values(pattern.get("join_conditions"), limit=8)
    if joins:
        rules.append(f"JOIN 条件候補は {joins} を再利用候補として確認する。")
    filters = _format_pattern_values(pattern.get("filters"), limit=8)
    if filters:
        rules.append(f"WHERE/HAVING 条件候補は {filters} を業務制約として確認する。")
    aggregates = _format_pattern_values(pattern.get("aggregates"))
    if aggregates:
        rules.append(f"集計式候補は {aggregates} を同じ業務意図の算出式として確認する。")
    group_by = _format_pattern_values(pattern.get("group_by"))
    if group_by:
        rules.append(f"集計粒度候補は {group_by} を優先して確認する。")
    order_by = _format_pattern_values(pattern.get("order_by"))
    if order_by:
        rules.append(f"並び順候補は {order_by} を必要に応じて再利用する。")
    ctes = _format_pattern_values(pattern.get("cte_names"))
    if ctes:
        rules.append(f"CTE 構造を使う場合は {ctes} を中間集合の役割候補として扱う。")
    set_operations = _format_pattern_values(pattern.get("set_operations"))
    if set_operations:
        rules.append(f"集合演算候補は {set_operations} を同種の比較・統合要件で確認する。")
    if not rules and pattern.get("parse_complete") is False:
        rules.append("Q/A 由来 SQL の構造解析が不完全なため、公開済みオントロジーを優先する。")
    return rules


def _qa_order_expression(expression: str, direction: str) -> str:
    """ORDER BY の向きと NULLS 指定を AST から一度だけ組み立てる。"""
    parsed = parse_one(f"SELECT 1 ORDER BY {expression}", read="oracle")
    ordered = parsed.args["order"].expressions[0]
    text = f"{ordered.this.sql(dialect='oracle')} {direction}"
    if "nulls_first" in ordered.args:
        # Oracle の既定と違う NULLS 指定だけ残す。
        first = ordered.args["nulls_first"]
        if first != (direction == "desc"):
            text += " NULLS FIRST" if first else " NULLS LAST"
    return text


def _qa_sql_pattern_from_pair(pair: QaPair) -> dict[str, Any]:
    try:
        analysis = parse_oracle_sql(
            pair.sql,
            intent_version=1,
            ontology_revision_id="qa_sql_pattern",
        )
    except Exception as exc:
        pattern = {
            "source_role": "qa_sql_structure",
            "parse_complete": False,
            "warnings_ja": [f"SQL 構造を解析できませんでした: {type(exc).__name__}"],
        }
        pattern["generation_rules_ja"] = _qa_sql_generation_rules_from_pattern(pattern)
        pattern["pattern_id"] = _qa_sql_pattern_id(pattern)
        return pattern
    graph = analysis.graph
    if graph is None:
        pattern = {
            "source_role": "qa_sql_structure",
            "parse_complete": False,
            "warnings_ja": [finding.message_ja for finding in analysis.validation.findings[:5]],
        }
        pattern["generation_rules_ja"] = _qa_sql_generation_rules_from_pattern(pattern)
        pattern["pattern_id"] = _qa_sql_pattern_id(pattern)
        return pattern
    pattern = {
        "source_role": "qa_sql_structure",
        "parse_complete": True,
        "statement_type": graph.statement_type,
        "physical_tables": _unique_values(
            [
                table.qualified_name or table.name
                for table in graph.tables
                if not table.is_cte and (table.qualified_name or table.name)
            ],
            limit=20,
        ),
        "cte_names": _unique_values([cte.name for cte in graph.ctes], limit=20),
        "set_operations": _unique_values(
            [operation.operator for operation in graph.set_operations],
            limit=20,
        ),
        "join_conditions": _unique_values(
            [join.condition_sql for join in graph.joins if join.condition_sql],
            limit=40,
        ),
        "filters": _unique_values(
            [predicate.expression_sql for predicate in [*graph.filters, *graph.having]],
            limit=40,
        ),
        "projections": _unique_values(
            [projection.expression_sql for projection in graph.projections],
            limit=40,
        ),
        "aggregates": _unique_values(
            [aggregate.expression_sql for aggregate in graph.aggregates],
            limit=20,
        ),
        "group_by": _unique_values([group.expression_sql for group in graph.groups], limit=20),
        "order_by": _unique_values(
            [_qa_order_expression(order.expression_sql, order.direction) for order in graph.orders],
            limit=20,
        ),
    }
    pattern["generation_rules_ja"] = _qa_sql_generation_rules_from_pattern(pattern)
    pattern["pattern_id"] = _qa_sql_pattern_id(pattern)
    return pattern


def qa_sql_patterns_from_pairs(
    pairs: Sequence[QaPair],
    *,
    limit: int = _QA_SQL_PATTERN_MAX_PROMPT_COUNT,
) -> list[dict[str, Any]]:
    max_patterns = max(0, limit)
    if max_patterns == 0:
        return []
    patterns: list[dict[str, Any]] = []
    seen: set[str] = set()
    for pair in pairs:
        pattern = _qa_sql_pattern_from_pair(pair)
        pattern_id = str(pattern.get("pattern_id") or "")
        if pattern_id and pattern_id in seen:
            continue
        if pattern_id:
            seen.add(pattern_id)
        patterns.append(pattern)
        if len(patterns) >= max_patterns:
            break
    return patterns


def _qa_sql_pattern_from_markdown_payload(payload: object) -> dict[str, Any] | None:
    if not isinstance(payload, Mapping):
        return None
    pattern: dict[str, Any] = {}
    for key in (
        "pattern_id",
        "source_role",
        "parse_complete",
        "statement_type",
    ):
        if key in payload:
            pattern[key] = payload[key]
    for key in (
        "physical_tables",
        "cte_names",
        "set_operations",
        "join_conditions",
        "filters",
        "projections",
        "aggregates",
        "group_by",
        "order_by",
        "generation_rules_ja",
        "warnings_ja",
    ):
        values = payload.get(key)
        if not isinstance(values, Sequence) or isinstance(values, str):
            continue
        cleaned = _unique_values([str(value) for value in values], limit=40)
        if cleaned:
            pattern[key] = cleaned
    useful_keys = set(pattern) - {"pattern_id", "source_role", "parse_complete", "statement_type"}
    if not useful_keys:
        return None
    pattern.pop("question", None)
    if "generation_rules_ja" not in pattern:
        pattern["generation_rules_ja"] = _qa_sql_generation_rules_from_pattern(pattern)
    if "pattern_id" not in pattern:
        pattern["pattern_id"] = _qa_sql_pattern_id(pattern)
    return pattern


def qa_sql_patterns_from_markdown(
    markdown: str,
    *,
    limit: int = _QA_SQL_PATTERN_MAX_PROMPT_COUNT,
) -> list[dict[str, Any]]:
    max_patterns = max(0, limit)
    if max_patterns == 0:
        return []
    patterns: list[dict[str, Any]] = []
    seen: set[str] = set()
    for payload in _markdown_json_payloads(markdown, _QA_SQL_PATTERN_BLOCK_RE):
        pattern = _qa_sql_pattern_from_markdown_payload(payload)
        if pattern is None:
            continue
        pattern_id = str(pattern.get("pattern_id") or "")
        if pattern_id and pattern_id in seen:
            continue
        if pattern_id:
            seen.add(pattern_id)
        patterns.append(pattern)
        if len(patterns) >= max_patterns:
            break
    return patterns


# --- LLM 呼び出し -----------------------------------------------------------------------------


def _extraction_batch_max_chars() -> int:
    """1 回の抽出呼び出しに載せる資料本文の上限。チャンクが大きいほど抽出漏れが
    増える(GraphRAG の知見)ため、入力上限とは別に本文量を絞る。"""

    return max(1000, int(get_settings().nl2sql_ontology_extraction_batch_max_chars))


# --- job service ------------------------------------------------------------------------------

_STEP_LABELS_JA: dict[OntologyBuildStepName, str] = {
    OntologyBuildStepName.SOURCE_EXTRACTION: "資料の抽出",
    OntologyBuildStepName.SCHEMA_CONTEXT: "スキーマ情報の準備",
    OntologyBuildStepName.SCHEMA_NAMING: "スキーマからの概念抽出",
    OntologyBuildStepName.QA_EXTRACTION: "Q/A からの抽出",
    OntologyBuildStepName.TEXT_EXTRACTION: "業務説明からの抽出",
    OntologyBuildStepName.PROPOSAL_REGISTRATION: "Markdown 下書き生成",
}
_MAX_JOB_EVENTS = 100
# 定義のフェーズのうち、アクティビティのイベントに付けられるもの(名前 → OntologyBuildPhase)。
# cast を使わずに Literal へ写す(mypy の版で `in` による絞り込みの有無が違っても通るように。#1661)。
_EVENT_PHASE_BY_NAME: dict[str, OntologyBuildPhase] = {
    name: name for name in get_args(OntologyBuildPhase)
}


def _running_event_phase(phases: Sequence[DefinitionPhase]) -> OntologyBuildPhase | None:
    """最後に実行中になった定義のフェーズを、イベントに付けられるときだけ返す。"""

    active = next((p for p in reversed(phases) if p.status == "running"), None)
    return _EVENT_PHASE_BY_NAME.get(active.name) if active else None


# 完了(succeeded/failed/cancelled)job の in-memory 保持上限。超過分は start 時に古い順へ破棄する
_MAX_FINISHED_JOBS = 20
_TERMINAL_STATUSES = {
    OntologyBuildStatus.SUCCEEDED,
    OntologyBuildStatus.SUCCEEDED_WITH_WARNINGS,
    OntologyBuildStatus.FAILED,
    OntologyBuildStatus.CANCELLED,
}
_PROFILE_ACTIVE_LOCK_OPERATION = "build_ontology_profile_active"
_PROFILE_ACTIVE_LOCK_STALE_SECONDS = 300.0
_TERMINAL_STEP_STATUSES = {
    OntologyBuildStepStatus.SUCCEEDED,
    OntologyBuildStepStatus.FAILED,
    OntologyBuildStepStatus.SKIPPED,
}


_REBUILD_MESSAGE = (
    "旧方式の構築は終了しました。業務プロファイルを選び、構築を新しく実行してください。"
)


class UnsupportedOntologyBuildSource(ValueError):
    """選択された構築方式で扱えない資料。"""


class OntologyBuildExecutionLost(RuntimeError):
    """失効した実行が新しい状態・成果物を更新するのを止める。"""


class OntologySourceDocumentGone(RuntimeError):
    """構築 job が参照する保存済み資料が、実行中に削除されていた。"""

    def __init__(self, source_document_id: str) -> None:
        super().__init__("保存済みファイルが削除されたため、この資料は利用しません。")
        self.source_document_id = source_document_id


def inprocess_worker_thread_name(job_id: str) -> str:
    """local（inprocess）の構築を実行する thread の名前。"""

    return f"{job_id}-worker"


class OntologyBuildService:
    """永続 job。local は thread、production は独立 worker から同じ run を呼ぶ。"""

    def __init__(
        self,
        runtime: Any,
        *,
        source_storage: OntologySourceStorage | None = None,
    ) -> None:
        self._runtime = runtime
        self._source_storage = source_storage or OntologySourceStorage()
        self._jobs: dict[str, OntologyBuildJob] = {}
        self._inputs: dict[str, dict[str, Any]] = {}
        # store から復元した job と、このプロセスが実行している job を区別する。
        self._inprocess_jobs: set[str] = set()
        self._execution_ids: dict[str, str] = {}
        # _persist_job の read-modify-write を直列化する(worker thread と API thread の競合防止)
        self._persist_lock = threading.RLock()
        self._lock = threading.Lock()
        # 実行中の job の LLM の呼び出しの実行器（#2004。job の中で上限・待ちを共有する）。

    def start(
        self,
        profile_id: str,
        *,
        business_text: str = "",
        qa_pairs: list[QaPair] | None = None,
        run_schema_naming: bool = True,
        run_qa_extraction: bool = True,
        run_text_extraction: bool = True,
        initial_warnings: list[str] | None = None,
        source_documents: list[OntologySourceDocument] | None = None,
        idempotency_key: str | None = None,
    ) -> OntologyBuildJob:
        # 未知 profile を非同期 error に隠さない。重いオントロジー同期は worker 側の
        # 「スキーマ情報の準備」ステップで行い、POST は即時に job を返す。
        from .ontology_semantic_build import require_management_scope

        require_management_scope(self._runtime, profile_id)
        from app.security.request_actor import current_actor_user_uuid

        pairs = qa_pairs or []
        sources = source_documents or []
        request_hash = hashlib.sha256(
            canonical_json(
                {
                    "profile_id": profile_id,
                    "business_text": business_text,
                    "qa_pairs": pairs,
                    "source_sha256": [source.sha256 for source in sources],
                    "source_roles": [source.source_role.value for source in sources],
                    "run_schema_naming": run_schema_naming,
                    "run_qa_extraction": run_qa_extraction,
                    "run_text_extraction": run_text_extraction,
                }
            ).encode("utf-8")
        ).hexdigest()
        if idempotency_key:
            existing = self._runtime.store.get_idempotency("build_ontology", idempotency_key)
            if existing is not None:
                if existing.get("request_hash") != request_hash:
                    raise OntologyVersionConflictError(
                        "IDEMPOTENCY_KEY_REUSED",
                        "同じ Idempotency-Key が別の構築リクエストに使用されています。",
                    )
                restored = self.get(str(existing.get("resource_id") or ""))
                if restored is not None:
                    return restored
        if any(s.source_role.value != "qa" for s in sources):
            raise UnsupportedOntologyBuildSource("構築には Q/A ファイルだけを添付できます。")
        steps: list[OntologyBuildStep] = []
        if sources:
            steps.append(OntologyBuildStep(name=OntologyBuildStepName.SOURCE_EXTRACTION))
        steps.append(OntologyBuildStep(name=OntologyBuildStepName.SCHEMA_CONTEXT))
        if run_schema_naming:
            steps.append(OntologyBuildStep(name=OntologyBuildStepName.SCHEMA_NAMING))
        if run_qa_extraction and (pairs or sources):
            steps.append(OntologyBuildStep(name=OntologyBuildStepName.QA_EXTRACTION))
        if run_text_extraction and (business_text.strip() or sources):
            steps.append(OntologyBuildStep(name=OntologyBuildStepName.TEXT_EXTRACTION))
        steps.append(OntologyBuildStep(name=OntologyBuildStepName.PROPOSAL_REGISTRATION))
        job = OntologyBuildJob(
            id=f"ontology_build_management_{uuid4().hex}",
            profile_id=profile_id,
            steps=steps,
            definition_phases=[DefinitionPhase(name=name) for name in get_args(OntologyBuildPhase)],
            profile_fingerprint=definition_fingerprint(
                self._runtime._strict_profile(profile_id).model_dump(mode="json")
            ),
            # POST 応答に最初のフィードバックを含める(worker 開始を待たない)
            events=[
                OntologyBuildEvent(
                    message_ja="構築リクエストを受け付けました。処理を開始します。", phase="prepare"
                )
            ],
            warnings_ja=list(initial_warnings or []),
            source_document_ids=[source.id for source in sources],
            sources=[
                OntologySourceProgress(
                    source_document_id=source.id,
                    filename=source.filename,
                    status=source.status,
                )
                for source in sources
            ],
        )
        self._acquire_profile_job_lock(profile_id, job.id)
        try:
            for source in sources:
                self._save_source_document(source)
            with self._lock:
                self._prune_finished_jobs_locked()
                self._jobs[job.id] = job
                self._inputs[job.id] = {
                    "business_text": business_text,
                    "qa_pairs": [pair.model_dump(mode="json") for pair in pairs],
                    # retry がステップ構成を忠実に再現できるようトグルも永続化する
                    "run_schema_naming": run_schema_naming,
                    "run_qa_extraction": run_qa_extraction,
                    "run_text_extraction": run_text_extraction,
                    "semantic_actor": current_actor_user_uuid(),
                    "build_mode": "auto",
                }
            self._persist_job(job)
            if idempotency_key:
                self._runtime.store.save_idempotency(
                    {
                        "operation": "build_ontology",
                        "idempotency_key": idempotency_key,
                        "request_hash": request_hash,
                        "resource_id": job.id,
                        "status": "accepted",
                    }
                )
            if get_settings().nl2sql_ontology_worker_mode == "inprocess":
                with self._lock:
                    self._inprocess_jobs.add(job.id)
                # 名前で実行 thread を特定できるようにする（heartbeat と同じ形。テストは
                # この thread の終了を待って結果を読む。#1914）。
                thread = threading.Thread(
                    target=self._run_inprocess,
                    args=(job.id, business_text, pairs),
                    daemon=True,
                    name=inprocess_worker_thread_name(job.id),
                )
                thread.start()
            return job.model_copy(deep=True)
        except Exception:
            with self._lock:
                self._inprocess_jobs.discard(job.id)
            self._release_profile_job_lock(profile_id, job.id)
            raise

    def _run_inprocess(self, job_id: str, business_text: str, qa_pairs: list[QaPair]) -> None:
        try:
            self._run_safely(job_id, business_text, qa_pairs)
        finally:
            with self._lock:
                self._inprocess_jobs.discard(job_id)

    def _recover_document(self, document: dict[str, Any] | None) -> dict[str, Any] | None:
        """heartbeat が消えた実行を読み取り時に終了させる。LLM は再送しない。"""
        for attempt in range(3):
            job = self._job_from_document(document)
            if not document or not job or job.status in _TERMINAL_STATUSES:
                return document
            settings = get_settings()
            deadline = document.get("deadline_at")
            expires = (
                datetime.fromisoformat(str(deadline))
                if deadline
                else job.created_at
                + timedelta(seconds=settings.nl2sql_ontology_build_timeout_seconds)
            )
            if expires.tzinfo is None:
                expires = expires.replace(tzinfo=UTC)
            last_seen = max(
                value if value.tzinfo else value.replace(tzinfo=UTC)
                for value in (
                    job.created_at,
                    job.started_at or job.created_at,
                    *(event.at for event in job.events),
                )
            )
            heartbeat = document.get("heartbeat_at")
            if heartbeat:
                last_seen = datetime.fromisoformat(str(heartbeat))
            if last_seen.tzinfo is None:
                last_seen = last_seen.replace(tzinfo=UTC)
            timed_out = utc_now() >= expires
            lost = (
                job.status != OntologyBuildStatus.QUEUED
                or document.get("dispatch_mode", settings.nl2sql_ontology_worker_mode)
                == "inprocess"
            ) and (
                (utc_now() - last_seen).total_seconds()
                >= settings.nl2sql_ontology_build_lease_seconds
            )
            if not timed_out and not lost:
                return document
            code = "ONTOLOGY_BUILD_TIMEOUT" if timed_out else "ONTOLOGY_BUILD_WORKER_LOST"
            message = (
                "構築の実行期限を超えました。"
                if timed_out
                else "構築処理の実行プロセスとの接続が失われました。"
            ) + "保存済み入力と抽出結果を使って再実行してください。"
            try:
                self._save_cancelled(document, job, message, code=code)
                logger.warning(
                    message,
                    extra={"job_id": job.id, "profile_id": job.profile_id, "error_code": code},
                )
                return cast(dict[str, Any] | None, self._runtime.store.get_job(job.id))
            except OntologyVersionConflict:
                document = self._runtime.store.get_job(job.id)
                if attempt == 2:
                    raise
        return document

    def _claim_execution(self, job_id: str) -> str | None:
        document = self._recover_document(self._runtime.store.get_job(job_id))
        job = self._job_from_document(document)
        if not document or not job or job.status != OntologyBuildStatus.QUEUED:
            return None
        token = uuid4().hex
        job.status = OntologyBuildStatus.RUNNING
        job.started_at = utc_now()
        try:
            self._runtime.store.save_job(
                {
                    **document,
                    "status": "running",
                    "payload": job.model_dump(mode="json"),
                    "execution_id": token,
                    "heartbeat_at": utc_now().isoformat(),
                    "claimed_by": token,
                    "claimed_at": time.time(),
                },
                expected_etag=document["etag"],
            )
        except OntologyVersionConflict:
            return None
        with self._lock:
            self._execution_ids[job_id] = token
            self._jobs[job_id] = job
        return token

    def _heartbeat(self, job_id: str, token: str) -> bool:
        for _ in range(3):
            document = self._recover_document(self._runtime.store.get_job(job_id))
            if (
                not document
                or document.get("execution_id") != token
                or document["status"] != "running"
            ):
                return False
            try:
                self._runtime.store.save_job(
                    {**document, "heartbeat_at": utc_now().isoformat(), "claimed_at": time.time()},
                    expected_etag=document["etag"],
                )
                return True
            except OntologyVersionConflict:
                continue
        return True

    def _assert_execution(self, job_id: str) -> None:
        document = self._recover_document(self._runtime.store.get_job(job_id))
        with self._lock:
            token = self._execution_ids.get(job_id)
        if (
            not document
            or document["status"] == "cancelled"
            or (document.get("execution_id") and document.get("execution_id") != token)
        ):
            raise OntologyBuildExecutionLost(job_id)

    def shutdown(self) -> None:
        """再ロードで消える自プロセスの daemon job を永続的に中断する。"""

        with self._lock:
            job_ids = tuple(self._inprocess_jobs)
        for job_id in job_ids:
            for attempt in range(3):
                try:
                    document = self._runtime.store.get_document("jobs", {"job_id": job_id})
                    job = self._job_from_document(document)
                    if document is None or job is None or job.status in _TERMINAL_STATUSES:
                        break
                    self._save_cancelled(
                        document,
                        job,
                        "バックエンドの停止・再起動により構築を中断しました。再実行してください。",
                        code="ONTOLOGY_BUILD_PROCESS_STOPPED",
                    )
                    logger.warning(
                        "バックエンドの停止・再起動によりオントロジー構築を中断しました。"
                        "保存済み入力から再実行してください。",
                        extra={"event": "ontology_build_process_stopped", "job_id": job_id},
                    )
                    break
                except OntologyVersionConflict:
                    if attempt < 2:
                        continue
                    logger.exception(
                        "ontology_build_shutdown_state_conflict", extra={"job_id": job_id}
                    )
                except Exception:
                    logger.exception("ontology_build_shutdown_failed", extra={"job_id": job_id})
                    break

    def peek(self, job_id: str) -> OntologyBuildJob | None:
        """scope 認可前は復旧の書き込みを行わない。"""
        return self._job_from_document(self._runtime.store.get_job(job_id))

    def get(self, job_id: str) -> OntologyBuildJob | None:
        document = self._recover_document(self._runtime.store.get_job(job_id))
        stored = self._job_from_document(document)
        if stored and stored.status in _TERMINAL_STATUSES:
            with self._lock:
                self._jobs[job_id] = stored
            return self._normalize_job_for_response(stored)
        # 自プロセスの実行 thread だけは保存前の進捗を返す。再ロード後に復元した
        # job と external job は store が正(独立 worker の復旧結果も反映する)。
        with self._lock:
            owns_execution = job_id in self._inprocess_jobs
        if not owns_execution or get_settings().nl2sql_ontology_worker_mode == "external":
            restored = self._restore_from_store(job_id)
            if restored is not None:
                return self._normalize_job_for_response(restored)
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                # 終端は永続化後に返す。未保存の failed を見て直ちに retry する競合を防ぐ。
                if job.status in _TERMINAL_STATUSES and stored is not None:
                    return self._normalize_job_for_response(stored)
                return self._normalize_job_for_response(job)
        restored = self._restore_from_store(job_id)
        return self._normalize_job_for_response(restored) if restored is not None else None

    def _restore_from_store(self, job_id: str) -> OntologyBuildJob | None:
        """store の job を in-memory キャッシュへ再水和して返す(未登録は None)。"""

        document = self._runtime.store.get_document("jobs", {"job_id": job_id})
        if document is None or document.get("job_type") != "build":
            return None
        restored = OntologyBuildJob.model_validate(document["payload"])
        with self._lock:
            self._jobs[job_id] = restored
            input_payload = document.get("input_payload")
            if isinstance(input_payload, dict):
                self._inputs[job_id] = dict(input_payload)
        return restored

    def run_persisted(self, job_id: str) -> OntologyBuildJob:
        """独立 worker から、Oracle に保存した入力だけで job を再開する。"""

        job = self.get(job_id)
        if job is None:
            raise RuntimeError("Ontology build job が見つかりません。")
        with self._lock:
            payload = dict(self._inputs.get(job_id, {}))
        if not payload:
            document = self._runtime.store.get_document("jobs", {"job_id": job_id})
            raw_payload = document.get("input_payload") if document is not None else None
            payload = dict(raw_payload) if isinstance(raw_payload, dict) else {}
        business_text = str(payload.get("business_text") or "")
        qa_pairs = [QaPair.model_validate(item) for item in payload.get("qa_pairs", [])]
        self._run_safely(job_id, business_text, qa_pairs)
        result = self.get(job_id)
        if result is None:
            raise RuntimeError("Ontology build job の実行結果を取得できません。")
        return result

    def purge_profile_source_documents(self, profile_id: str) -> int:
        """Profile 削除時に source_documents 行とアップロード実体を削除する(残置リーク防止)。"""

        documents = self._runtime.store.list_documents(
            "source_documents", {"profile_id": profile_id}
        )
        for document in documents:
            try:
                source = OntologySourceDocument.model_validate(document["payload"])
                self._source_storage.delete(source)
            except Exception:
                # 実体削除の失敗で行削除・Profile 削除全体を止めない(cleanup は best-effort)
                logger.warning(
                    "ontology_source_blob_cleanup_failed",
                    exc_info=True,
                    extra={"profile_id": profile_id},
                )
        return int(
            self._runtime.store.delete_documents("source_documents", {"profile_id": profile_id})
        )

    def discard_source_documents(self, sources: Sequence[OntologySourceDocument]) -> int:
        """Job 投入失敗時に、今回保存した source_documents だけを best-effort で破棄する。"""

        deleted_rows = 0
        for source in sources:
            try:
                self._source_storage.delete(source)
            except Exception:
                logger.warning(
                    "ontology_source_blob_cleanup_failed",
                    exc_info=True,
                    extra={
                        "profile_id": source.profile_id,
                        "source_document_id": source.id,
                    },
                )
            try:
                deleted_rows += int(
                    self._runtime.store.delete_documents(
                        "source_documents",
                        {"source_document_id": source.id},
                    )
                )
            except Exception:
                logger.warning(
                    "ontology_source_row_cleanup_failed",
                    exc_info=True,
                    extra={
                        "profile_id": source.profile_id,
                        "source_document_id": source.id,
                    },
                )
        return deleted_rows

    def delete_profile_source_document(
        self,
        profile_id: str,
        source_document_id: str,
    ) -> OntologySourceDocument:
        """利用者操作で profile 配下の保存済み構築資料を 1 件削除する。"""

        document = self._runtime.store.get_document(
            "source_documents", {"source_document_id": source_document_id}
        )
        if document is None:
            raise OntologyNotFoundError(
                "ONTOLOGY_SOURCE_DOCUMENT_NOT_FOUND",
                "保存済みファイルが見つかりません。表示を更新して対象を確認してください。",
            )
        try:
            source = OntologySourceDocument.model_validate(document["payload"])
        except Exception as exc:
            raise OntologyStateConflictError(
                "ONTOLOGY_SOURCE_DOCUMENT_INVALID",
                "保存済みファイルの保存データを読み取れません。表示を更新して対象を確認してください。",
            ) from exc
        if source.profile_id != profile_id or document.get("profile_id") != profile_id:
            raise OntologyNotFoundError(
                "ONTOLOGY_SOURCE_DOCUMENT_NOT_FOUND",
                "保存済みファイルが見つかりません。表示を更新して対象を確認してください。",
            )

        try:
            self._source_storage.delete(source)
        except Exception:
            logger.warning(
                "ontology_source_blob_cleanup_failed",
                exc_info=True,
                extra={
                    "profile_id": profile_id,
                    "source_document_id": source_document_id,
                },
            )
        deleted_rows = self._runtime.store.delete_documents(
            "source_documents",
            {
                "source_document_id": source_document_id,
                "profile_id": profile_id,
            },
        )
        if deleted_rows < 1:
            raise OntologyNotFoundError(
                "ONTOLOGY_SOURCE_DOCUMENT_NOT_FOUND",
                "保存済みファイルが見つかりません。表示を更新して対象を確認してください。",
            )
        return source

    def cancel_profile_jobs(self, profile_id: str) -> int:
        """削除対象 Profile の queued/running build を永続的に取消す。"""

        cancelled = 0
        documents = self._runtime.store.list_documents("jobs", {"profile_id": profile_id})
        for listed in documents:
            if listed.get("job_type") != "build":
                continue
            job_id = str(listed.get("job_id") or listed["payload"].get("id") or "")
            document: dict[str, Any] | None = listed
            # 実行中 job の進捗書込と ETag が競合しても、cancel() と同様に再読して再判定する
            for attempt in range(3):
                if document is None:
                    break
                job = OntologyBuildJob.model_validate(document["payload"])
                if job.status in _TERMINAL_STATUSES:
                    break
                try:
                    self._save_cancelled(
                        document, job, "業務 Profile が削除されたため構築を中止しました。"
                    )
                    cancelled += 1
                    break
                except Exception:
                    if attempt == 2:
                        raise
                    logger.info("ontology_build_profile_cancel_conflict job_id=%s", job_id)
                    document = self._runtime.store.get_document("jobs", {"job_id": job_id})
        return cancelled

    def _save_cancelled(
        self,
        document: dict[str, Any],
        job: OntologyBuildJob,
        message_ja: str,
        *,
        code: str = "",
    ) -> None:
        """job を CANCELLED として ETag 付きで保存し、in-memory も同期する。"""

        now = utc_now()
        job.status = OntologyBuildStatus.CANCELLED
        job.error_message_ja = message_ja
        job.finished_at = now
        if code:
            job.error_code = code
        for phase in job.definition_phases:
            if phase.status in {"pending", "running"}:
                phase.status = "skipped"
                phase.finished_at = now.isoformat()
        for step in job.steps:
            if step.status in {
                OntologyBuildStepStatus.PENDING,
                OntologyBuildStepStatus.RUNNING,
            }:
                step.status = OntologyBuildStepStatus.SKIPPED
                step.finished_at = now
        job.events.append(OntologyBuildEvent(at=now, message_ja=message_ja, code=code))
        del job.events[:-_MAX_JOB_EVENTS]
        self._runtime.store.save_document(
            "jobs",
            {
                **{
                    key: value
                    for key, value in document.items()
                    if key not in {"etag", "created_at", "updated_at"}
                },
                "status": OntologyBuildStatus.CANCELLED.value,
                "payload": job.model_dump(mode="json"),
            },
            expected_etag=str(document["etag"]),
        )
        self._release_profile_job_lock(job.profile_id, job.id)
        with self._lock:
            self._jobs[job.id] = job.model_copy(deep=True)

    def list_profile_jobs(self, profile_id: str, *, limit: int = 5) -> list[OntologyBuildJob]:
        """profile の build job を新しい順に返す(store が正、リロード復旧/履歴用)。"""

        documents = self._runtime.store.list_documents("jobs", {"profile_id": profile_id})
        jobs = [
            job
            for document in documents
            if document.get("job_type") == "build"
            if (job := self._job_from_document(self._recover_document(document))) is not None
        ]
        jobs.sort(key=lambda job: (job.created_at, job.id), reverse=True)
        return [self._normalize_job_for_response(job) for job in jobs[: max(1, limit)]]

    def list_profile_source_documents(
        self, profile_id: str, *, limit: int = 20
    ) -> list[OntologySourceDocument]:
        """profile に保存済みの Ontology 構築資料を新しい順に返す。"""

        documents = self._runtime.store.list_documents(
            "source_documents", {"profile_id": profile_id}
        )
        sources: list[OntologySourceDocument] = []
        for document in documents:
            try:
                source = OntologySourceDocument.model_validate(document["payload"])
                if source.profile_id != profile_id:
                    logger.warning(
                        "ontology_source_document_profile_mismatch",
                        extra={
                            "profile_id": profile_id,
                            "source_document_id": source.id,
                            "source_profile_id": source.profile_id,
                        },
                    )
                    continue
                sources.append(source)
            except Exception:
                logger.warning(
                    "ontology_source_document_decode_failed",
                    exc_info=True,
                    extra={"profile_id": profile_id},
                )
        sources.sort(key=lambda source: (source.created_at, source.id), reverse=True)
        return sources[: max(1, limit)]

    def cancel(self, job_id: str) -> OntologyBuildJob:
        """ユーザー起点の単一 job キャンセル。

        queued/running → CANCELLED(実行ループは既存の cancelled チェックで停止)。
        CANCELLED → no-op 成功。SUCCEEDED/FAILED → 409。
        """

        for _attempt in range(3):
            document = self._runtime.store.get_document("jobs", {"job_id": job_id})
            if document is None or document.get("job_type") != "build":
                raise OntologyNotFoundError(
                    "ONTOLOGY_BUILD_JOB_NOT_FOUND",
                    "AI オントロジー構築 job が見つかりません。",
                )
            job = OntologyBuildJob.model_validate(document["payload"])
            if job.status == OntologyBuildStatus.CANCELLED:
                return job.model_copy(deep=True)
            if job.status in _TERMINAL_STATUSES:
                raise OntologyStateConflictError(
                    "ONTOLOGY_BUILD_JOB_FINISHED",
                    "この構築 job は既に完了しているため中止できません。",
                )
            try:
                self._save_cancelled(document, job, "利用者の操作で構築を中止しました。")
                record_job(job_type="build", status="cancelled", error_code="user_cancelled")
                return job.model_copy(deep=True)
            except Exception:  # 完了/進捗書込と競合(ETag 不一致)→ 再読して再判定
                logger.info("ontology_build_cancel_conflict job_id=%s", job_id)
                continue
        raise OntologyStateConflictError(
            "ONTOLOGY_BUILD_CANCEL_CONFLICT",
            "構築 job の状態が変化し続けているため中止できませんでした。再試行してください。",
        )

    def retry(self, job_id: str) -> OntologyBuildJob:
        """failed/cancelled job を保存済み入力から新規 job として再実行する。"""

        document = self._recover_document(self._runtime.store.get_job(job_id))
        if document is None or document.get("job_type") != "build":
            raise OntologyNotFoundError(
                "ONTOLOGY_BUILD_JOB_NOT_FOUND",
                "AI オントロジー構築 job が見つかりません。",
            )
        job = OntologyBuildJob.model_validate(document["payload"])
        if job.status not in {OntologyBuildStatus.FAILED, OntologyBuildStatus.CANCELLED}:
            raise OntologyStateConflictError(
                "ONTOLOGY_BUILD_JOB_NOT_RETRYABLE",
                "失敗または中止された構築 job だけを再実行できます。",
            )
        raw_input = document.get("input_payload")
        payload = dict(raw_input) if isinstance(raw_input, dict) else {}
        if payload.get("build_mode") != "auto":
            raise OntologyStateConflictError("ONTOLOGY_BUILD_MODE_RETIRED", _REBUILD_MESSAGE)
        step_names = {step.name for step in job.steps}

        def toggle(key: str, step_name: OntologyBuildStepName) -> bool:
            if key in payload:
                return bool(payload[key])
            # 旧 job(トグル未永続化)はステップ構成から復元する
            return step_name in step_names

        sources: list[OntologySourceDocument] = []
        for source_id in job.source_document_ids:
            try:
                source = self._get_source_document(source_id, profile_id=job.profile_id)
            except Exception as exc:
                raise OntologyStateConflictError(
                    "ONTOLOGY_BUILD_SOURCE_MISSING",
                    "元の構築に使った資料が見つからないため再実行できません。"
                    "資料を選び直して新規に実行してください。",
                ) from exc
            sources.append(
                source.model_copy(
                    update={"status": OntologySourceStatus.STORED, "updated_at": utc_now()},
                    deep=True,
                )
            )
        return self.start(
            job.profile_id,
            business_text=str(payload.get("business_text") or ""),
            qa_pairs=[QaPair.model_validate(item) for item in payload.get("qa_pairs", [])],
            run_schema_naming=toggle("run_schema_naming", OntologyBuildStepName.SCHEMA_NAMING),
            run_qa_extraction=toggle("run_qa_extraction", OntologyBuildStepName.QA_EXTRACTION),
            run_text_extraction=toggle(
                "run_text_extraction", OntologyBuildStepName.TEXT_EXTRACTION
            ),
            source_documents=sources,
            idempotency_key=f"retry:{job_id}:{uuid4().hex}",
        )

    def _acquire_profile_job_lock(self, profile_id: str, job_id: str) -> None:
        active = self._find_active_profile_job(profile_id)
        if active is not None:
            self._raise_active_profile_job_conflict(active)
        existing = self._runtime.store.get_idempotency(
            _PROFILE_ACTIVE_LOCK_OPERATION,
            profile_id,
        )
        if existing is not None:
            active = self._active_job_from_lock(existing)
            if active is not None:
                self._raise_active_profile_job_conflict(active)
            self._delete_profile_job_lock(profile_id, str(existing.get("resource_id") or ""))
        try:
            self._runtime.store.save_idempotency(
                {
                    "operation": _PROFILE_ACTIVE_LOCK_OPERATION,
                    "idempotency_key": profile_id,
                    "request_hash": hashlib.sha256(profile_id.encode("utf-8")).hexdigest(),
                    "resource_id": job_id,
                    "status": "active",
                    "payload": {
                        "operation": _PROFILE_ACTIVE_LOCK_OPERATION,
                        "profile_id": profile_id,
                        "job_id": job_id,
                        "created_at_epoch": time.time(),
                    },
                },
                expected_etag=None,
            )
        except OntologyVersionConflict as exc:
            lock = self._runtime.store.get_idempotency(
                _PROFILE_ACTIVE_LOCK_OPERATION,
                profile_id,
            )
            active = self._active_job_from_lock(lock) if lock is not None else None
            if active is None:
                active = self._find_active_profile_job(profile_id)
            if active is not None:
                self._raise_active_profile_job_conflict(active)
            raise OntologyStateConflictError(
                "ONTOLOGY_BUILD_START_CONFLICT",
                "構築 job の開始状態が競合しました。再試行してください。",
            ) from exc

    def _release_profile_job_lock(self, profile_id: str, job_id: str) -> None:
        try:
            self._delete_profile_job_lock(profile_id, job_id)
        except Exception:
            logger.warning(
                "ontology_build_profile_lock_release_failed",
                exc_info=True,
                extra={"profile_id": profile_id, "job_id": job_id},
            )

    def _delete_profile_job_lock(self, profile_id: str, job_id: str) -> None:
        existing = self._runtime.store.get_idempotency(
            _PROFILE_ACTIVE_LOCK_OPERATION,
            profile_id,
        )
        if existing is None or str(existing.get("resource_id") or "") != job_id:
            return
        self._runtime.store.delete_documents(
            "idempotency",
            {
                "operation": _PROFILE_ACTIVE_LOCK_OPERATION,
                "idempotency_key": profile_id,
                "resource_id": job_id,
            },
        )

    def _active_job_from_lock(self, lock: Mapping[str, Any]) -> OntologyBuildJob | None:
        job_id = str(lock.get("resource_id") or "")
        if not job_id:
            return None
        document = self._recover_document(self._runtime.store.get_job(job_id))
        job = self._job_from_document(document)
        if job is None:
            payload = lock.get("payload")
            created_at_epoch = (
                payload.get("created_at_epoch") if isinstance(payload, Mapping) else 0
            )
            lock_age = _PROFILE_ACTIVE_LOCK_STALE_SECONDS + 1
            if isinstance(created_at_epoch, int | float | str):
                try:
                    lock_age = time.time() - float(created_at_epoch)
                except ValueError:
                    lock_age = _PROFILE_ACTIVE_LOCK_STALE_SECONDS + 1
            if 0 <= lock_age <= _PROFILE_ACTIVE_LOCK_STALE_SECONDS:
                profile_id = (
                    str(payload.get("profile_id") or "")
                    if isinstance(payload, Mapping)
                    else str(lock.get("idempotency_key") or "")
                )
                return OntologyBuildJob(
                    id=job_id,
                    profile_id=profile_id,
                    status=OntologyBuildStatus.QUEUED,
                )
            return None
        return job if job.status not in _TERMINAL_STATUSES else None

    def _find_active_profile_job(self, profile_id: str) -> OntologyBuildJob | None:
        jobs = [
            job
            for document in self._runtime.store.list_documents("jobs", {"profile_id": profile_id})
            if (job := self._job_from_document(self._recover_document(document))) is not None
            and job.status not in _TERMINAL_STATUSES
        ]
        jobs.sort(key=lambda job: (job.created_at, job.id))
        return jobs[0] if jobs else None

    @staticmethod
    def _job_from_document(document: Mapping[str, Any] | None) -> OntologyBuildJob | None:
        if document is None or document.get("job_type") != "build":
            return None
        try:
            return OntologyBuildJob.model_validate(document["payload"])
        except Exception:
            logger.warning("ontology_build_job_decode_failed", exc_info=True)
            return None

    @staticmethod
    def _raise_active_profile_job_conflict(job: OntologyBuildJob) -> None:
        raise OntologyStateConflictError(
            "ONTOLOGY_BUILD_JOB_ALREADY_RUNNING",
            f"この業務プロファイルでは構築 job {job.id} が実行中です。完了後に再実行してください。",
        )

    # --- internal ---------------------------------------------------------------------------

    def _prune_finished_jobs_locked(self) -> None:
        """lock 保持中に呼ぶ。完了 job が上限を超えたら古い順に破棄する(queued/running は保護)。"""
        finished = [job for job in self._jobs.values() if job.status in _TERMINAL_STATUSES]
        overflow = len(finished) - _MAX_FINISHED_JOBS
        if overflow <= 0:
            return
        finished.sort(key=lambda job: (job.finished_at or job.created_at, job.id))
        for job in finished[:overflow]:
            del self._jobs[job.id]
            # business_text / Q/A 全文を保持する入力もあわせて破棄する(メモリリーク防止)
            self._inputs.pop(job.id, None)

    def _update(self, job_id: str, mutate: Any) -> None:
        persisted = self._runtime.store.get_document("jobs", {"job_id": job_id})
        if persisted is not None and persisted.get("status") == OntologyBuildStatus.CANCELLED.value:
            cancelled = OntologyBuildJob.model_validate(persisted["payload"])
            with self._lock:
                self._jobs[job_id] = cancelled
            return
        updated: OntologyBuildJob | None = None
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                mutate(job)
                updated = job.model_copy(deep=True)
        if updated is not None:
            self._persist_job(updated)

    def _update_persisted_copy(self, job_id: str, mutate: Any) -> None:
        persisted = self._runtime.store.get_document("jobs", {"job_id": job_id})
        if persisted is not None and persisted.get("status") == OntologyBuildStatus.CANCELLED.value:
            cancelled = OntologyBuildJob.model_validate(persisted["payload"])
            with self._lock:
                self._jobs[job_id] = cancelled
            return
        updated: OntologyBuildJob | None = None
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                updated = job.model_copy(deep=True)
        if updated is None:
            return
        mutate(updated)
        self._persist_job(updated)
        with self._lock:
            self._jobs[job_id] = updated

    def _normalize_job_for_response(self, job: OntologyBuildJob) -> OntologyBuildJob:
        normalized = job.model_copy(deep=True)
        if normalized.status not in {
            OntologyBuildStatus.SUCCEEDED,
            OntologyBuildStatus.SUCCEEDED_WITH_WARNINGS,
        } or not (
            normalized.draft_revision_id or normalized.draft_etag or normalized.markdown_output
        ):
            return normalized
        non_terminal = [
            step for step in normalized.steps if step.status not in _TERMINAL_STEP_STATUSES
        ]
        if (
            len(non_terminal) != 1
            or non_terminal[0].name != OntologyBuildStepName.PROPOSAL_REGISTRATION
        ):
            return normalized
        step = non_terminal[0]
        step.status = OntologyBuildStepStatus.SUCCEEDED
        # code=FINALIZING は「完了状態の保存中」を表す機械可読コード。文言一致は旧データ互換。
        legacy_finalizing = "構築 job の完了状態" in step.detail_ja
        if not step.detail_ja or step.code == "FINALIZING" or legacy_finalizing:
            step.detail_ja = "Markdown 下書きを生成しました。"
            step.code = ""
        step.finished_at = normalized.finished_at or step.finished_at or step.started_at
        return normalized

    def _persist_job(self, job: OntologyBuildJob) -> None:
        # read(etag) → save の間に別 thread(worker の進捗更新 vs API の cancel)が
        # 書き込むと etag conflict で状態が分岐する。専用 lock で直列化し、conflict 時は
        # etag を読み直して再試行する。persisted が CANCELLED になっていたら cancel を優先する。
        with self._persist_lock:
            for attempt in range(3):
                current = self._recover_document(self._runtime.store.get_job(job.id))
                if (
                    current is not None
                    and current.get("status") == OntologyBuildStatus.CANCELLED.value
                    and job.status != OntologyBuildStatus.CANCELLED
                ):
                    cancelled = OntologyBuildJob.model_validate(current["payload"])
                    with self._lock:
                        self._jobs[job.id] = cancelled
                    return
                with self._lock:
                    token = self._execution_ids.get(job.id)
                    input_payload = self._inputs.get(job.id)
                if current and current.get("execution_id") and current["execution_id"] != token:
                    raise OntologyBuildExecutionLost(job.id)
                if input_payload is None and current is not None:
                    current_input = current.get("input_payload")
                    input_payload = dict(current_input) if isinstance(current_input, dict) else {}
                try:
                    self._runtime.store.save_document(
                        "jobs",
                        {
                            **(current or {}),
                            "deadline_at": (current or {}).get("deadline_at")
                            or (
                                job.created_at
                                + timedelta(
                                    seconds=get_settings().nl2sql_ontology_build_timeout_seconds
                                )
                            ).isoformat(),
                            "dispatch_mode": (current or {}).get(
                                "dispatch_mode", get_settings().nl2sql_ontology_worker_mode
                            ),
                            "job_id": job.id,
                            "job_type": "build",
                            "profile_id": job.profile_id,
                            "status": job.status.value,
                            "payload": job.model_dump(mode="json"),
                            "input_payload": input_payload or {},
                            **(
                                {
                                    "claimed_by": current.get("claimed_by"),
                                    "claimed_at": time.time(),
                                }
                                if current is not None and current.get("claimed_by")
                                else {}
                            ),
                        },
                        expected_etag=str(current["etag"]) if current is not None else None,
                    )
                    if job.status in _TERMINAL_STATUSES:
                        self._release_profile_job_lock(job.profile_id, job.id)
                    return
                except OntologyVersionConflict:
                    if attempt == 2:
                        raise

    def _save_source_document(
        self,
        source: OntologySourceDocument,
    ) -> None:
        current = self._runtime.store.get_document(
            "source_documents", {"source_document_id": source.id}
        )
        self._runtime.store.save_document(
            "source_documents",
            {
                "source_document_id": source.id,
                "profile_id": source.profile_id,
                "status": source.status.value,
                "sha256": source.sha256,
                "payload": source.model_dump(mode="json"),
            },
            expected_etag=str(current["etag"]) if current is not None else None,
        )

    def _get_source_document(
        self,
        source_id: str,
        *,
        profile_id: str = "",
    ) -> OntologySourceDocument:
        document = self._runtime.store.get_document(
            "source_documents", {"source_document_id": source_id}
        )
        if document is None:
            raise OntologySourceDocumentGone(source_id)
        source = OntologySourceDocument.model_validate(document["payload"])
        if profile_id and source.profile_id != profile_id:
            raise RuntimeError(
                f"Ontology source document の業務プロファイルが構築 job と一致しません: {source_id}"
            )
        return source

    def _set_definition_phase(self, job_id: str, name: str, status: str, detail: str = "") -> None:
        def mutate(job: OntologyBuildJob) -> None:
            if not any(p.name == name for p in job.definition_phases):
                job.definition_phases.append(DefinitionPhase(name=name))
            for phase in job.definition_phases:
                if phase.name == name:
                    phase.status = status  # type: ignore[assignment]
                    phase.detail_ja = detail
                    if status == "running" and not phase.started_at:
                        phase.started_at = utc_now().isoformat()
                    if status in {"succeeded", "failed", "skipped"}:
                        phase.finished_at = utc_now().isoformat()

        self._update(job_id, mutate)

    def _set_step(
        self,
        job_id: str,
        name: OntologyBuildStepName,
        status: OntologyBuildStepStatus,
        detail_ja: str = "",
        *,
        code: str = "",
    ) -> None:
        now = utc_now()

        def mutate(job: OntologyBuildJob) -> None:
            for step in job.steps:
                if step.name == name:
                    step.status = status
                    if detail_ja:
                        step.detail_ja = detail_ja
                    if code:
                        step.code = code
                    if status == OntologyBuildStepStatus.RUNNING and step.started_at is None:
                        step.started_at = now
                    if status in {
                        OntologyBuildStepStatus.SUCCEEDED,
                        OntologyBuildStepStatus.FAILED,
                        OntologyBuildStepStatus.SKIPPED,
                    }:
                        step.finished_at = now

        self._update(job_id, mutate)

    def _emit(
        self,
        job_id: str,
        message_ja: str,
        *,
        code: str = "",
        step: OntologyBuildStepName | None = None,
        phase: OntologyBuildPhase | None = None,
    ) -> None:
        """アクティビティタイムラインへ 1 行追記する(上限超過は古い順に間引く)。"""

        event = OntologyBuildEvent(message_ja=message_ja, code=code, step=step, phase=phase)

        def mutate(job: OntologyBuildJob) -> None:
            if event.phase is None:
                event.phase = _running_event_phase(job.definition_phases)
            # 時刻は lock の中で追記の直前に付ける。並行の工程（#2004）が作った順と追記の順は
            # 入れ替わることがあり、作った時刻のままだとタイムラインが時系列にならない（#2286）。
            event.at = utc_now()
            job.events.append(event)
            if len(job.events) > _MAX_JOB_EVENTS:
                del job.events[: len(job.events) - _MAX_JOB_EVENTS]

        self._update(job_id, mutate)

    def _add_warnings(self, job_id: str, warnings: list[str]) -> None:
        if not warnings:
            return

        def mutate(job: OntologyBuildJob) -> None:
            job.warnings_ja = [*job.warnings_ja, *warnings]

        self._update(job_id, mutate)

    def _run_safely(self, job_id: str, business_text: str, qa_pairs: list[QaPair]) -> None:
        token = self._claim_execution(job_id)
        if token is None:
            return
        stop = threading.Event()

        def renew() -> None:
            interval = min(30.0, get_settings().nl2sql_ontology_build_lease_seconds / 3)
            while not stop.wait(interval):
                try:
                    if not self._heartbeat(job_id, token):
                        return
                except Exception as exc:
                    logger.warning(
                        "構築 heartbeat の保存に失敗しました。期限失効後は結果を破棄します。",
                        extra={"job_id": job_id, "error_type": type(exc).__name__},
                    )

        heartbeat = threading.Thread(target=renew, daemon=True, name=f"{job_id}-heartbeat")
        try:
            heartbeat.start()
            self._run(job_id, business_text, qa_pairs)
        except OntologyBuildExecutionLost:
            logger.info("失効した構築処理を停止しました。", extra={"job_id": job_id})
        except BoundedCallAborted as exc:
            # 権限・認証・モデルの設定の誤り・割り当ての使い切り。同じ失敗をくり返さないよう
            # 残りの呼び出しをせずに止める（#2004）。
            logger.warning(
                "ontology_build_ai_calls_aborted",
                extra={"job_id": job_id, "error_kind": exc.kind.value},
            )
            current = self.get(job_id)
            if current is not None and current.status == OntologyBuildStatus.CANCELLED:
                return
            self._fail(job_id, str(exc), error_code="LLM_CALL_ABORTED")
        except Exception as exc:  # pragma: no cover - 予期しない障害の最終防壁
            logger.warning("ontology_build_job_failed", exc_info=True)
            current = self.get(job_id)
            if current is not None and current.status == OntologyBuildStatus.CANCELLED:
                return
            message = f"オントロジー構築に失敗しました: {exc}"
            now = utc_now()

            def mutate(job: OntologyBuildJob) -> None:
                # _fail と同じく running/pending の step・phase も終端化する
                self._mark_failed(job, message, now)

            self._update(job_id, mutate)
            record_job(job_type="build", status="failed", error_code="unexpected")
        finally:
            stop.set()
            with self._lock:
                if self._execution_ids.get(job_id) == token:
                    self._execution_ids.pop(job_id, None)

    def _fail(
        self,
        job_id: str,
        message_ja: str,
        *,
        skip_pending_steps: bool = True,
        failed_step: OntologyBuildStepName | None = None,
        failed_step_detail_ja: str = "",
        error_code: str = "",
    ) -> None:
        now = utc_now()

        def mutate(job: OntologyBuildJob) -> None:
            self._mark_failed(
                job,
                message_ja,
                now,
                skip_pending_steps=skip_pending_steps,
                failed_step=failed_step,
                failed_step_detail_ja=failed_step_detail_ja,
                error_code=error_code,
            )

        self._update(job_id, mutate)
        self._emit(job_id, message_ja)
        record_job(job_type="build", status="failed", error_code="build_failed")

    @staticmethod
    def _mark_failed(
        job: OntologyBuildJob,
        message_ja: str,
        now: datetime,
        *,
        skip_pending_steps: bool = True,
        failed_step: OntologyBuildStepName | None = None,
        failed_step_detail_ja: str = "",
        error_code: str = "",
    ) -> None:
        """job を FAILED に終端化し、running/pending の phase・step も閉じる。"""

        job.status = OntologyBuildStatus.FAILED
        job.error_message_ja = message_ja
        for phase in job.definition_phases:
            if phase.status == "running":
                phase.status = "failed"
                phase.detail_ja = message_ja
            elif phase.status == "pending":
                phase.status = "skipped"
        if error_code:
            job.error_code = error_code
        job.finished_at = now
        for step in job.steps:
            if failed_step is not None and step.name == failed_step:
                step.status = OntologyBuildStepStatus.FAILED
                if failed_step_detail_ja:
                    step.detail_ja = failed_step_detail_ja
                if error_code:
                    step.code = error_code
                if step.started_at is None:
                    step.started_at = now
                step.finished_at = now
                continue
            if skip_pending_steps and step.status in {
                OntologyBuildStepStatus.PENDING,
                OntologyBuildStepStatus.RUNNING,
            }:
                step.status = OntologyBuildStepStatus.SKIPPED
                step.finished_at = now

    def _build_semantic_layer(
        self, job: OntologyBuildJob, instructions: str, pairs: list[QaPair]
    ) -> None:
        from .ontology_markdown_workspace import MarkdownOntologyWorkspace
        from .ontology_semantic_build import build_layer
        from .ontology_semantic_layer import render_layer

        workspace = MarkdownOntologyWorkspace(self._runtime)
        prior = workspace.management_snapshot(job.profile_id)
        schema_step = OntologyBuildStepName.SCHEMA_CONTEXT
        self._set_step(job.id, schema_step, OntologyBuildStepStatus.RUNNING)
        prepared = self._runtime.prepare_build_schema_context(job.profile_id)
        if not prepared.object_count or not prepared.schema_context:
            self._fail(
                job.id,
                "構築対象のスキーマ情報を確認できません。",
                failed_step=schema_step,
                error_code="SCHEMA_SCOPE_UNRESOLVED",
            )
            return
        self._set_step(job.id, schema_step, OntologyBuildStepStatus.SUCCEEDED)
        self._set_definition_phase(job.id, "prepare", "succeeded")
        warnings: list[str] = []

        def phase(name: OntologyBuildPhase, status: str, detail: str = "") -> None:
            self._assert_execution(job.id)
            self._set_definition_phase(job.id, name, status, detail)

        layer, fingerprints = build_layer(
            self._runtime,
            job.profile_id,
            instructions,
            pairs,
            lambda: self._assert_execution(job.id),
            prior,
            warnings,
            phase,
        )
        self._add_warnings(job.id, warnings)
        self._assert_execution(job.id)
        _, base = self._runtime.build_proposal_scope(
            job.profile_id, schema_fingerprint=prepared.schema_fingerprint
        )
        markdown = render_layer(layer)
        registration = OntologyBuildStepName.PROPOSAL_REGISTRATION
        self._set_step(job.id, registration, OntologyBuildStepStatus.RUNNING)
        self._set_definition_phase(job.id, "save", "running")

        def saving(message: str) -> None:
            self._assert_execution(job.id)
            self._emit(job.id, message)

        try:
            draft, artifact = self._runtime.create_build_markdown_draft(
                profile_id=job.profile_id,
                base_revision_id=base.revision.id,
                prepared_base=base,
                payloads=[],
                titles=[],
                markdown=markdown,
                note="DB の意味層を構築",
                semantic_table_fingerprints=fingerprints,
                on_progress=saving,
            )
        except OntologyBuildExecutionLost:
            raise
        except Exception as exc:
            self._fail(
                job.id,
                str(exc),
                failed_step=registration,
                failed_step_detail_ja="Markdown 下書きの保存に失敗しました。",
            )
            return

        def finish(current: OntologyBuildJob) -> None:
            current.finished_at = utc_now()
            current.status = (
                OntologyBuildStatus.SUCCEEDED_WITH_WARNINGS
                if current.warnings_ja
                else OntologyBuildStatus.SUCCEEDED
            )
            current.draft_revision_id = draft.revision.id
            current.draft_etag = str(artifact["etag"])
            current.markdown_output = markdown
            for step in current.steps:
                step.status = OntologyBuildStepStatus.SUCCEEDED
                step.finished_at = current.finished_at
            for phase in current.definition_phases:
                phase.status = "succeeded"

        try:
            self._update(job.id, finish)
        except OntologyBuildExecutionLost:
            raise
        except Exception as exc:
            self._fail(
                job.id,
                str(exc),
                failed_step=registration,
                failed_step_detail_ja="構築 job の完了状態の保存に失敗しました。",
            )
            return
        self._emit(
            job.id,
            "意味層の Markdown 下書きを保存しました。",
            code="MARKDOWN_DRAFT_UPDATED",
            phase="save",
        )

    def _run(self, job_id: str, business_text: str, qa_pairs: list[QaPair]) -> None:
        if self._is_cancelled(job_id):
            return

        def start_job(job: OntologyBuildJob) -> None:
            job.status = OntologyBuildStatus.RUNNING
            job.started_at = utc_now()

        self._update(job_id, start_job)
        job = self.get(job_id)
        if job is None:
            return
        document = self._runtime.store.get_document("jobs", {"job_id": job_id}) or {}
        inputs = document.get("input_payload") or {}
        if inputs.get("build_mode") != "auto":
            self._fail(job_id, _REBUILD_MESSAGE, error_code="ONTOLOGY_BUILD_MODE_RETIRED")
            return
        self._set_definition_phase(job_id, "prepare", "running")
        self._emit(job_id, "AI オントロジー構築を開始しました。")
        if job.profile_fingerprint and job.profile_fingerprint != definition_fingerprint(
            self._runtime._strict_profile(job.profile_id).model_dump(mode="json")
        ):
            self._fail(
                job_id,
                "業務プロファイルの範囲が変更されたため再構築してください。",
                error_code="PROFILE_SCOPE_CHANGED",
            )
            return
        from .ontology_semantic_build import require_management_scope, semantic_worker_actor
        from .ontology_service import OntologyGateBlockedError

        try:
            with semantic_worker_actor(job.profile_id, str(inputs.get("semantic_actor") or "")):
                require_management_scope(self._runtime, job.profile_id)
        except OntologyGateBlockedError as exc:
            self._fail(job_id, exc.message_ja, error_code=exc.code)
            return
        pairs = list(qa_pairs)
        for source_id in job.source_document_ids:
            qa_source = self._get_source_document(source_id, profile_id=job.profile_id)
            if qa_source.source_role.value != "qa":
                raise ValueError("Q/A ファイルを指定してください。")
            from .ontology_sources import read_semantic_qa

            source_pairs, row_warnings = read_semantic_qa(
                qa_source.filename, self._source_storage.load(qa_source)
            )
            self._add_warnings(job_id, row_warnings)
            pairs.extend(source_pairs)
        with semantic_worker_actor(job.profile_id, str(inputs.get("semantic_actor") or "")):
            self._build_semantic_layer(job, business_text, pairs)

    def _is_cancelled(self, job_id: str) -> bool:
        current = self.get(job_id)
        return current is not None and current.status == OntologyBuildStatus.CANCELLED
