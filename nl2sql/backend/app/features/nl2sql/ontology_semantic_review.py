"""公開確認で、準備した意味層と現在の物理範囲を照合する。"""

from collections import defaultdict
from datetime import UTC, datetime
from typing import Any

from .db_profiling.profiling import is_excluded_sample_type, is_unsampled_type
from .models import SchemaTable
from .object_identity import catalog_match_key, split_match_key
from .ontology_definition_data_validation import quote_identifier
from .ontology_definition_service import definition_fingerprint
from .ontology_definition_validation import checked_expression
from .ontology_definitions import DefinitionDataValidationRequest
from .ontology_semantic_layer import SemanticLayer, bind_qa_sql
from .ontology_service import OntologyGateBlockedError


def review_items(layer: SemanticLayer) -> dict[str, dict[str, Any]]:
    """画面の概念・物理列・結合を、改名しても変わらない物理識別子で照合する。"""
    items: dict[str, dict[str, Any]] = {}
    for concept in layer.concepts:
        owner, table = split_match_key(concept.table)
        mapping = {"owner": owner, "object_name": table}
        items[concept.table] = {
            "kind": "object_type",
            "api_name": concept.table,
            "name_ja": concept.name,
            "mappings": [mapping],
            "properties": [f"{concept.table}.{a.column}" for a in concept.attributes],
            "description": concept.description,
            "synonyms": concept.synonyms,
            "qa_synonyms": concept.qa_synonyms,
        }
        for attr in concept.attributes:
            key = f"{concept.table}.{attr.column}"
            items[key] = {
                "kind": "property",
                "api_name": key,
                "name_ja": attr.name,
                "object_type": concept.table,
                "mappings": [{**mapping, "column_name": attr.column}],
                **attr.model_dump(exclude={"column", "name", "examples", "embedding"}),
            }
    for join in layer.joins:
        key = "join:" + definition_fingerprint([join.source, join.target])
        source, target = (
            ".".join(split_match_key(cols[0])[:-1]) for cols in (join.source, join.target)
        )
        items[key] = {
            "api_name": key,
            "kind": "link_type",
            "name_ja": " / ".join(
                f"{a} = {b}" for a, b in zip(join.source, join.target, strict=True)
            ),
            "source": source,
            "target": target,
            "join": join.model_dump(),
        }
    if layer.business_text:
        items["instructions"] = {
            "api_name": "instructions",
            "kind": "business_rule",
            "name_ja": "プロファイル全体の指示",
            "description_ja": layer.business_text,
        }
    for example in layer.qa_pairs:
        key = "qa:" + definition_fingerprint([example.question, example.sql])
        items[key] = {
            "api_name": key,
            "kind": "business_rule",
            "name_ja": example.question,
            "expression_sql": example.sql,
        }
    return items


