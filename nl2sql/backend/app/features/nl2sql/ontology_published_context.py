"""公開済み業務版を固定し、今回の Profile と明示した列範囲へ絞って生成に渡す。"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from typing import Any

from .object_identity import object_match_key
from .ontology_definition_service import definition_fingerprint
from .ontology_definitions import ProfileOntologyBundle
from .ontology_service import (
    BUSINESS_SCOPE_CHANGED_CODE,
    BUSINESS_SCOPE_CHANGED_MESSAGE_JA,
    OntologyGateBlockedError,
)


def require_current_scope(
    runtime: Any, profile_id: str, release: dict[str, Any]
) -> ProfileOntologyBundle:
    bundle = ProfileOntologyBundle.model_validate(release["bundle"])
    prepared = runtime.prepare_build_schema_context(profile_id)
    if (
        prepared.errors
        or bundle.requires_revalidation
        or bundle.profile_fingerprint
        != definition_fingerprint(runtime._strict_profile(profile_id).model_dump(mode="json"))
        or bundle.schema_context_fingerprint != definition_fingerprint(str(prepared.schema_context))
    ):
        raise OntologyGateBlockedError(
            BUSINESS_SCOPE_CHANGED_CODE, BUSINESS_SCOPE_CHANGED_MESSAGE_JA
        )
    return bundle


def _allowed_scope(allowed_columns: Mapping[str, Iterable[str]]) -> dict[str, set[str]]:
    """許可された object → 列を `object_identity` の照合キーにそろえる。

    `schema_objects` と Profile の許可列はすでに照合キーのため値は変わらない。旧形式の小文字の
    キー（`app.orders`）は引用なしの識別子として大文字に解釈する。大文字化はしない（#573）。
    """

    return {
        object_match_key(name): {object_match_key(column) for column in columns}
        for name, columns in allowed_columns.items()
    }


def published_context(
    runtime: Any,
    profile_id: str,
    release_id: str,
    allowed_columns: dict[str, list[str]] | None = None,
    *,
    question: str = "",
) -> str:
    from .ontology_markdown_workspace import SNAPSHOT, MarkdownOntologyWorkspace
    from .ontology_retrieval import RetrievedContext
    from .sql_fanout import TableKeys

    if not release_id:
        return ""
    record = runtime.store.get_artifact(release_id)
    if not record or record.get("artifact_type") != SNAPSHOT:
        return ""
    workspace = MarkdownOntologyWorkspace(runtime)
    snapshot = workspace.snapshot_from_record(profile_id, record)
    schema_context = workspace.scope_is_current(
        profile_id, snapshot["profile_hash"], snapshot["schema_hash"]
    )
    if not schema_context:
        raise OntologyGateBlockedError(
            BUSINESS_SCOPE_CHANGED_CODE, BUSINESS_SCOPE_CHANGED_MESSAGE_JA
        )
    layer = snapshot.get("semantic_layer")
    if not question.strip() or not layer or snapshot.get("republish_notice"):
        return RetrievedContext("", set(), {})
    result = _context_for_layer(layer, schema_context, allowed_columns, question)
    if isinstance(result, RetrievedContext):
        result.table_keys = {
            name: TableKeys(confirmed=[frozenset(key) for key in keys])
            for name, keys in (snapshot.get("table_keys") or {}).items()
        }
    return result


def _context_for_layer(
    layer: dict[str, Any],
    schema_context: str,
    allowed_columns: dict[str, list[str]] | None,
    question: str,
) -> str:
    from .ontology_definition_validation import schema_objects
    from .ontology_retrieval import RetrievedContext, published_semantic_context

    columns = schema_objects(json.loads(schema_context))
    allowed = columns
    if allowed_columns is not None:
        requested = _allowed_scope(allowed_columns)
        allowed = {
            name: cols & requested[name] for name, cols in columns.items() if name in requested
        }
    if not allowed:
        return RetrievedContext("", set(), {})
    return published_semantic_context(
        layer, allowed, full_scope=allowed == columns, question=question
    )
