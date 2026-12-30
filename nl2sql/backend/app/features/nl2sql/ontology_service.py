"""Versioned NL2SQL Ontology と query session の in-memory reference service。

Oracle 永続化 adapter を接続する前でも同じ契約と gate を検証できるよう、状態遷移、
optimistic concurrency、二段階確認、hash binding はこの domain service に集約する。
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from threading import RLock
from typing import Any
from uuid import uuid4

from pr_backend_core.observability.model_usage import RunModelUsage, add_run_usage
from pydantic import BaseModel

from .object_identity import (
    object_match_key,
    split_match_key,
)
from .ontology_models import (
    ClarificationMode,
    OntologyEdge,
    OntologyNode,
    OntologyProposal,
    OntologyProposalKind,
    OntologyProposalPayload,
    OntologyProposalStatus,
    OntologyRevision,
    OntologyRevisionStatus,
    ProfileOntologyView,
    QuerySession,
    QuerySessionCreate,
    QuerySessionStatus,
    RequirementAnswerRecord,
    SqlArtifact,
    SqlRequirementDraft,
    utc_now,
)


class OntologyServiceError(RuntimeError):
    """HTTP 層へ安全に写像できる domain error。"""

    def __init__(self, code: str, message_ja: str) -> None:
        super().__init__(message_ja)
        self.code = code
        self.message_ja = message_ja


class OntologyNotFoundError(OntologyServiceError):
    pass


class OntologyVersionConflictError(OntologyServiceError):
    pass


class OntologyGateBlockedError(OntologyServiceError):
    def __init__(
        self,
        code: str,
        message_ja: str,
        *,
        finding_codes: Sequence[str] = (),
    ) -> None:
        super().__init__(code, message_ja)
        self.finding_codes = list(finding_codes)


class OntologyIntegrityError(OntologyServiceError):
    pass


class OntologyStateConflictError(OntologyServiceError):
    pass


# 公開の後に業務プロファイルか DB の構造（スキーマ）が変わり、公開版の業務定義をそのまま使えない
# （公開版の指紋が今の業務プロファイル・Schema と合わない）。時間をおいても直らず、管理者が
# 「オントロジー構築」で下書きを確認し直して公開するまで続く（#1827）。
BUSINESS_SCOPE_CHANGED_CODE = "BUSINESS_SCOPE_CHANGED"
BUSINESS_SCOPE_CHANGED_MESSAGE_JA = (
    "公開の後に業務プロファイルか DB の構造（スキーマ）が変わったため、"
    "公開版の業務定義を使えません。「オントロジー構築」で下書きを確認し直して公開してください。"
)


# 操作が途絶えて中止した query session の error_code と、利用者への案内（#1274）。
QUERY_SESSION_EXPIRED_CODE = "QUERY_SESSION_EXPIRED"
QUERY_SESSION_EXPIRED_MESSAGE_JA = (
    "一定時間操作がなかったため、この確認は終了しました。閉じてから、もう一度始めてください。"
)


def _canonical_hash(value: Any) -> str:
    if hasattr(value, "model_dump"):
        value = value.model_dump(mode="json")
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def stable_physical_node_id(
    owner: str,
    object_type: str,
    object_name: str,
    column_name: str | None = None,
) -> str:
    """schema refresh を跨いで安定する物理 node ID。"""

    identity = "\x1f".join(
        part.strip().upper() for part in (owner, object_type, object_name, column_name or "")
    )
    prefix = "column" if column_name else object_type.strip().lower() or "object"
    return f"physical_{prefix}_{hashlib.sha256(identity.encode('utf-8')).hexdigest()[:24]}"


def compute_schema_fingerprint(objects: Iterable[Any]) -> str:
    """順序に依存しない schema fingerprint を生成する。"""

    normalized: list[Any] = []
    for item in objects:
        if hasattr(item, "model_dump"):
            normalized.append(item.model_dump(mode="json"))
        elif isinstance(item, Mapping):
            normalized.append(dict(item))
        else:
            normalized.append(str(item))
    normalized.sort(key=lambda item: json.dumps(item, ensure_ascii=False, sort_keys=True))
    return _canonical_hash(normalized)


def _copy_model[ModelT: BaseModel](value: ModelT) -> ModelT:
    return value.model_copy(deep=True)


def _variants_from_tokens(owner: str, object_name: str, column_name: str) -> set[str]:
    """照合 token の owner / object / column から、修飾の有無に依存しない比較値を作る。"""

    if not column_name:
        return set()
    values = {column_name}
    if object_name:
        values.add(f"{object_name}.{column_name}")
    if owner and object_name:
        values.add(f"{owner}.{object_name}.{column_name}")
    return values


def _reference_tokens(value: str) -> list[str]:
    """SQL の表記の参照（`SALES."Mixed_Case"."Amount"`、各部は引用可）を照合 token に分ける。"""

    return split_match_key(object_match_key(value))


def _sql_column_variants(
    value: str,
    aliases: Mapping[str, tuple[str, str]],
) -> set[str]:
    parts = _reference_tokens(value)
    if not parts:
        return set()
    if len(parts) >= 3:
        return _variants_from_tokens(parts[-3], parts[-2], parts[-1])
    if len(parts) == 2:
        qualifier, column_name = parts
        if qualifier in aliases:
            owner, object_name = aliases[qualifier]
            return _variants_from_tokens(owner, object_name, column_name)
        return _variants_from_tokens("", qualifier, column_name)
    return {parts[0]}


def _canonical_number(value: str) -> str | None:
    try:
        number = Decimal(value)
    except (InvalidOperation, ValueError):
        return None
    if not number.is_finite():
        return None
    normalized = format(number.normalize(), "f")
    return "0" if normalized in {"-0", ""} else normalized


def _canonical_sql_literal(expression: Any) -> tuple[bool, Any]:
    try:
        from sqlglot import exp
    except ImportError:  # pragma: no cover - sql parser dependency gate が先に防ぐ
        return False, None

    while isinstance(expression, exp.Paren):
        expression = expression.this
    if isinstance(expression, exp.Literal):
        raw = str(expression.this)
        if bool(expression.is_string):
            return True, ("string", raw)
        number = _canonical_number(raw)
        return (True, ("number", number)) if number is not None else (False, None)
    if isinstance(expression, exp.Neg):
        known, value = _canonical_sql_literal(expression.this)
        if known and isinstance(value, tuple) and value[0] == "number":
            number = _canonical_number(f"-{value[1]}")
            return (True, ("number", number)) if number is not None else (False, None)
        return False, None
    if isinstance(expression, exp.Null):
        return True, ("null", None)
    if isinstance(expression, exp.Boolean):
        raw_boolean = expression.this
        if isinstance(raw_boolean, bool):
            return True, ("boolean", raw_boolean)
        return True, ("boolean", str(raw_boolean).strip().upper() == "TRUE")
    if isinstance(expression, exp.Cast):
        return _canonical_sql_literal(expression.this)
    return False, None


def _canonical_intent_value(value: Any, value_type: str) -> tuple[bool, Any]:
    if isinstance(value, (list, tuple)):
        normalized_items: list[Any] = []
        for item in value:
            known, normalized = _canonical_intent_value(item, value_type)
            if not known:
                return False, None
            normalized_items.append(normalized)
        normalized_items.sort(key=lambda item: json.dumps(item, ensure_ascii=False, sort_keys=True))
        return True, ("list", tuple(normalized_items))
    if value is None:
        return True, ("null", None)
    kind = value_type.strip().lower()
    if kind in {"boolean", "bool"} or isinstance(value, bool):
        if isinstance(value, str):
            lowered = value.strip().lower()
            if lowered not in {"true", "false"}:
                return False, None
            value = lowered == "true"
        return True, ("boolean", bool(value))
    if kind in {"number", "numeric", "integer", "float", "decimal"} or isinstance(
        value, (int, float, Decimal)
    ):
        number = _canonical_number(str(value))
        return (True, ("number", number)) if number is not None else (False, None)
    if isinstance(value, str):
        return True, ("string", value)
    return False, None


@dataclass(frozen=True)
class _JoinPair:
    left_columns: frozenset[str]
    right_columns: frozenset[str]
    operator: str


def _direct_column_variants(
    expression: Any,
    aliases: Mapping[str, tuple[str, str]],
) -> set[str]:
    try:
        from sqlglot import exp
    except ImportError:  # pragma: no cover
        return set()
    while isinstance(expression, exp.Paren):
        expression = expression.this
    if not isinstance(expression, exp.Column):
        return set()
    return _sql_column_variants(str(expression.sql(dialect="oracle")), aliases)


def _flatten_and(expression: Any) -> list[Any] | None:
    try:
        from sqlglot import exp
    except ImportError:  # pragma: no cover
        return None
    if isinstance(expression, exp.And):
        left = _flatten_and(expression.this)
        right = _flatten_and(expression.expression)
        if left is None or right is None:
            return None
        return [*left, *right]
    if isinstance(expression, exp.Or):
        return None
    return [expression]


def _parse_expression(expression_sql: str) -> Any | None:
    try:
        import sqlglot

        return sqlglot.parse_one(expression_sql, read="oracle")
    except Exception:
        return None


def _comparison_parts(expression: Any) -> tuple[Any, Any, str] | None:
    try:
        from sqlglot import exp
    except ImportError:  # pragma: no cover
        return None
    comparison_types: list[tuple[type[Any], str]] = [
        (exp.EQ, "="),
        (exp.NEQ, "!="),
        (exp.GT, ">"),
        (exp.GTE, ">="),
        (exp.LT, "<"),
        (exp.LTE, "<="),
        (exp.Like, "LIKE"),
    ]
    ilike = getattr(exp, "ILike", None)
    if ilike is not None:
        comparison_types.append((ilike, "ILIKE"))
    for expression_type, operator in comparison_types:
        if isinstance(expression, expression_type):
            return expression.this, expression.expression, operator
    return None


def _join_pairs(
    expression_sql: str,
    aliases: Mapping[str, tuple[str, str]],
) -> list[_JoinPair] | None:
    expression = _parse_expression(expression_sql)
    if expression is None:
        return None
    expressions = _flatten_and(expression)
    if expressions is None:
        return None
    pairs: list[_JoinPair] = []
    for item in expressions:
        comparison = _comparison_parts(item)
        if comparison is None:
            return None
        left, right, operator = comparison
        left_columns = _direct_column_variants(left, aliases)
        right_columns = _direct_column_variants(right, aliases)
        if not left_columns or not right_columns:
            return None
        pairs.append(
            _JoinPair(
                left_columns=frozenset(left_columns),
                right_columns=frozenset(right_columns),
                operator=operator,
            )
        )
    return pairs


class OntologyQuerySessionService:
    """Ontology revisions と query sessions の thread-safe reference implementation。"""

    _PATCHABLE_ROOTS = {
        "question_effective",
        "entities",
        "metrics",
        "dimensions",
        "filters",
        "time_range",
        "granularity",
        "sorts",
        "limit",
        "candidate_paths",
        "selected_path_id",
        "ambiguities",
        "confidence",
    }

    def __init__(self) -> None:
        self._lock = RLock()
        self._revisions: dict[str, OntologyRevision] = {}
        self._nodes: dict[str, dict[str, OntologyNode]] = {}
        self._edges: dict[str, dict[str, OntologyEdge]] = {}
        self._profile_views: dict[str, ProfileOntologyView] = {}
        self._sessions: dict[str, QuerySession] = {}
        self._proposals: dict[str, OntologyProposal] = {}

    # --- Ontology revision / profile view -------------------------------------------------

    def register_revision(
        self,
        revision: OntologyRevision,
        *,
        nodes: Sequence[OntologyNode] = (),
        edges: Sequence[OntologyEdge] = (),
    ) -> OntologyRevision:
        with self._lock:
            node_map = {node.id: _copy_model(node) for node in nodes}
            if len(node_map) != len(nodes):
                raise OntologyIntegrityError(
                    "DUPLICATE_NODE_ID", "Ontology node ID が重複しています。"
                )
            edge_map = {edge.id: _copy_model(edge) for edge in edges}
            if len(edge_map) != len(edges):
                raise OntologyIntegrityError(
                    "DUPLICATE_EDGE_ID", "Ontology edge ID が重複しています。"
                )
            if any(node.revision_id != revision.id for node in node_map.values()):
                raise OntologyIntegrityError(
                    "NODE_REVISION_MISMATCH", "node と revision の ID が一致していません。"
                )
            if any(edge.revision_id != revision.id for edge in edge_map.values()):
                raise OntologyIntegrityError(
                    "EDGE_REVISION_MISMATCH", "edge と revision の ID が一致していません。"
                )
            for edge in edge_map.values():
                if edge.source_node_id not in node_map or edge.target_node_id not in node_map:
                    raise OntologyIntegrityError(
                        "EDGE_ENDPOINT_NOT_FOUND", "edge の始点または終点 node が存在しません。"
                    )

            existing = self._revisions.get(revision.id)
            if existing is not None:
                # 再構成の観測日時は内容の変更ではない。ノード・辺の順にも依存しない。
                def content(value: Any) -> Any:
                    if isinstance(value, OntologyRevision):
                        return value.model_dump(mode="json", exclude={"created_at", "etag"})
                    if isinstance(value, (OntologyNode, OntologyEdge)):
                        data = value.model_dump(mode="json")
                        data["provenance"].pop("observed_at", None)
                        return data
                    if isinstance(value, dict):
                        return {key: content(item) for key, item in value.items()}
                    return value

                same_header = content(existing) == content(revision)
                same_nodes = content(self._nodes[revision.id]) == content(node_map)
                same_edges = content(self._edges[revision.id]) == content(edge_map)
                if same_header and same_nodes and same_edges:
                    return _copy_model(existing)
                raise OntologyVersionConflictError(
                    "REVISION_ALREADY_EXISTS",
                    "同じ版の識別子に異なる内容は登録できません。新しい版を作成してください。",
                )

            stored = _copy_model(revision)
            if not stored.etag:
                stored.etag = _canonical_hash(
                    {
                        "revision": stored.model_dump(mode="json", exclude={"etag"}),
                        "nodes": [node.model_dump(mode="json") for node in node_map.values()],
                        "edges": [edge.model_dump(mode="json") for edge in edge_map.values()],
                    }
                )
            self._revisions[stored.id] = stored
            self._nodes[stored.id] = node_map
            self._edges[stored.id] = edge_map
            return _copy_model(stored)

    def publish_revision(
        self,
        revision_id: str,
        *,
        etag: str,
        updates: Mapping[str, Any] | None = None,
    ) -> OntologyRevision:
        with self._lock:
            revision = self._require_revision(revision_id)
            if revision.etag != etag:
                raise OntologyVersionConflictError(
                    "REVISION_ETAG_MISMATCH",
                    "Ontology revision が更新されています。再読込してください。",
                )
            if revision.status != OntologyRevisionStatus.DRAFT:
                raise OntologyStateConflictError(
                    "REVISION_NOT_DRAFT", "draft の Ontology revision だけを公開できます。"
                )
            published = revision.model_copy(
                update={
                    **dict(updates or {}),
                    "status": OntologyRevisionStatus.PUBLISHED,
                    "published_at": utc_now(),
                },
                deep=True,
            )
            published.etag = _canonical_hash(
                {
                    "revision": published.model_dump(mode="json", exclude={"etag"}),
                    "nodes": [
                        node.model_dump(mode="json") for node in self._nodes[revision_id].values()
                    ],
                    "edges": [
                        edge.model_dump(mode="json") for edge in self._edges[revision_id].values()
                    ],
                }
            )
            self._revisions[revision_id] = published
            return _copy_model(published)

    def archive_published_revisions_except(self, active_revision_id: str) -> list[OntologyRevision]:
        """Active published revision を 1 つに保つため、古い published を archived にする。"""

        with self._lock:
            archived: list[OntologyRevision] = []
            for revision_id, revision in list(self._revisions.items()):
                if revision_id == active_revision_id:
                    continue
                if revision.status != OntologyRevisionStatus.PUBLISHED:
                    continue
                updated = revision.model_copy(
                    update={"status": OntologyRevisionStatus.ARCHIVED},
                    deep=True,
                )
                updated.etag = _canonical_hash(updated.model_dump(mode="json", exclude={"etag"}))
                self._revisions[revision_id] = updated
                archived.append(_copy_model(updated))
            return archived

    def restore_revision_headers(self, revisions: Sequence[OntologyRevision]) -> None:
        """永続 transaction 失敗時に in-memory header を元へ戻す。graph は不変。"""

        with self._lock:
            for revision in revisions:
                if revision.id not in self._revisions:
                    raise OntologyNotFoundError(
                        "ONTOLOGY_REVISION_NOT_FOUND",
                        "復元する Ontology revision が見つかりません。",
                    )
                self._revisions[revision.id] = _copy_model(revision)

    def evict_revision(self, revision_id: str) -> list[str]:
        """Immutable graph cache と、それに依存する再読込可能な session を破棄する。"""

        with self._lock:
            self._revisions.pop(revision_id, None)
            self._nodes.pop(revision_id, None)
            self._edges.pop(revision_id, None)
            stale_view_ids = [
                view_id
                for view_id, view in self._profile_views.items()
                if view.ontology_revision_id == revision_id
            ]
            for view_id in stale_view_ids:
                self._profile_views.pop(view_id, None)
            stale_session_ids = [
                session_id
                for session_id, session in self._sessions.items()
                if session.ontology_revision_id == revision_id
            ]
            for session_id in stale_session_ids:
                self._sessions.pop(session_id, None)
            return stale_session_ids

    def evict_profile_views(self, profile_id: str) -> list[str]:
        """削除済み Profile の live view cache だけを破棄し、監査 session は保持する。"""

        with self._lock:
            stale_view_ids = [
                view_id
                for view_id, view in self._profile_views.items()
                if view.profile_id == profile_id
            ]
            for view_id in stale_view_ids:
                self._profile_views.pop(view_id, None)
            return stale_view_ids

    def register_profile_view(self, view: ProfileOntologyView) -> ProfileOntologyView:
        with self._lock:
            revision = self._require_revision(view.ontology_revision_id)
            nodes = self._nodes[revision.id]
            edges = self._edges[revision.id]
            unknown_nodes = sorted(set(view.node_ids) - set(nodes))
            unknown_edges = sorted(set(view.edge_ids) - set(edges))
            if unknown_nodes or unknown_edges:
                raise OntologyIntegrityError(
                    "PROFILE_VIEW_SCOPE_UNKNOWN",
                    "プロファイル範囲に revision 内に存在しない node/edge があります。",
                )
            if any(path_id not in view.edge_ids for path_id in view.allowed_path_ids):
                raise OntologyIntegrityError(
                    "PROFILE_PATH_OUTSIDE_SCOPE",
                    "許可した関係 path がプロファイル範囲外です。",
                )
            stored = _copy_model(view)
            if not stored.etag:
                stored.etag = _canonical_hash(stored.model_dump(mode="json", exclude={"etag"}))
            self._profile_views[stored.id] = stored
            return _copy_model(stored)

    def get_revision(self, revision_id: str) -> OntologyRevision:
        with self._lock:
            return _copy_model(self._require_revision(revision_id))

    def get_profile_view(self, view_id: str) -> ProfileOntologyView:
        with self._lock:
            return _copy_model(self._require_profile_view(view_id))

    # --- Query intent / session ------------------------------------------------------------

    def get_session(self, session_id: str) -> QuerySession:
        with self._lock:
            return _copy_model(self._require_session(session_id))

    def restore_session(self, session: QuerySession) -> QuerySession:
        """永続化済み session を replay せず、その version 履歴ごと復元する。"""

        with self._lock:
            if session.id in self._sessions:
                raise OntologyVersionConflictError(
                    "QUERY_SESSION_ALREADY_EXISTS",
                    "同じ query session ID は復元できません。",
                )
            return self.replace_session(session)

    def replace_session(self, session: QuerySession) -> QuerySession:
        """永続 store の最新 snapshot で in-memory session cache を置き換える。"""

        with self._lock:
            revision = self._require_revision(session.ontology_revision_id)
            view = self._require_profile_view(session.profile_view_id)
            if view.profile_id != session.profile_id:
                raise OntologyIntegrityError(
                    "RESTORED_SESSION_PROFILE_MISMATCH",
                    "永続化 session とプロファイル範囲が一致しません。",
                )
            if view.ontology_revision_id != revision.id:
                raise OntologyIntegrityError(
                    "RESTORED_SESSION_REVISION_MISMATCH",
                    "永続化 session と Ontology revision が一致しません。",
                )
            if session.intents:
                self._current_intent(session)
            if session.current_sql_artifact_id is not None:
                self._current_artifact(session)
            self._sessions[session.id] = _copy_model(session)
            return _copy_model(session)

    def create_requirement_session(
        self,
        request: QuerySessionCreate,
        *,
        draft: SqlRequirementDraft,
        usage: RunModelUsage | None = None,
    ) -> QuerySession:
        """回答前の確認（guided）の session を作る（質問の解釈の intent は持たない。#1439）。

        `usage` は下書きの LLM の呼び出しの利用量（#3552）。
        """

        with self._lock:
            view = self._require_profile_view(request.profile_view_id)
            if view.archived:
                raise OntologyGateBlockedError(
                    "PROFILE_VIEW_ARCHIVED",
                    "アーカイブ済みのプロファイル範囲は利用できません。",
                )
            if request.profile_id != view.profile_id:
                raise OntologyIntegrityError(
                    "PROFILE_VIEW_MISMATCH",
                    "指定した業務プロファイルとオントロジー範囲が一致しません。",
                )
            if request.ontology_revision_id != view.ontology_revision_id:
                raise OntologyIntegrityError(
                    "ONTOLOGY_REVISION_MISMATCH",
                    "指定した Ontology revision とプロファイル範囲が一致しません。",
                )
            self._require_revision(request.ontology_revision_id)
            session = QuerySession(
                id=f"query_session_{uuid4().hex}",
                profile_id=request.profile_id,
                profile_view_id=request.profile_view_id,
                ontology_revision_id=request.ontology_revision_id,
                business_release_id=request.business_release_id,
                status=QuerySessionStatus.AWAITING_INTENT_CONFIRMATION,
                original_question=request.question,
                current_intent_version=1,
                intents=[],
                clarification_mode=ClarificationMode.GUIDED,
                requirement=_copy_model(draft),
                requirement_usage=usage,
                actor_user_uuid=request.actor_user_uuid,
                actor_is_system_admin=request.actor_is_system_admin,
            )
            self._sessions[session.id] = session
            return _copy_model(session)

    def update_requirement(
        self,
        session_id: str,
        *,
        base_version: int,
        draft: SqlRequirementDraft,
        answer: RequirementAnswerRecord,
        review_round: int,
        usage: RunModelUsage | None = None,
    ) -> QuerySession:
        """回答（と LLM の再検査）で更新した下書きを、新しい版として保存する。

        `usage` は再検査の LLM の呼び出しの利用量で、session の利用量に足す（#3552）。
        """

        with self._lock:
            session = self._require_session(session_id)
            self._assert_session_mutable(session)
            if session.clarification_mode != ClarificationMode.GUIDED:
                raise OntologyStateConflictError(
                    "GUIDED_CLARIFICATION_NOT_ENABLED",
                    "この query session では AI 要件確認を開始していません。",
                )
            if base_version != session.current_intent_version:
                raise OntologyVersionConflictError(
                    "INTENT_VERSION_CONFLICT",
                    "確認の内容が別の操作で更新されています。最新版を再読込してください。",
                )
            session.requirement = _copy_model(draft)
            session.requirement_answers.append(_copy_model(answer))
            session.requirement_review_round = review_round
            session.requirement_usage = add_run_usage(session.requirement_usage, usage)
            session.current_intent_version = base_version + 1
            session.updated_at = utc_now()
            return _copy_model(session)

    def apply_requirement(self, session_id: str, *, base_version: int) -> QuerySession:
        """確認した要件を SQL の生成に反映し、session を閉じる（以後は回答できない）。"""

        with self._lock:
            session = self._require_session(session_id)
            self._assert_session_mutable(session)
            if (
                session.clarification_mode != ClarificationMode.GUIDED
                or session.requirement is None
            ):
                raise OntologyStateConflictError(
                    "GUIDED_CLARIFICATION_NOT_ENABLED",
                    "この query session では AI 要件確認を開始していません。",
                )
            if base_version != session.current_intent_version:
                raise OntologyVersionConflictError(
                    "INTENT_VERSION_CONFLICT",
                    "確認の内容が別の操作で更新されています。最新版を再読込してください。",
                )
            now = utc_now()
            session.status = QuerySessionStatus.DONE
            session.requirement_applied_at = now
            session.updated_at = now
            return _copy_model(session)

    def cancel_session(self, session_id: str) -> QuerySession:
        """利用者が終了した未実行 session を明示的な終端状態へ遷移させる。"""

        with self._lock:
            session = self._require_session(session_id)
            if session.status == QuerySessionStatus.CANCELLED:
                return _copy_model(session)
            if session.status in {QuerySessionStatus.EXECUTING, QuerySessionStatus.DONE}:
                raise OntologyStateConflictError(
                    "SESSION_CANNOT_BE_CANCELLED",
                    "実行中または完了済みの query session は終了できません。",
                )
            session.status = QuerySessionStatus.CANCELLED
            session.cancelled_at = utc_now()
            session.updated_at = utc_now()
            return _copy_model(session)

    # --- SQL semantic graph / validation / confirmation ----------------------------------

    # --- Improvement proposal --------------------------------------------------------------

    def create_build_proposal(
        self,
        *,
        session_id: str,
        profile_id: str,
        base_revision_id: str,
        title_ja: str,
        description_ja: str,
        kind: OntologyProposalKind,
        proposal_payload: OntologyProposalPayload | None = None,
    ) -> OntologyProposal:
        """AI 構築 job 由来の proposal。query session に紐づかない
        (session_id は ``ontology_build:{job_id}`` の予約プレフィクス)。"""

        with self._lock:
            proposal = OntologyProposal(
                id=f"ontology_proposal_{uuid4().hex}",
                session_id=session_id,
                profile_id=profile_id,
                base_revision_id=base_revision_id,
                title_ja=title_ja,
                description_ja=description_ja,
                kind=kind,
                proposal_payload=proposal_payload or OntologyProposalPayload(kind=kind),
            )
            self._proposals[proposal.id] = proposal
            return _copy_model(proposal)

    def get_proposal(self, proposal_id: str) -> OntologyProposal:
        with self._lock:
            proposal = self._proposals.get(proposal_id)
            if proposal is None:
                raise OntologyNotFoundError(
                    "ONTOLOGY_PROPOSAL_NOT_FOUND", "Ontology 改善提案が見つかりません。"
                )
            return _copy_model(proposal)

    def list_proposals_by_profile(self, profile_id: str) -> list[OntologyProposal]:
        with self._lock:
            return sorted(
                (
                    _copy_model(proposal)
                    for proposal in self._proposals.values()
                    if proposal.profile_id == profile_id
                    and proposal.status != OntologyProposalStatus.SUPERSEDED
                ),
                key=lambda proposal: (proposal.created_at, proposal.id),
                reverse=True,
            )

    def supersede_proposals_by_profile(self, profile_id: str) -> list[OntologyProposal]:
        """当該 profile の全提案を SUPERSEDED にし、変更分のコピーを返す。

        新規 AI 構築のたびにレビュー一覧をリセットするための一括処理。永続化は
        呼び出し側(runtime)が返却した各提案を upsert して durable 化する。
        """

        with self._lock:
            changed: list[OntologyProposal] = []
            for proposal in self._proposals.values():
                if (
                    proposal.profile_id == profile_id
                    and proposal.status != OntologyProposalStatus.SUPERSEDED
                ):
                    proposal.status = OntologyProposalStatus.SUPERSEDED
                    changed.append(_copy_model(proposal))
            return changed

    def update_proposal(self, proposal: OntologyProposal) -> OntologyProposal:
        with self._lock:
            if proposal.id not in self._proposals:
                raise OntologyNotFoundError(
                    "ONTOLOGY_PROPOSAL_NOT_FOUND", "Ontology 改善提案が見つかりません。"
                )
            self._proposals[proposal.id] = _copy_model(proposal)
            return _copy_model(proposal)

    def restore_proposal(self, proposal: OntologyProposal) -> OntologyProposal:
        """監査用 proposal と session の参照を永続化 store から復元する。"""

        with self._lock:
            if proposal.id in self._proposals:
                raise OntologyVersionConflictError(
                    "ONTOLOGY_PROPOSAL_ALREADY_EXISTS",
                    "同じ Ontology 改善提案 ID は復元できません。",
                )
            return self.replace_proposal(proposal)

    def replace_proposal(self, proposal: OntologyProposal) -> OntologyProposal:
        """永続 store の最新 snapshot で in-memory proposal cache を置き換える。"""

        with self._lock:
            # AI 構築 job 由来の proposal は query session に紐づかないため
            # session binding 検証をスキップして復元する。
            if proposal.session_id.startswith("ontology_build:"):
                self._proposals[proposal.id] = _copy_model(proposal)
                return _copy_model(proposal)
            session = self._require_session(proposal.session_id)
            if (
                proposal.profile_id != session.profile_id
                or proposal.base_revision_id != session.ontology_revision_id
            ):
                raise OntologyIntegrityError(
                    "RESTORED_PROPOSAL_BINDING_MISMATCH",
                    "永続化された改善提案と query session の binding が一致しません。",
                )
            self._proposals[proposal.id] = _copy_model(proposal)
            if proposal.id not in session.proposal_ids:
                session.proposal_ids.append(proposal.id)
            return _copy_model(proposal)

    # --- Internal --------------------------------------------------------------------------

    @staticmethod
    def _assert_session_mutable(session: QuerySession) -> None:
        if (
            session.status == QuerySessionStatus.CANCELLED
            and session.error_code == QUERY_SESSION_EXPIRED_CODE
        ):
            raise OntologyStateConflictError(
                QUERY_SESSION_EXPIRED_CODE, QUERY_SESSION_EXPIRED_MESSAGE_JA
            )
        if session.status in {
            QuerySessionStatus.EXECUTING,
            QuerySessionStatus.DONE,
            QuerySessionStatus.ERROR,
            QuerySessionStatus.CANCELLED,
        }:
            raise OntologyStateConflictError(
                "SESSION_NOT_MUTABLE", "実行中または終了済みの query session は変更できません。"
            )

    @staticmethod
    def _current_intent(session: QuerySession) -> Any:
        intent = next(
            (
                item
                for item in reversed(session.intents)
                if item.version == session.current_intent_version
            ),
            None,
        )
        if intent is None:
            raise OntologyIntegrityError(
                "CURRENT_INTENT_NOT_FOUND", "現在の質問解釈 version が見つかりません。"
            )
        return intent

    @staticmethod
    def _current_artifact(session: QuerySession) -> SqlArtifact:
        artifact = next(
            (
                item
                for item in reversed(session.sql_artifacts)
                if item.id == session.current_sql_artifact_id
            ),
            None,
        )
        if artifact is None:
            raise OntologyIntegrityError(
                "CURRENT_SQL_ARTIFACT_NOT_FOUND", "現在の SQL artifact が見つかりません。"
            )
        return artifact

    def _require_revision(self, revision_id: str) -> OntologyRevision:
        revision = self._revisions.get(revision_id)
        if revision is None:
            raise OntologyNotFoundError(
                "ONTOLOGY_REVISION_NOT_FOUND", "指定した Ontology revision が見つかりません。"
            )
        return revision

    def _require_profile_view(self, view_id: str) -> ProfileOntologyView:
        view = self._profile_views.get(view_id)
        if view is None:
            raise OntologyNotFoundError(
                "PROFILE_ONTOLOGY_VIEW_NOT_FOUND",
                "指定したプロファイル範囲が見つかりません。",
            )
        return view

    def _require_session(self, session_id: str) -> QuerySession:
        session = self._sessions.get(session_id)
        if session is None:
            raise OntologyNotFoundError(
                "QUERY_SESSION_NOT_FOUND", "指定した query session が見つかりません。"
            )
        return session


__all__ = [
    "BUSINESS_SCOPE_CHANGED_CODE",
    "BUSINESS_SCOPE_CHANGED_MESSAGE_JA",
    "OntologyGateBlockedError",
    "OntologyIntegrityError",
    "OntologyNotFoundError",
    "OntologyQuerySessionService",
    "OntologyServiceError",
    "OntologyStateConflictError",
    "OntologyVersionConflictError",
    "compute_schema_fingerprint",
    "stable_physical_node_id",
]