def review_data(
    service: Any,
    layer: SemanticLayer,
    tables: list[SchemaTable],
    request: DefinitionDataValidationRequest,
    markdown: str,
) -> dict[str, Any]:
    from sqlglot import exp
    from sqlglot.errors import SqlglotError
    from sqlglot.optimizer.scope import traverse_scope

    adapter = getattr(service, "_oracle_adapter", None)
    if adapter is None:
        raise OntologyGateBlockedError("ORACLE_UNAVAILABLE", "Oracle の実データ接続がありません。")
    objects = {catalog_match_key(t.owner, t.table_name): t for t in tables}
    permitted = service.management_sampling_columns(tables)
    physical = {
        name: {catalog_match_key(c.column_name) for c in table.columns}
        for name, table in objects.items()
    }
    eligible: dict[str, set[str]] = {}
    covered, skipped = [], []
    samples = 0
    non_null_counts = {}
    aliases: dict[str, set[str]] = defaultdict(set)
    for concept in layer.concepts:
        table = objects[concept.table]
        attrs = {a.column for a in concept.attributes}
        cols = [
            c.column_name
            for c in table.columns
            if catalog_match_key(c.column_name) in attrs
            and (table.owner, table.table_name, c.column_name) in permitted
            and not is_excluded_sample_type(c.data_type)
            and not is_unsampled_type(c.data_type)
        ]
        eligible[concept.table] = {catalog_match_key(c) for c in cols}
        for name in [concept.table, concept.name]:
            aliases[name].add(concept.table)
        for a in concept.attributes:
            key = f"{concept.table}.{a.column}"
            for name in (key, a.name):
                aliases[name].add(key)
        if not cols:
            skipped.append(
                {"target": concept.table, "reason_ja": "採取可能と確認済みの属性がありません。"}
            )
            continue
        # 結果の生値を取得・記録せず、許可された物理列の標本だけを数える。
        source = ".".join(quote_identifier(part) for part in (table.owner, table.table_name))
        columns = ", ".join(quote_identifier(c) for c in cols)
        aggregates = ", ".join(f"COUNT({quote_identifier(c)}) AS C{i}" for i, c in enumerate(cols))
        sql = (
            f"SELECT COUNT(*) AS N, {aggregates} FROM (SELECT {columns} FROM {source} "  # nosec B608
            f"FETCH FIRST {request.sample_limit} ROWS ONLY)"
        )
        rows = adapter.execute_select(sql, 1).rows
        samples += int(rows[0]["N"])
        non_null_counts[concept.table] = {
            catalog_match_key(c): int(rows[0][f"C{i}"]) for i, c in enumerate(cols)
        }
        covered.append(concept.table)
    links = {
        frozenset(".".join(split_match_key(col)[:-1]) for col in (join.source[0], join.target[0]))
        for join in layer.joins
    }
    allowed_cols = {f"{t}.{c}" for t, cols in eligible.items() for c in cols}
    resolved_names = {name: next(iter(keys)) for name, keys in aliases.items() if len(keys) == 1}
    cases = []
    for case in request.acceptance_cases:
        resolved = all(name in resolved_names for name in case.expected_concepts)
        path = [resolved_names.get(name, "") for name in case.expected_path]
        path_ok = all(p in objects for p in path) and all(
            frozenset((a, b)) in links for a, b in zip(path, path[1:], strict=False)
        )
        sql_ok = None
        if case.sql:
            try:
                tree = checked_expression(case.sql, query=True)
                bound = bind_qa_sql(case.sql, physical)
                # SELECT * が除外列を投影することも防ぐ。COUNT(*) は値を返さない。
                if any(
                    not isinstance(star.parent, exp.Count) for star in tree.find_all(exp.Star)
                ) and any(physical[t] != eligible.get(t, set()) for t in bound.tables):
                    raise ValueError
                if not bound.columns <= allowed_cols or any(
                    isinstance(source, exp.Table) and (not source.db or source.catalog)
                    for scope in traverse_scope(tree)
                    for _, source in scope.selected_sources.values()
                ):
                    raise ValueError
                if not bound.tables <= eligible.keys():
                    raise ValueError
            except (ValueError, SqlglotError) as exc:
                raise OntologyGateBlockedError(
                    "ACCEPTANCE_SQL_SCOPE", "受入 SQL の対象表と採取可能な列を確認してください。"
                ) from exc
            result = adapter.execute_select(case.sql, request.sample_limit)
            sql_ok = not result.has_more and result.rows == case.expected_rows
        independent = case.question_ja not in markdown
        asserted = bool(case.expected_concepts or case.expected_path or case.sql)
        cases.append(
            {
                "question_ja": case.question_ja,
                "independent": independent,
                "concepts_pass": resolved,
                "path_pass": path_ok,
                "sql_pass": sql_ok,
                "has_assertions": asserted,
                "passed": asserted and independent and resolved and path_ok and sql_ok is not False,
            }
        )
    return {
        "kind": "sampled_data",
        "checked_at": datetime.now(UTC).isoformat(),
        "sample_limit": request.sample_limit,
        "target_nodes": list(eligible),
        "covered_targets": covered,
        "skipped_targets": skipped,
        "instance_count": samples,
        "non_null_counts": non_null_counts,
        "instance_coverage": len(covered) / len(eligible),
        "entire_database_validated": False,
        "instance_status": "sampled" if samples else "no_instances",
        "acceptance_cases": cases,
        "acceptance_status": "completed" if cases else "not_run",
        "errors": sum(not c["passed"] for c in cases),
    }
