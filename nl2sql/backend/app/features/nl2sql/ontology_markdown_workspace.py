"""意味層の JSON の下書きを唯一の編集元とする準備・確認・原子的公開。"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Iterable, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel

from app.security.permissions import SQL_EXECUTE_PERMISSION
from app.security.request_actor import actor_scope
from app.settings import get_settings

from .models import OntologyPublicationStatus
from .ontology_definition_service import definition_fingerprint, profile_ontology_session_id
from .ontology_definition_workspace import (
    ProfileOntologyWorkspaceService,
    authorize_definition_operation,
)
from .ontology_definitions import (
    DefinitionDataValidationRequest,
)
from .ontology_models import OntologyPublishJob, OntologyReasoningStatus, OntologyRevisionStatus
from .ontology_service import (
    OntologyGateBlockedError,
    OntologyNotFoundError,
    OntologyVersionConflictError,
)
from .ontology_store import OntologyVersionConflict, stable_ontology_id

# 公開版を無効にするのは、定義の検証結果が変わりうる変更(対象 object・列・型・制約・関係)だけ。
# 統計(row_count)・コメント・業務名や Profile の用語集・etag の更新では SQL 生成を止めない。
# 名前だけの変更でも止めない(#7703)。表を同じ形で作り直すと、Oracle が付ける制約名(`SYS_C…`)は
# 変わる。制約名は constraint_name と、関係の id・description_ja に入る。name は Profile の名前、
# ほかの id は Profile の ID とビューの依存(両端の object は別に残る)。
_SCHEMA_SCOPE_VOLATILE_KEYS = frozenset(
    {"row_count", "comment", "logical_name", "constraint_name", "id", "description_ja", "name"}
)


def _schema_scope_value(value: Any) -> Any:
    """公開版と比べる schema context の中身。制約と関係は名前でなく中身で並べる。"""

    if isinstance(value, dict):
        return {
            key: _schema_scope_value(item)
            for key, item in value.items()
            if key not in _SCHEMA_SCOPE_VOLATILE_KEYS
        }
    if isinstance(value, list):
        items = [_schema_scope_value(item) for item in value]
        # 制約の列(文字列の並び)は順序に意味がある。表の列と結合の条件は ordinal が順序を持つ。
        if items and isinstance(items[0], dict):
            items.sort(key=lambda item: json.dumps(item, ensure_ascii=False, sort_keys=True))
        return items
    return value


REPUBLISH_NOTICE = (
    "旧公開版の業務情報を使用するには、管理画面で公開の準備と再公開を行ってください。"
)
PREPARATION = "ontology_markdown_preparation"
SNAPSHOT = "ontology_markdown_snapshot"
HEAD = "ontology_markdown_head"
logger = logging.getLogger(__name__)
_preparation_lock = threading.Lock()
# inprocess の確認は、配備の worker と同じく 1 件ずつ動かす（#7613）。
_preparation_run_lock = threading.Lock()
_inprocess_preparations: dict[tuple[int, str], tuple[MarkdownOntologyWorkspace, str]] = {}


def shutdown_markdown_preparations(runtime: Any) -> None:
    """このプロセスが開始した解析だけを終了扱いにする。DB I/O は off-loop。"""
    with _preparation_lock:
        owned = [
            (key, entry) for key, entry in _inprocess_preparations.items() if key[0] == id(runtime)
        ]
    for (_, identity), (workspace, profile_id) in owned:
        try:
            workspace._fail_preparation(
                profile_id,
                identity,
                "PREPARATION_INTERRUPTED",
                "サーバーの再起動により下書きの確認が中断されました。"
                "再度公開前の確認を実行してください。",
            )
        except Exception as exc:
            logger.error(
                "公開準備の中断状態を保存できませんでした。次回取得時に実行期限を確認します。",
                extra={"job_id": identity, "error_type": type(exc).__name__},
            )


def now() -> str:
    return datetime.now(UTC).isoformat()


def republish_finding() -> dict[str, str]:
    return {
        "severity": "info",
        "code": "ONTOLOGY_REPUBLISH_RECOMMENDED",
        "field": "layer_json",
        "message_ja": REPUBLISH_NOTICE,
    }


class MarkdownPrepareRequest(BaseModel):
    draft_etag: str


class MarkdownConfirmRequest(BaseModel):
    preparation_id: str
    draft_etag: str
    expected_head: str = ""
    confirmed: Literal[True]


class MarkdownOntologyWorkspace(ProfileOntologyWorkspaceService):
    def head(self, profile_id: str) -> dict[str, Any]:
        record = self.store.get_artifact(stable_ontology_id(HEAD, profile_id))
        if not record:
            return {"snapshot_id": "", "etag": ""}
        value = json.loads(self.checked_document(profile_id, record, HEAD)["content"])
        return {**value, "etag": record["etag"]}

    def published_snapshot_id(self, profile_id: str) -> str:
        """公開中の snapshot の ID（無ければ空）。`head` と同じ検証で、成果物を 1 回だけ読む。

        ジョブの準備の段階（公開版の確定）が使う。`head` は業務プロファイルの存在をオントロジーの
        runtime の lock の中で確かめ、同じ成果物をもう一度読むため、lock を持ったまま DB を読む
        別の処理を待つ（#1155）。業務プロファイルの存在は、ジョブが先に確かめている。
        """

        record = self.store.get_artifact(stable_ontology_id(HEAD, profile_id))
        if not record:
            return ""
        if (
            record.get("session_id") != profile_ontology_session_id(profile_id)
            or record.get("profile_id") != profile_id
            or record.get("artifact_type") != HEAD
        ):
            raise OntologyNotFoundError("ONTOLOGY_ARTIFACT_NOT_FOUND", "成果物が見つかりません。")
        return str(json.loads(record["content"]).get("snapshot_id") or "")

    def snapshot(self, profile_id: str, snapshot_id: str = "") -> dict[str, Any] | None:
        identity = snapshot_id or self.head(profile_id)["snapshot_id"]
        if not identity:
            return None
        return self.snapshot_from_record(profile_id, self.document(profile_id, identity, SNAPSHOT))

    def management_snapshot(self, profile_id: str, snapshot_id: str = "") -> dict[str, Any] | None:
        identity = snapshot_id or self.head(profile_id)["snapshot_id"]
        if not identity:
            return None
        value = self._read(profile_id, identity, SNAPSHOT)
        management: dict[str, Any] = value.pop("management", {})
        if "id" in management:
            return management
        return {**value, **management}

    def publication_diagnostics(self, profile_id: str, snapshot_id: str) -> dict[str, Any]:
        snapshot = self.management_snapshot(profile_id, snapshot_id)
        if snapshot is None:
            raise OntologyNotFoundError("ONTOLOGY_ARTIFACT_NOT_FOUND", "成果物が見つかりません。")
        return self._snapshot_diagnostics(profile_id, snapshot)

    def _snapshot_diagnostics(self, profile_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        source = snapshot
        # 旧公開版は保存済み preparation から読む。再解析・再検証はしない。
        if (
            "findings" not in source
            and snapshot.get("preparation_id")
            and self.store.get_artifact(snapshot["preparation_id"])
        ):
            source = self._read(profile_id, snapshot["preparation_id"], PREPARATION)
        findings = list(source.get("findings", []))
        if not snapshot["id"].startswith(SNAPSHOT + "_split_"):
            findings.append(republish_finding())
        return {
            "snapshot_id": snapshot["id"],
            "display_version": snapshot["display_version"],
            "published_at": snapshot["published_at"],
            "available": "findings" in source or bool(findings),
            "findings": findings,
            "data_report": source.get("data_report"),
        }

    def snapshot_from_record(self, profile_id: str, record: dict[str, Any]) -> dict[str, Any]:
        """読み済みの snapshot の成果物を、`snapshot` と同じ検証で値にする（同じ行を読み直さない）。

        公開の snapshot は大きい（共有の DB で約 12 MB、読み取りに約 5 秒）。ジョブの準備の段階が
        種類の判定と本文で 2 回読まないため（#1155）。
        """

        from .models import SchemaCatalog, SchemaColumn, SchemaTable
        from .object_identity import normalize_object_part
        from .ontology_catalog import build_schema_ontology
        from .ontology_semantic_build import legacy_public_layer, runtime_projection
        from .ontology_semantic_graph import semantic_graph

        checked = self.checked_document(profile_id, record, SNAPSHOT)
        value = self._value(checked)
        if value["id"] != checked["artifact_id"] or value.get("profile_id") != profile_id:
            raise OntologyNotFoundError("ONTOLOGY_ARTIFACT_NOT_FOUND", "成果物が見つかりません。")
        if value["id"].startswith(SNAPSHOT + "_split_"):
            return self._runtime_fields(value)
        schema_text = self.scope_is_current(
            profile_id, value.get("profile_hash", ""), value.get("schema_hash", "")
        )
        if not schema_text:
            raise OntologyGateBlockedError("ONTOLOGY_REBUILD_REQUIRED", REPUBLISH_NOTICE)
        schema = json.loads(schema_text)
        objects = schema.get("objects", [])
        if not objects:
            raise OntologyGateBlockedError("ONTOLOGY_REBUILD_REQUIRED", REPUBLISH_NOTICE)
        layer = runtime_projection(legacy_public_layer(schema, [], "", []), schema)
        tables = [
            SchemaTable(
                owner=normalize_object_part(obj["owner"]),
                table_name=normalize_object_part(obj["object_name"]),
                logical_name=normalize_object_part(obj["object_name"]),
                table_type=obj["object_type"].lower(),
                columns=[
                    SchemaColumn(
                        column_name=normalize_object_part(c["column"]),
                        logical_name=normalize_object_part(c["column"]),
                        data_type=c["data_type"],
                        nullable=c["nullable"],
                    )
                    for c in obj["columns"]
                ],
            )
            for obj in objects
        ]
        physical = build_schema_ontology(
            SchemaCatalog(refreshed_at="", tables=tables), revision_id=value["id"]
        )
        graph = semantic_graph(physical, layer, value["id"])
        published_at = datetime.fromisoformat(value["published_at"])
        for item in [*graph.nodes, *graph.edges]:
            item.provenance.observed_at = published_at
        graph.revision = graph.revision.model_copy(
            update={
                "status": OntologyRevisionStatus.PUBLISHED,
                "version": value["display_version"],
                "published_at": published_at,
                "created_at": published_at,
            }
        )
        return {
            **self._runtime_fields(
                {
                    **value,
                    "graph": graph.model_dump(mode="json"),
                    "semantic_layer": layer.model_dump(mode="json"),
                }
            ),
            "republish_notice": REPUBLISH_NOTICE,
        }

    @staticmethod
    def _runtime_fields(value: dict[str, Any]) -> dict[str, Any]:
        # 未知の診断・索引・根拠を後から追加しても問い合わせには渡らない。
        fields = (
            "id",
            "profile_id",
            "profile_hash",
            "schema_hash",
            "display_version",
            "published_at",
            "source_revision_id",
            "graph",
            "semantic_layer",
        )
        return {
            **{k: value[k] for k in fields},
            "table_keys": value.get("table_keys") or {},
            "definitions": [],
            "artifacts": {},
        }

    def _read(self, profile_id: str, identity: str, kind: str) -> dict[str, Any]:
        return self._value(self.document(profile_id, identity, kind))

    @staticmethod
    def _value(record: dict[str, Any]) -> dict[str, Any]:
        value = dict(json.loads(record["content"]))
        if definition_fingerprint(value) != record["content_hash"]:
            raise OntologyGateBlockedError(
                "ARTIFACT_HASH_MISMATCH", "成果物の整合性を確認できません。"
            )
        return value

    def _scope(self, profile_id: str) -> tuple[str, str, str]:
        profile = self.runtime._strict_profile(profile_id)
        prepared = self.runtime.prepare_build_schema_context(profile_id)
        if prepared.errors:
            raise OntologyGateBlockedError(
                "ONTOLOGY_SCOPE_INVALID", "業務プロファイルの Schema を確認してください。"
            )
        schema = str(prepared.schema_context)
        return (
            definition_fingerprint(
                {
                    "allowed_tables": sorted(profile.allowed_tables),
                    "allowed_views": sorted(profile.allowed_views),
                }
            ),
            definition_fingerprint(_schema_scope_value(json.loads(schema))),
            schema,
        )

    def scope_is_current(self, profile_id: str, profile_hash: str, schema_hash: str) -> str:
        """保存時の指紋が現在の scope と一致すれば schema context を返す(不一致は空文字)。"""
        current_profile, current_schema, schema = self._scope(profile_id)
        return schema if (profile_hash, schema_hash) == (current_profile, current_schema) else ""

    def publication_status(
        self, profile_id: str, head: Mapping[str, Any]
    ) -> OntologyPublicationStatus:
        """公開版が今の範囲で使えるかを、SQL 生成と同じ照合で求める（#7701）。

        指紋は公開中の版の目印から読む。一覧で公開版の本文（大きい）を読まないため。
        """
        if not head.get("snapshot_id"):
            return "none"
        try:
            current = self.scope_is_current(
                profile_id, str(head.get("profile_hash", "")), str(head.get("schema_hash", ""))
            )
        except OntologyGateBlockedError:
            return "unresolved"
        return "current" if current else "changed"

    def publication_statuses(
        self, profile_ids: Iterable[str]
    ) -> dict[str, OntologyPublicationStatus]:
        """業務プロファイルの一覧の分をまとめて求める（公開中の版の目印は 1 回で読む）。"""
        heads = {
            str(record["profile_id"]): json.loads(record["content"])
            for record in self.store.list_documents("artifacts", {"artifact_type": HEAD})
        }
        return {
            profile_id: self.publication_status(profile_id, heads[profile_id])
            for profile_id in profile_ids
            if profile_id in heads
        }

    def _write(
        self, profile_id: str, identity: str, kind: str, value: dict[str, Any]
    ) -> dict[str, Any]:
        current = self.store.get_artifact(identity)
        self.store.save_artifact(
            self.artifact(profile_id, identity, kind, value),
            expected_etag=str(current["etag"]) if current else None,
        )
        return value

    def _draft(self, profile_id: str, etag: str) -> Any:
        state = self.runtime.ontology_markdown_state(profile_id)
        if (
            not state.draft_revision
            or not state.draft_layer_json.strip()
            or state.draft_etag != etag
        ):
            raise OntologyVersionConflictError(
                "SEMANTIC_LAYER_DRAFT_CHANGED",
                "下書きが変更されました。保存して再確認してください。",
            )
        return state

    def prepare(self, profile_id: str, etag: str, key: str, actor: Any) -> dict[str, Any]:
        who = authorize_definition_operation(profile_id, actor)
        state = self._draft(profile_id, etag)
        doc = self.runtime._markdown_artifact_for_revision(
            profile_id=profile_id,
            revision_id=state.draft_revision.id,
            artifact_type="ontology_markdown_draft",
        )
        if not doc or "semantic_table_fingerprints" not in doc:
            raise OntologyGateBlockedError(
                "ONTOLOGY_REBUILD_REQUIRED",
                "旧形式の下書きは、オントロジーを再構築してから公開してください。",
            )
        kind = PREPARATION + "_management"
        identity = stable_ontology_id(kind, profile_id, who, key)
        previous = self.store.get_artifact(identity)
        if previous:
            value = self.preparation(profile_id, identity)
            if value["draft_etag"] != etag:
                raise OntologyVersionConflictError(
                    "IDEMPOTENCY_KEY_REUSED", "同じキーを別の下書きに使用できません。"
                )
            return value
        profile_hash, schema_hash, schema = self._scope(profile_id)
        source = self.runtime.ontology_revision(state.draft_revision.id)
        value = dict(
            id=identity,
            profile_id=profile_id,
            actor=who,
            status="queued",
            draft_etag=etag,
            source_revision_id=source.revision.id,
            display_version=state.draft_version or source.revision.version,
            layer_json=state.draft_layer_json,
            layer_json_hash=definition_fingerprint(state.draft_layer_json),
            profile_hash=profile_hash,
            schema_hash=schema_hash,
            schema=schema,
            published_inputs=(doc or {}).get("published_inputs", {}),
            expected_head=self.head(profile_id)["snapshot_id"],
            created_at=now(),
            deadline_at=self._new_deadline(),
            findings=[],
            suggestions=[],
            differences=[],
            definitions=[],
            coverage=[],
            error_message_ja="",
        )
        from app.security.request_actor import current_actor_user_uuid

        value["semantic_actor"] = current_actor_user_uuid()
        value["semantic_table_fingerprints"] = doc["semantic_table_fingerprints"]
        self._write(profile_id, identity, PREPARATION, value)
        self.store.save_job(
            {
                "job_id": identity,
                "job_type": "markdown_prepare",
                "profile_id": profile_id,
                "status": "queued",
                "payload": value,
            }
        )
        if get_settings().nl2sql_ontology_worker_mode == "inprocess":
            with _preparation_lock:
                _inprocess_preparations[(id(self.runtime), identity)] = (self, profile_id)
            threading.Thread(
                target=self._run_inprocess, args=(profile_id, identity), daemon=True
            ).start()
        return value

    def _run_inprocess(self, profile_id: str, identity: str) -> None:
        try:
            with _preparation_run_lock:
                self.run_preparation(profile_id, identity)
        except Exception as exc:
            logger.error(
                "公開準備の実行・保存に失敗しました。ジョブ ID で DB 接続ログを確認してください。",
                extra={
                    "job_id": identity,
                    "profile_id": profile_id,
                    "error_type": type(exc).__name__,
                },
            )
        finally:
            with _preparation_lock:
                _inprocess_preparations.pop((id(self.runtime), identity), None)

    def _preparation_record(
        self, profile_id: str, identity: str
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        record = self.document(profile_id, identity, PREPARATION)
        value = dict(json.loads(record["content"]))
        if definition_fingerprint(value) != record["content_hash"]:
            raise OntologyGateBlockedError(
                "ARTIFACT_HASH_MISMATCH", "成果物の整合性を確認できません。"
            )
        return record, value

    @staticmethod
    def _new_deadline() -> str:
        timeout = timedelta(seconds=get_settings().nl2sql_ontology_preparation_timeout_seconds)
        return (datetime.now(UTC) + timeout).isoformat()

    def _waits_inprocess(self, value: dict[str, Any]) -> bool:
        """この process で、前の確認が終わるのを待っているか。"""
        with _preparation_lock:
            owned = (id(self.runtime), value["id"]) in _inprocess_preparations
        return owned and value["status"] == "queued"

    @staticmethod
    def _remaining(value: dict[str, Any]) -> float:
        # 旧版の実行中レコードにも期限を適用し、強制終了後の孤児を取得時に収束させる。
        deadline = (
            datetime.fromisoformat(value["deadline_at"])
            if value.get("deadline_at")
            else datetime.fromisoformat(value["created_at"])
            + timedelta(seconds=get_settings().nl2sql_ontology_preparation_timeout_seconds)
        )
        return (deadline - datetime.now(UTC)).total_seconds()

    def _sync_preparation_job(self, profile_id: str, identity: str) -> None:
        # 別テーブルの job は成果物を正本として修復する。競合時は最新状態を読み直す。
        for _ in range(3):
            record, value = self._preparation_record(profile_id, identity)
            job = self.store.get_job(identity)
            status = {"ready": "succeeded", "published": "succeeded"}.get(
                value["status"], value["status"]
            )
            if not job or (job["status"] == status and job.get("payload") == value):
                return
            try:
                self.store.save_job(
                    {**job, "status": status, "payload": value}, expected_etag=job["etag"]
                )
            except OntologyVersionConflict:
                continue
            latest = self.store.get_artifact(identity)
            if latest and latest["etag"] == record["etag"]:
                return
        logger.warning(
            "公開準備ジョブの状態同期が競合しました。次回取得時に再確認します。",
            extra={"job_id": identity, "profile_id": profile_id},
        )

    def _fail_preparation(self, profile_id: str, identity: str, code: str, message: str) -> None:
        for _ in range(3):
            record, value = self._preparation_record(profile_id, identity)
            if value["status"] not in {"queued", "running"}:
                break
            value.update(
                status="failed", error_code=code, error_message_ja=message, finished_at=now()
            )
            try:
                self.store.save_artifact(
                    self.artifact(profile_id, identity, PREPARATION, value),
                    expected_etag=record["etag"],
                )
            except OntologyVersionConflict:
                continue
            logger.warning(
                message, extra={"job_id": identity, "profile_id": profile_id, "error_code": code}
            )
            break
        self._sync_preparation_job(profile_id, identity)

    def preparation(self, profile_id: str, identity: str) -> dict[str, Any]:
        value = self._read(profile_id, identity, PREPARATION)
        active = value["status"] in {"queued", "running"} and not self._waits_inprocess(value)
        if active and self._remaining(value) <= 0:
            self._fail_preparation(
                profile_id,
                identity,
                "PREPARATION_TIMEOUT",
                "下書きの確認が実行期限を超えました。"
                "Enterprise AI の接続・応答状況を確認し、再度公開前の確認を実行してください。",
            )
            value = self._read(profile_id, identity, PREPARATION)
        self._sync_preparation_job(profile_id, identity)
        return value

    def run_preparation(self, profile_id: str, identity: str) -> None:
        self.preparation(profile_id, identity)
        record, value = self._preparation_record(profile_id, identity)
        # 同時 claim や再配送で解析を再送しない。中断・期限切れは別の遷移で扱う。
        if value["status"] != "queued":
            return
        if self._waits_inprocess(value):
            value["deadline_at"] = self._new_deadline()  # 待った時間を実行の期限に入れない。
        value.update(status="running", started_at=now())
        try:
            record = self.store.save_artifact(
                self.artifact(profile_id, identity, PREPARATION, value),
                expected_etag=record["etag"],
            )
        except OntologyVersionConflict:
            return
        try:
            self._sync_preparation_job(profile_id, identity)
            logger.info(
                "公開準備を開始しました。意味層の下書きを確認します。",
                extra={
                    "job_id": identity,
                    "profile_id": profile_id,
                    "deadline_at": value.get("deadline_at"),
                },
            )
            if get_settings().app_auth_enabled and not get_settings().local_debug_enabled:
                from app.security.service import get_security_service

                authorize_definition_operation(
                    profile_id, get_security_service().principal_for_worker(value["actor"])
                )
            if "semantic_table_fingerprints" in value:
                from .ontology_semantic_build import semantic_worker_actor

                with semantic_worker_actor(profile_id, str(value.get("semantic_actor") or "")):
                    self._prepare_semantic(profile_id, value)
            else:
                raise OntologyGateBlockedError(
                    "ONTOLOGY_REBUILD_REQUIRED",
                    "旧形式の公開準備は再開できません。オントロジーを再構築してください。",
                )
        except Exception as exc:
            value["status"] = "failed"
            value["error_code"] = getattr(exc, "code", "PREPARATION_FAILED")
            value["error_message_ja"] = getattr(
                exc,
                "message_ja",
                "下書きの確認に失敗しました。"
                "Enterprise AI の接続・応答状況を確認し、再度公開前の確認を実行してください。",
            )
            logger.error(
                "公開準備の解析・検証に失敗しました。",
                extra={
                    "job_id": identity,
                    "profile_id": profile_id,
                    "error_code": value["error_code"],
                    "error_type": type(exc).__name__,
                },
            )
        # timeout / shutdown の状態を遅着結果で上書きしない。
        self.preparation(profile_id, identity)
        value["finished_at"] = now()
        try:
            self.store.save_artifact(
                self.artifact(profile_id, identity, PREPARATION, value),
                expected_etag=record["etag"],
            )
        except OntologyVersionConflict:
            logger.info(
                "中断・期限切れ後の公開準備結果を破棄しました。",
                extra={"job_id": identity, "profile_id": profile_id},
            )
            return
        self._sync_preparation_job(profile_id, identity)
        logger.info(
            "公開準備が終了しました。",
            extra={
                "job_id": identity,
                "profile_id": profile_id,
                "status": value["status"],
                "elapsed_seconds": (
                    datetime.now(UTC) - datetime.fromisoformat(value["started_at"])
                ).total_seconds(),
            },
        )

    def _prepare_semantic(self, profile_id: str, value: dict[str, Any]) -> None:
        from .ontology_semantic_build import check_confirmed_joins, scoped_tables
        from .ontology_semantic_layer import SemanticLayer, parse_layer
        from .ontology_semantic_review import review_items

        try:
            layer = parse_layer(value["layer_json"])
        except ValueError as exc:
            raise OntologyGateBlockedError("SEMANTIC_LAYER_INVALID", str(exc)) from exc
        tables, schema = scoped_tables(self.runtime, profile_id)
        check_confirmed_joins(layer, tables, schema, self.runtime.legacy_service)

        current = review_items(layer)
        prior = (
            self.management_snapshot(profile_id, value["expected_head"])
            if value["expected_head"]
            else None
        )
        before = (
            review_items(SemanticLayer.model_validate(prior["semantic_layer"]))
            if prior and prior.get("semantic_layer")
            else {}
        )
        value.update(
            semantic_layer=layer.model_dump(mode="json"),
            status="ready",
            definitions=list(current.values()),
            differences=[
                {"id": key, "before": before.get(key), "after": current.get(key)}
                for key in sorted(before.keys() | current.keys())
                if current.get(key) != before.get(key)
            ],
        )

    def validate_data(
        self, profile_id: str, identity: str, request: DefinitionDataValidationRequest, actor: Any
    ) -> dict[str, Any]:
        who = authorize_definition_operation(profile_id, actor, SQL_EXECUTE_PERMISSION)
        value = self.preparation(profile_id, identity)
        self._validate_confirmation(profile_id, value, value["draft_etag"])
        from .ontology_semantic_build import scoped_tables
        from .ontology_semantic_layer import SemanticLayer
        from .ontology_semantic_review import review_data

        with actor_scope(who, is_system_admin=bool(actor and actor.is_system_admin)):
            tables, _schema = scoped_tables(self.runtime, profile_id)
            report = review_data(
                self.runtime.legacy_service,
                SemanticLayer.model_validate(value["semantic_layer"]),
                tables,
                request,
                value["layer_json"],
            )
        self._validate_confirmation(profile_id, value, value["draft_etag"])
        value["data_report"] = report
        return self._write(profile_id, identity, PREPARATION, value)

    def _validate_confirmation(self, profile_id: str, value: dict[str, Any], etag: str) -> None:
        self._draft(profile_id, etag)
        if "semantic_table_fingerprints" not in value:
            raise OntologyGateBlockedError(
                "ONTOLOGY_REBUILD_REQUIRED",
                "旧形式の公開準備は公開できません。オントロジーを再構築してください。",
            )
        if (
            value["status"] != "ready"
            or not value.get("semantic_layer")
            or value["draft_etag"] != etag
            or value["expected_head"] != self.head(profile_id)["snapshot_id"]
            or not self.scope_is_current(profile_id, value["profile_hash"], value["schema_hash"])
        ):
            raise OntologyVersionConflictError(
                "SEMANTIC_LAYER_CONFIRMATION_STALE",
                "公開条件が変更されました。下書きを再確認してください。",
            )

    def publish(
        self, profile_id: str, request: MarkdownConfirmRequest, key: str, actor: Any
    ) -> OntologyPublishJob:
        who = authorize_definition_operation(profile_id, actor)
        kind = (
            SNAPSHOT + "_split"
            if request.preparation_id.startswith(PREPARATION + "_management_")
            else SNAPSHOT
        )
        identity = stable_ontology_id(kind, profile_id, who, key)
        prior = self.store.get_artifact(identity)
        if prior:
            snapshot = self.management_snapshot(profile_id, identity)
            if snapshot is None or snapshot["request"] != request.model_dump():
                raise OntologyVersionConflictError(
                    "IDEMPOTENCY_KEY_REUSED", "同じキーを別の公開に使用できません。"
                )
            return OntologyPublishJob.model_validate(snapshot["publish_job"])
        if kind != SNAPSHOT + "_split":
            raise OntologyGateBlockedError(
                "ONTOLOGY_REBUILD_REQUIRED", "管理用の下書きから公開の準備をやり直してください。"
            )
        value = self.preparation(profile_id, request.preparation_id)
        preparation_record = self.document(profile_id, request.preparation_id, PREPARATION)
        if preparation_record["content_hash"] != definition_fingerprint(value):
            raise OntologyVersionConflictError(
                "SEMANTIC_LAYER_CHECK_CHANGED", "検証結果が変更されました。再確認してください。"
            )
        if value.get("data_report", {}).get("errors", 0):
            raise OntologyGateBlockedError(
                "SEMANTIC_LAYER_DATA_VALIDATION_FAILED", "実データ検証のエラーを解決してください。"
            )
        if value["actor"] != who or request.expected_head != value["expected_head"]:
            raise OntologyVersionConflictError(
                "SEMANTIC_LAYER_CONFIRMATION_STALE", "この公開確認は無効です。"
            )
        self._validate_confirmation(profile_id, value, request.draft_etag)
        source = self.runtime.ontology_revision(value["source_revision_id"])
        from .ontology_semantic_build import (
            check_confirmed_joins,
            runtime_projection,
            scoped_tables,
        )
        from .ontology_semantic_graph import semantic_graph
        from .ontology_semantic_layer import SemanticLayer, layer_table_keys

        layer = SemanticLayer.model_validate(value["semantic_layer"])
        tables, schema = scoped_tables(self.runtime, profile_id)
        check_confirmed_joins(layer, tables, schema, self.runtime.legacy_service)
        graph = semantic_graph(source, layer, identity)
        graph = graph.model_copy(
            update={
                "revision": graph.revision.model_copy(
                    update={
                        "status": OntologyRevisionStatus.PUBLISHED,
                        "version": value["display_version"],
                        "etag": value["layer_json_hash"],
                        "published_at": datetime.now(UTC),
                        "reasoning_status": OntologyReasoningStatus.READY,
                    }
                )
            }
        )
        job = OntologyPublishJob(
            id=identity,
            revision_id=identity,
            requested_etag=request.draft_etag,
            profile_id=profile_id,
            status="succeeded",
            finished_at=datetime.now(UTC),
        )
        from .result_units import public_result_units, semantic_unit_review

        unit_definitions, reviews = semantic_unit_review(value["layer_json"], layer, who)
        snapshot = dict(
            unit_review_records=reviews,
            id=identity,
            profile_id=profile_id,
            layer_json=value["layer_json"],
            definitions=value["definitions"],
            layer_json_hash=value["layer_json_hash"],
            graph=graph.model_dump(mode="json"),
            display_version=value["display_version"],
            published_at=now(),
            profile_hash=value["profile_hash"],
            schema_hash=value["schema_hash"],
            preparation_id=value["id"],
            findings=value.get("findings", []),
            data_report=value.get("data_report"),
            source_revision_id=value["source_revision_id"],
            published_inputs=value.get("published_inputs", {}),
            request=request.model_dump(),
            publish_job=job.model_dump(mode="json"),
            artifacts={},
            semantic_layer=value["semantic_layer"],
            semantic_table_fingerprints=value["semantic_table_fingerprints"],
        )
        from .models import SchemaCatalog
        from .object_visibility import physical_catalog_table
        from .ontology_catalog import build_schema_ontology
        from .ontology_retrieval import embed_public_layer

        safe = runtime_projection(layer, schema)
        embed_public_layer(safe)
        physical = build_schema_ontology(
            SchemaCatalog(refreshed_at="", tables=[physical_catalog_table(t) for t in tables]),
            revision_id=identity,
        )
        runtime_graph = semantic_graph(physical, safe, identity)
        runtime_graph.revision = runtime_graph.revision.model_copy(
            update={
                "status": graph.revision.status,
                "version": graph.revision.version,
                "published_at": graph.revision.published_at,
                "reasoning_status": graph.revision.reasoning_status,
            }
        )
        management = snapshot
        snapshot = self._runtime_fields(
            {
                **management,
                "graph": runtime_graph.model_dump(mode="json"),
                "semantic_layer": safe.model_dump(mode="json"),
                # 生成用の表現は宣言した結合だけを持つので、確認した結合の基数から得た一意のキー
                # （表と列の名前だけ）を別に載せる。重複計数の検査だけが使い、モデルには渡さない
                # （#6480・D-6480）。
                "table_keys": {
                    name: sorted(sorted(key) for key in keys.confirmed)
                    for name, keys in layer_table_keys(layer).items()
                },
            }
        )
        snapshot["result_format_units"] = public_result_units(
            unit_definitions,
            management["unit_review_records"],
            safe.business_text,
            safe.qa_pairs,
            schema,
        )
        snapshot["management"] = management
        # expensive 検証後に再確認。draft artifact も CAS に含めて別 process の編集を検出。
        self._validate_confirmation(profile_id, value, request.draft_etag)
        head = self.head(profile_id)
        if head["snapshot_id"] != value["expected_head"]:
            raise OntologyVersionConflictError(
                "SEMANTIC_LAYER_CONFIRMATION_STALE", "公開版が変更されました。再確認してください。"
            )
        draft = self.runtime._markdown_artifact_for_revision(
            profile_id=profile_id,
            revision_id=value["source_revision_id"],
            artifact_type="ontology_markdown_draft",
        )
        if draft is None:
            raise OntologyNotFoundError("SEMANTIC_LAYER_DRAFT_MISSING", "下書きが見つかりません。")
        if definition_fingerprint(draft["content"]) != value["layer_json_hash"]:
            raise OntologyVersionConflictError(
                "SEMANTIC_LAYER_DRAFT_CHANGED", "下書きが変更されました。再確認してください。"
            )
        # 永続化前に graph の identity / endpoint / mapping を検証する。
        from .ontology_service import OntologyQuerySessionService

        validation_session = OntologyQuerySessionService()
        validation_session.register_revision(graph.revision, nodes=graph.nodes, edges=graph.edges)
        self.store.save_documents_atomic(
            "artifacts",
            [
                (dict(preparation_record), str(preparation_record["etag"])),
                (dict(draft), str(draft["etag"])),
                (self.artifact(profile_id, identity, SNAPSHOT, snapshot), None),
                (
                    self.artifact(
                        profile_id,
                        stable_ontology_id(HEAD, profile_id),
                        HEAD,
                        {
                            "snapshot_id": identity,
                            "profile_hash": value["profile_hash"],
                            "schema_hash": value["schema_hash"],
                        },
                    ),
                    head["etag"] or None,
                ),
            ],
        )
        # 公開後の graph は profile/head 読取時に同じ snapshot から登録する。
        return job
