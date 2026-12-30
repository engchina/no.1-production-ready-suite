"""Ontology query-session router runtime と persistence 接続のテスト。"""

from __future__ import annotations

import asyncio
import hashlib
import threading
from collections.abc import Mapping, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

import app.features.nl2sql.ontology_router as ontology_router_module
from app.features.nl2sql.models import (
    AllowedObjects,
    Nl2SqlProfile,
    PreviewData,
    PreviewRequest,
    QueryResults,
    SafetyReport,
    SchemaCatalog,
    SchemaCatalogHead,
    SchemaColumn,
    SchemaTable,
    StageTiming,
    TimingEnvelope,
)
from app.features.nl2sql.ontology_build import OntologyBuildService
from app.features.nl2sql.ontology_models import (
    ColumnQueryPolicy,
    OntologyEdge,
    OntologyEdgeKind,
    OntologyNode,
    OntologyNodeKind,
    OntologyProvenance,
    OntologyReviewStatus,
    OntologyRevisionStatus,
    OntologySourceDocument,
    OntologySourceKind,
    OntologySourceRole,
    OntologySourceStatus,
    PhysicalMapping,
)
from app.features.nl2sql.ontology_router import (
    OntologyApiRuntime,
    OntologyContextSearchRequest,
    OntologyDraftRequest,
    OntologyPublishRequest,
    ProfileOntologyViewPatch,
    QuerySessionApiCreate,
    router,
)
from app.features.nl2sql.ontology_service import (
    OntologyGateBlockedError,
    OntologyNotFoundError,
    OntologyVersionConflictError,
)
from app.features.nl2sql.ontology_sources import OntologySourceStorage
from app.features.nl2sql.ontology_store import (
    InMemoryOntologyStore,
    OntologyCollection,
    OntologyVersionConflict,
    stable_physical_id,
)
from app.features.nl2sql.sql_requirement import RequirementAiUnavailableError
from app.main import app
from app.security.domain import Principal
from app.settings import get_settings


class _FakeLegacyNl2SqlService:
    def __init__(self) -> None:
        self.profile = Nl2SqlProfile(
            id="sales",
            name="販売分析",
            allowed_tables=["APP.ORDERS"],
            default_row_limit=100,
        )
        self.catalog = SchemaCatalog(
            refreshed_at="2026-07-11T00:00:00Z",
            tables=[
                SchemaTable(
                    table_name="ORDERS",
                    logical_name="受注",
                    owner="APP",
                    comment="受注明細",
                    columns=[
                        SchemaColumn(
                            column_name="ID",
                            logical_name="受注 ID",
                            data_type="NUMBER",
                            nullable=False,
                        ),
                        SchemaColumn(
                            column_name="CUSTOMER_ID",
                            logical_name="顧客 ID",
                            data_type="NUMBER",
                            nullable=False,
                        ),
                        SchemaColumn(
                            column_name="AMOUNT",
                            logical_name="受注金額",
                            data_type="NUMBER",
                        ),
                    ],
                )
            ],
        )
        self.preview_requests: list[PreviewRequest] = []
        self.executed_sql: list[str] = []
        self.executed_row_limits: list[int | None] = []

    def _use_oracle_runtime(self) -> bool:
        return False

    def get_catalog(self) -> SchemaCatalog:
        return self.catalog

    def get_profile(self, profile_id: str) -> Nl2SqlProfile:
        if profile_id != self.profile.id:
            raise ValueError("profile not found")
        return self.profile

    def resolve_allowed_objects(
        self,
        profile_id: str,
        requested: AllowedObjects,
    ) -> AllowedObjects:
        self.get_profile(profile_id)
        if not requested.table_names:
            return AllowedObjects(table_names=["APP.ORDERS"], enforce_table_scope=True)
        accepted = [
            "APP.ORDERS"
            for name in requested.table_names
            if name.replace('"', "").upper() in {"ORDERS", "APP.ORDERS"}
        ]
        return AllowedObjects(
            table_names=accepted,
            columns={
                key: value
                for key, value in requested.columns.items()
                if key.replace('"', "").upper() in {"ORDERS", "APP.ORDERS"}
            },
            enforce_table_scope=True,
        )

    def preview(self, request: PreviewRequest) -> PreviewData:
        self.preview_requests.append(request)
        limit = request.row_limit
        sql = "SELECT COUNT(*) AS ORDER_COUNT FROM APP.ORDERS"
        if limit is not None:
            sql = f"{sql} FETCH FIRST {limit} ROWS ONLY"
        return PreviewData(
            sql=sql,
            executable_sql=sql,
            is_safe=True,
            row_limit=limit or 0,
            note="deterministic",
            engine_meta={
                "generation_elapsed_ms": 42,
            },
            timing=TimingEnvelope(
                created_at="2026-09-06T00:00:00+00:00",
                elapsed_ms=55,
                stage_timings=[StageTiming(stage="generate", elapsed_ms=55)],
            ),
        )

    def execute_sql(
        self,
        sql: str,
        allowed: AllowedObjects,
        row_limit: int | None,
    ) -> tuple[SafetyReport, str, QueryResults]:
        assert allowed.table_names == ["APP.ORDERS"]
        self.executed_sql.append(sql)
        self.executed_row_limits.append(row_limit)
        return (
            SafetyReport(
                is_safe=True,
                is_select_only=True,
                row_limit_applied=row_limit or 0,
                referenced_tables=["APP.ORDERS"],
            ),
            sql,
            QueryResults(columns=["ORDER_COUNT"], rows=[{"ORDER_COUNT": 3}], total=1),
        )


class _IncrementalCatalogLegacyService(_FakeLegacyNl2SqlService):
    uses_incremental_store = True

    def __init__(self) -> None:
        super().__init__()
        self.catalog_reads = 0
        self.head = SchemaCatalogHead(
            catalog_version=1,
            schema_fingerprint="catalog-head-fingerprint",
        )

    def get_catalog(self) -> SchemaCatalog:
        self.catalog_reads += 1
        return super().get_catalog()

    def get_catalog_head(self) -> SchemaCatalogHead:
        return self.head.model_copy(deep=True)


class _FakeOntologyEmbeddingClient:
    def is_configured(self) -> bool:
        return True

    def embed_texts(self, texts: list[str]) -> list[list[float]]:
        return [
            [1.0 if index == (len(text) % 8) else 0.0 for index in range(1536)] for text in texts
        ]


class _BatchRecordingStore(InMemoryOntologyStore):
    def __init__(self) -> None:
        super().__init__()
        self.individual_saves: list[OntologyCollection] = []
        self.atomic_saves: list[tuple[OntologyCollection, int]] = []

    def save_document(
        self,
        collection: OntologyCollection,
        document: Mapping[str, Any] | Any,
        *,
        expected_etag: str | None = None,
    ) -> dict[str, Any]:
        self.individual_saves.append(collection)
        return super().save_document(
            collection,
            document,
            expected_etag=expected_etag,
        )

    def save_documents_atomic(
        self,
        collection: OntologyCollection,
        documents: Sequence[tuple[Mapping[str, Any], str | None]],
    ) -> list[dict[str, Any]]:
        self.atomic_saves.append((collection, len(documents)))
        return super().save_documents_atomic(collection, documents)


class _OnePublishedEnforcingStore(InMemoryOntologyStore):
    """Oracle の active published unique index をテスト内で再現する store。"""

    def save_documents_atomic(
        self,
        collection: OntologyCollection,
        documents: Sequence[tuple[Mapping[str, Any], str | None]],
    ) -> list[dict[str, Any]]:
        if collection == "revisions":
            statuses = {
                str(document["revision_id"]): str(document["status"])
                for document in self.list_documents("revisions")
            }
            for document, _expected_etag in documents:
                revision_id = str(document["revision_id"])
                next_status = str(document["status"])
                if next_status == OntologyRevisionStatus.PUBLISHED.value:
                    active_revision_ids = [
                        current_revision_id
                        for current_revision_id, current_status in statuses.items()
                        if current_revision_id != revision_id
                        and current_status == OntologyRevisionStatus.PUBLISHED.value
                    ]
                    if active_revision_ids:
                        raise OntologyVersionConflict(
                            "An Ontology document was concurrently created."
                        )
                statuses[revision_id] = next_status
        return super().save_documents_atomic(collection, documents)


@pytest.fixture
def runtime(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService]:
    # 既存の query-session 単体テストは Profile 確認以外を検証する。確認ゲートは専用テストで
    # 既定 true のまま検証する。
    store = InMemoryOntologyStore()
    legacy = _FakeLegacyNl2SqlService()
    return OntologyApiRuntime(legacy_service=legacy, store=store), store, legacy


def _principal_with_permissions(permissions: set[str]) -> Principal:
    return Principal(
        user_uuid="user-1",
        login_user_id="user1",
        display_name="利用者",
        status="ACTIVE",
        force_password_change=False,
        role_codes=["ANALYST"],
        permissions=permissions,
        data_entitlements=[],
        allowed_profile_ids={"sales"},
        session_id="session-1",
        csrf_token_hash="csrf",
    )


def _request_with_principal(principal: Principal | None) -> Any:
    return SimpleNamespace(state=SimpleNamespace(principal=principal))


def _source_document(
    source_id: str,
    filename: str,
    *,
    profile_id: str = "sales",
    content: bytes = b"# rules",
    source_role: OntologySourceRole = OntologySourceRole.SOURCE,
) -> OntologySourceDocument:
    return OntologySourceDocument(
        id=source_id,
        profile_id=profile_id,
        filename=filename,
        media_type="text/markdown",
        size_bytes=len(content),
        sha256=hashlib.sha256(content).hexdigest(),
        storage_uri=f"memory://{profile_id}/{source_id}",
        status=OntologySourceStatus.STORED,
        source_role=source_role,
    )


def test_router_declares_complete_profile_view_api() -> None:
    declared_paths = {str(getattr(route, "path", "")) for route in router.routes}
    # 「回答前の確認」の画面専用の API は無い（D-7445）。
    assert not any("query-sessions" in path for path in declared_paths)
    assert "/nl2sql/profiles/{profile_id}/ontology-view" in declared_paths
    assert "/nl2sql/profiles/{profile_id}/ontology-view/materialize" in declared_paths
    assert "/nl2sql/ontology/revisions" in declared_paths
    assert "/nl2sql/ontology/revisions/current" in declared_paths
    assert "/nl2sql/ontology/revisions/{revision_id}/drafts" in declared_paths
    assert "/nl2sql/ontology/revisions/{revision_id}/publish" not in declared_paths
    assert "/nl2sql/profiles/{profile_id}/ontology-source-documents" in declared_paths
    assert (
        "/nl2sql/profiles/{profile_id}/ontology-source-documents/{source_document_id}"
        in declared_paths
    )


def test_initial_profile_view_persists_graph_in_collection_batches() -> None:
    store = _BatchRecordingStore()
    api = OntologyApiRuntime(
        legacy_service=_FakeLegacyNl2SqlService(),
        store=store,
    )

    _view, ontology = api.management_profile_view("sales")

    assert set(store.individual_saves) == {"revisions"}
    assert store.atomic_saves == [
        ("nodes", len(ontology.nodes)),
        ("edges", len(ontology.edges)),
    ]
    assert len(store.list_documents("nodes", {"revision_id": ontology.revision.id})) == len(
        ontology.nodes
    )
    assert len(store.list_documents("edges", {"revision_id": ontology.revision.id})) == len(
        ontology.edges
    )


def test_published_graph_snapshot_for_job_narrows_to_allowed_objects(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, _store, legacy = runtime
    legacy.profile.allowed_tables = ["APP.ORDERS", "APP.CUSTOMERS"]
    legacy.catalog.tables.append(
        SchemaTable(
            table_name="CUSTOMERS",
            logical_name="顧客",
            owner="APP",
            comment="顧客情報",
            columns=[
                SchemaColumn(
                    column_name="ID",
                    logical_name="顧客 ID",
                    data_type="NUMBER",
                    nullable=False,
                ),
                SchemaColumn(
                    column_name="NAME",
                    logical_name="顧客名",
                    data_type="VARCHAR2",
                ),
            ],
        )
    )

    draft = api.current_ontology()
    api.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )

    snapshot = api.published_graph_snapshot_for_job(
        profile=legacy.profile,
        allowed=AllowedObjects(table_names=["APP.ORDERS"], enforce_table_scope=True),
        release_id=api._query_ontology("sales").revision.id,
    )

    assert snapshot["revision_id"] == snapshot["revision"]["id"]
    technical_names = {
        node.get("technical_name")
        for node in snapshot["nodes"]
        if node.get("kind") in {"table", "view", "column"}
    }
    assert any(str(name).startswith("APP.ORDERS") for name in technical_names)
    assert not any(str(name).startswith("APP.CUSTOMERS") for name in technical_names)
    node_ids = {node["id"] for node in snapshot["nodes"]}
    assert all(
        edge["source_node_id"] in node_ids and edge["target_node_id"] in node_ids
        for edge in snapshot["edges"]
    )


def test_incremental_catalog_signature_avoids_reloading_unchanged_catalog() -> None:
    service = _IncrementalCatalogLegacyService()
    api = OntologyApiRuntime(
        legacy_service=service,
        store=InMemoryOntologyStore(),
    )

    api.profile_view("sales")
    api.profile_view("sales")

    assert service.catalog_reads == 1
    assert api._query_structure_signature == (1, "catalog-head-fingerprint")  # noqa: SLF001

    service.head = service.head.model_copy(
        update={
            "catalog_version": 2,
            "schema_fingerprint": "next-catalog-head-fingerprint",
        }
    )
    api.profile_view("sales")
    api.profile_view("sales")

    assert service.catalog_reads == 2
    assert api._query_structure_signature == (  # noqa: SLF001
        2,
        "next-catalog-head-fingerprint",
    )


def test_cold_runtime_reuses_complete_deterministic_draft_revision() -> None:
    service = _IncrementalCatalogLegacyService()
    store = _BatchRecordingStore()
    first_runtime = OntologyApiRuntime(legacy_service=service, store=store)
    _first_view, first_ontology = first_runtime.profile_view("sales")
    store.individual_saves.clear()
    store.atomic_saves.clear()

    second_runtime = OntologyApiRuntime(legacy_service=service, store=store)
    _second_view, second_ontology = second_runtime.profile_view("sales")

    assert second_ontology.revision.id == first_ontology.revision.id
    assert store.individual_saves == []
    assert store.atomic_saves == []


def test_system_schema_reset_clears_incremental_catalog_signature() -> None:
    service = _IncrementalCatalogLegacyService()
    api = OntologyApiRuntime(
        legacy_service=service,
        store=InMemoryOntologyStore(),
    )
    api.profile_view("sales")

    api.reset_after_system_schema_change()

    assert api._synced_catalog_signature is None  # noqa: SLF001
    api.profile_view("sales")
    assert service.catalog_reads == 2


def test_ontology_revision_cache_keeps_active_and_latest_only(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, _store, _legacy = runtime
    active = api.current_ontology()
    api._ontology_cache_max_revisions = 2  # noqa: SLF001 - bounded cache contract
    second = active.model_copy(
        update={"revision": active.revision.model_copy(update={"id": "revision-second"})},
        deep=True,
    )
    latest = active.model_copy(
        update={"revision": active.revision.model_copy(update={"id": "revision-latest"})},
        deep=True,
    )

    api._cache_ontology(second)  # noqa: SLF001 - bounded cache contract
    api._cache_ontology(latest)  # noqa: SLF001 - bounded cache contract

    assert set(api._ontologies) == {active.revision.id, latest.revision.id}  # noqa: SLF001


def test_column_business_names_reads_only_published_object_columns(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """詳細 lookup は全 graph ではなく published revision の対象列だけを読む。"""
    api, store, legacy = runtime
    draft = api.current_ontology()
    published = api.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )

    def fail_full_catalog() -> SchemaCatalog:
        raise AssertionError("object-level lookup must not load the schema catalog")

    def fail_full_ontology() -> Any:
        raise AssertionError("object-level lookup must not load the full ontology")

    monkeypatch.setattr(legacy, "get_catalog", fail_full_catalog)
    monkeypatch.setattr(api, "current_ontology", fail_full_ontology)
    original_list = store.list_documents
    calls: list[tuple[str, dict[str, Any], bool]] = []

    def recording_list(
        collection: Any,
        filters: Any = None,
        *,
        include_embedding: bool = True,
    ) -> list[dict[str, Any]]:
        calls.append((str(collection), dict(filters or {}), include_embedding))
        return original_list(
            collection,
            filters,
            include_embedding=include_embedding,
        )

    monkeypatch.setattr(store, "list_documents", recording_list)

    names = api.column_business_names(
        owner="APP",
        object_name="ORDERS",
        object_type="table",
    )

    assert names == {
        "AMOUNT": "受注金額",
        "CUSTOMER_ID": "顧客 ID",
        "ID": "受注 ID",
    }
    assert calls == [
        ("revisions", {"status": "published"}, True),
        (
            "nodes",
            {
                "revision_id": published.revision.id,
                "node_type": "column",
                "physical_id": stable_physical_id("table", "APP", "ORDERS"),
            },
            False,
        ),
    ]


def test_column_business_name_cache_is_revision_aware_and_resettable(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """同一 revision/object はキャッシュし、schema reset で確実に破棄する。"""
    api, store, _legacy = runtime
    draft = api.current_ontology()
    published = api.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )
    physical_id = stable_physical_id("table", "APP", "ORDERS")

    first = api.column_business_names(
        owner="APP",
        object_name="ORDERS",
        object_type="table",
    )
    node_documents = store.list_documents(
        "nodes",
        {
            "revision_id": published.revision.id,
            "node_type": "column",
            "physical_id": physical_id,
        },
    )
    id_document = next(
        item for item in node_documents if item["payload"]["metadata"]["column_name"] == "ID"
    )
    id_document["payload"]["business_name_ja"] = "受注番号"
    store.save_document("nodes", id_document, expected_etag=str(id_document["etag"]))

    cached = api.column_business_names(
        owner="APP",
        object_name="ORDERS",
        object_type="table",
    )
    assert cached == first

    api.reset_after_system_schema_change()
    refreshed = api.column_business_names(
        owner="APP",
        object_name="ORDERS",
        object_type="table",
    )
    assert refreshed["ID"] == "受注番号"
    assert len(api._business_name_cache) == 1  # noqa: SLF001 - LRU cache contract
    assert api._business_name_cache_max_objects == 512  # noqa: SLF001


def test_column_business_names_does_not_wait_for_full_ontology_lock(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """全量 ontology の同期中でも object-level lookup は独立して完了する。"""
    api, store, legacy = runtime
    draft = api.current_ontology()
    api.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )
    lookup = OntologyApiRuntime(legacy_service=legacy, store=store)
    completed = threading.Event()
    result: dict[str, str] = {}

    def load_names() -> None:
        result.update(
            lookup.column_business_names(
                owner="APP",
                object_name="ORDERS",
                object_type="table",
            )
        )
        completed.set()

    lookup._lock.acquire()  # noqa: SLF001 - full-ontology lock independence contract
    worker = threading.Thread(target=load_names)
    try:
        worker.start()
        assert completed.wait(timeout=1)
    finally:
        lookup._lock.release()  # noqa: SLF001
        worker.join(timeout=1)

    assert result["ID"] == "受注 ID"


def test_profile_scenario_version_changes_for_keyword_only_update(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, _store, _legacy = runtime
    current, _ontology = api.management_profile_view("sales")

    updated, _ontology = api.patch_profile_view(
        "sales",
        ProfileOntologyViewPatch(
            base_etag=current.etag,
            activation_keywords=["受注", " 受注 ", "売上"],
        ),
    )

    assert updated.activation_keywords == ["受注", "売上"]
    assert updated.scenario_version == current.scenario_version + 1


def test_profile_view_is_materialized_only_explicitly_and_becomes_stale_after_profile_edit(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, store, legacy = runtime
    preview, _ontology = api.management_profile_view("sales")

    assert api.profile_view_persistence_state(preview) == (False, False)
    assert store.list_documents("profile_views", {"profile_id": "sales"}) == []

    materialized = api.materialize_profile_view("sales")
    assert api.profile_view_persistence_state(materialized) == (True, False)
    stored_before = store.get_document(
        "profile_views",
        {"profile_id": "sales", "revision_id": materialized.ontology_revision_id},
    )
    assert stored_before is not None

    legacy.profile = legacy.profile.model_copy(
        update={"etag": "profile-etag-2", "allowed_views": ["APP.ORDER_VIEW"]},
        deep=True,
    )
    current_preview, _ontology = api.management_profile_view("sales")
    assert api.profile_view_persistence_state(current_preview) == (True, True)
    stored_after_edit = store.get_document(
        "profile_views",
        {"profile_id": "sales", "revision_id": materialized.ontology_revision_id},
    )
    assert stored_after_edit == stored_before

    rebuilt = api.materialize_profile_view("sales")
    assert rebuilt.source_profile_etag == "profile-etag-2"
    assert api.profile_view_persistence_state(rebuilt) == (True, False)


def test_profile_state_delete_removes_live_views_but_preserves_audit_documents(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, store, _legacy = runtime
    api.materialize_profile_view("sales")
    store.save_document(
        "query_sessions",
        {
            "session_id": "audit-session-1",
            "profile_id": "sales",
            "payload": {"snapshot": True},
        },
    )

    assert api.delete_profile_state("sales") == 1
    assert store.list_documents("profile_views", {"profile_id": "sales"}) == []
    assert store.get_document("query_sessions", {"session_id": "audit-session-1"}) is not None


def test_published_revision_pins_queries_until_reviewed_draft_is_published(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, _store, legacy = runtime
    base = api.current_ontology()
    published_base = api.publish_ontology_revision(
        base.revision.id,
        OntologyPublishRequest(etag=base.revision.etag),
    )
    table_node = next(node for node in base.nodes if node.kind == OntologyNodeKind.TABLE)
    business_node = OntologyNode(
        id="business_orders",
        revision_id=base.revision.id,
        kind=OntologyNodeKind.BUSINESS_ENTITY,
        technical_name="orders",
        business_name_ja="受注",
        physical_mappings=[PhysicalMapping(object_ref=table_node.physical_mappings[0].object_ref)],
        provenance=OntologyProvenance(source_kind=OntologySourceKind.MANUAL),
        review_status=OntologyReviewStatus.APPROVED,
    )
    draft = api.create_ontology_draft(
        published_base.revision.id,
        OntologyDraftRequest(
            base_etag=published_base.revision.etag,
            note="受注 entity を追加",
            node_upserts=[business_node],
        ),
    )

    before_publish = api._query_ontology("sales")
    assert before_publish.revision.id != published_base.revision.id

    published_draft = api.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )
    after_publish = api._query_ontology("sales")
    assert after_publish.revision.id == before_publish.revision.id
    assert not any(node.id == business_node.id for node in after_publish.nodes)

    # schema drift は新 draft を作るが、公開済み query scope を自動で置換しない。
    legacy.catalog = legacy.catalog.model_copy(
        update={
            "tables": [
                legacy.catalog.tables[0].model_copy(
                    update={
                        "columns": [
                            *legacy.catalog.tables[0].columns,
                            SchemaColumn(
                                column_name="CREATED_AT",
                                logical_name="作成日時",
                                data_type="TIMESTAMP",
                            ),
                        ]
                    }
                )
            ]
        },
        deep=True,
    )
    drift = api.current_ontology()
    assert drift.revision.status.value == "draft"
    assert drift.revision.parent_revision_id == published_draft.revision.id
    active_view, active_ontology = api.management_profile_view("sales")
    assert active_view.ontology_revision_id == published_draft.revision.id
    assert active_ontology.revision.id == published_draft.revision.id
    pinned = api._query_ontology("sales")
    assert pinned.revision.id != after_publish.revision.id


def test_publish_blocks_unreviewed_business_definition(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, _store, _legacy = runtime
    base = api.current_ontology()
    table_node = next(node for node in base.nodes if node.kind == OntologyNodeKind.TABLE)
    proposal = OntologyNode(
        id="business_orders_proposal",
        revision_id=base.revision.id,
        kind=OntologyNodeKind.BUSINESS_ENTITY,
        technical_name="orders_proposal",
        business_name_ja="受注候補",
        physical_mappings=[PhysicalMapping(object_ref=table_node.physical_mappings[0].object_ref)],
        provenance=OntologyProvenance(source_kind=OntologySourceKind.MANUAL),
        review_status=OntologyReviewStatus.PROPOSED,
    )
    draft = api.create_ontology_draft(
        base.revision.id,
        OntologyDraftRequest(
            base_etag=base.revision.etag,
            node_upserts=[proposal],
        ),
    )

    with pytest.raises(OntologyGateBlockedError) as exc_info:
        api.publish_ontology_revision(
            draft.revision.id,
            OntologyPublishRequest(etag=draft.revision.etag),
        )

    assert exc_info.value.code == "ONTOLOGY_REVIEW_REQUIRED"


def _save_legacy_published_markdown(
    api: OntologyApiRuntime, revision_id: str, draft_artifact: dict[str, Any]
) -> None:
    """旧方式の公開で下書きを写した公開 Markdown（旧形式の公開版）を store に置く。"""

    api._save_markdown_artifact(  # noqa: SLF001 - 旧形式の公開版の fixture
        profile_id="sales",
        revision=api.ontology_revision(revision_id).revision,
        artifact_type="ontology_markdown_published",
        markdown=api._artifact_content(draft_artifact, management=True),  # noqa: SLF001
        semantic_table_fingerprints=draft_artifact.get("semantic_table_fingerprints"),
        profile_version=api._profile_markdown_revision_version(  # noqa: SLF001
            "sales", draft_artifact
        ),
    )
    assert api.ontology_markdown_state("sales").published_layer_json


def test_rehydrated_revision_is_parent_for_drift_and_preserves_orphan_mapping(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, store, legacy = runtime
    previous = api.current_ontology()
    previous_view, _ = api.management_profile_view("sales")
    table_node = next(node for node in previous.nodes if node.kind == OntologyNodeKind.TABLE)
    amount_node = next(
        node
        for node in previous.nodes
        if node.kind == OntologyNodeKind.COLUMN and node.metadata.get("column_name") == "AMOUNT"
    )
    api.patch_profile_view(
        "sales",
        ProfileOntologyViewPatch(
            base_etag=previous_view.etag,
            table_usages_ja={table_node.id: "drift 後も保持する用途"},
            node_overrides=[{"node_id": table_node.id, "business_name_ja": "受注業務"}],
        ),
    )
    business_node = OntologyNode(
        id="business_order_amount",
        revision_id=previous.revision.id,
        kind=OntologyNodeKind.PROPERTY,
        technical_name="order_amount",
        business_name_ja="受注金額",
        physical_mappings=[
            PhysicalMapping(
                object_ref=table_node.physical_mappings[0].object_ref,
                column_refs=[amount_node.physical_mappings[0].column_refs[0]],
            )
        ],
        provenance=OntologyProvenance(source_kind=OntologySourceKind.MANUAL),
        review_status=OntologyReviewStatus.APPROVED,
    )
    store.save_node(
        {
            "revision_id": previous.revision.id,
            "node_id": business_node.id,
            "node_type": business_node.kind.value,
            "review_status": business_node.review_status.value,
            "physical_id": table_node.id,
            "embedding": None,
            "payload": business_node,
        }
    )
    mapping_edge = OntologyEdge(
        id="order_amount_mapping",
        revision_id=previous.revision.id,
        kind=OntologyEdgeKind.MAPS_TO,
        source_node_id=business_node.id,
        target_node_id=amount_node.id,
        relationship_name_ja="金額の物理対応",
        provenance=business_node.provenance,
        review_status=OntologyReviewStatus.APPROVED,
    )
    store.save_edge(
        {
            "revision_id": previous.revision.id,
            "edge_id": mapping_edge.id,
            "edge_type": mapping_edge.kind.value,
            "source_node_id": mapping_edge.source_node_id,
            "target_node_id": mapping_edge.target_node_id,
            "review_status": mapping_edge.review_status.value,
            "payload": mapping_edge,
        }
    )
    source_table = legacy.catalog.tables[0]
    legacy.catalog = legacy.catalog.model_copy(
        update={
            "tables": [
                source_table.model_copy(
                    update={
                        "columns": [
                            column
                            for column in source_table.columns
                            if column.column_name != "AMOUNT"
                        ]
                    }
                )
            ]
        },
        deep=True,
    )

    restarted = OntologyApiRuntime(legacy_service=legacy, store=store)
    drifted = restarted.current_ontology()
    migrated_view, _ = restarted.management_profile_view("sales")
    preserved = next(node for node in drifted.nodes if node.id == business_node.id)

    assert drifted.revision.version == previous.revision.version + 1
    assert drifted.revision.parent_revision_id == previous.revision.id
    assert preserved.review_status == OntologyReviewStatus.ORPHANED
    assert preserved.metadata["orphaned_mapping_node_ids"] == [amount_node.id]
    assert migrated_view.ontology_revision_id == previous.revision.id
    assert migrated_view.ontology_revision_id != drifted.revision.id
    assert migrated_view.table_usages_ja[table_node.id] == "drift 後も保持する用途"
    assert migrated_view.draft_node_overrides[0]["business_name_ja"] == "受注業務"
    assert migrated_view.draft_schema_fingerprint == ""
    retained_node = next(node for node in drifted.nodes if node.id == amount_node.id)
    retained_edge = next(edge for edge in drifted.edges if edge.id == mapping_edge.id)
    assert retained_node.review_status == OntologyReviewStatus.ORPHANED
    assert retained_edge.review_status == OntologyReviewStatus.ORPHANED
    assert retained_edge.metadata["orphaned_mapping_node_ids"] == [amount_node.id]
    # job の接地確認は、drift の後も job が確定した公開版だけを読む（同期しない。#1168）。
    with pytest.raises(OntologyNotFoundError, match="新しい質問"):
        restarted.published_graph_snapshot_for_job(
            profile=legacy.profile,
            allowed=AllowedObjects(table_names=["APP.ORDERS"]),
            release_id=previous.revision.id,
        )
    restored = OntologyApiRuntime(legacy_service=legacy, store=store).current_ontology()
    assert restored.revision.id == drifted.revision.id
    assert next(node for node in restored.nodes if node.id == amount_node.id) == retained_node
    assert next(edge for edge in restored.edges if edge.id == mapping_edge.id) == retained_edge


def test_sync_reuses_registered_revision_instead_of_conflict(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """self._ontology が旧版へ巻き戻っても、既登録の drift revision を再登録せず採用する。

    revision id は (fingerprint, version) の決定論ハッシュのため、現在 revision が旧版 V を
    指したまま再 sync すると evolve は既登録の V+1 と同じ id を生成する。修正前は
    register_revision が REVISION_ALREADY_EXISTS(409)を投げ、AI 構築 job が
    「オントロジー構築に失敗しました」で落ちていた。
    """

    api, _store, legacy = runtime
    previous = api.current_ontology()

    # schema drift を発生させ、版 V+1 の revision を登録する。
    source_table = legacy.catalog.tables[0]
    legacy.catalog = legacy.catalog.model_copy(
        update={
            "tables": [
                source_table.model_copy(
                    update={
                        "columns": [
                            column
                            for column in source_table.columns
                            if column.column_name != "AMOUNT"
                        ]
                    }
                )
            ]
        },
        deep=True,
    )
    drifted = api.current_ontology()
    assert drifted.revision.version == previous.revision.version + 1

    # 現在 revision を旧版 V へ巻き戻す(復元直後などに起きうる状態 divergence を再現)。
    api._ontology = api._ontologies[previous.revision.id]

    # 再 sync しても 409 を投げず、既登録の V+1 revision を採用する(冪等)。
    resynced = api.current_ontology()
    assert resynced.revision.id == drifted.revision.id
    assert resynced.revision.version == drifted.revision.version
    # 自己修復: 現在 revision が V+1 に戻っている。
    assert api._ontology.revision.id == drifted.revision.id


def test_request_scope_is_intersection_and_unknown_profile_never_falls_back(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, _store, _legacy = runtime
    with pytest.raises(OntologyGateBlockedError) as scope_error:
        api.create_session(
            QuerySessionApiCreate(
                question="ORDERS の件数を表示",
                profile_id="sales",
                allowed_objects=AllowedObjects(table_names=["OTHER.SECRETS"]),
            )
        )
    assert scope_error.value.code == "REQUEST_SCOPE_EMPTY"

    with pytest.raises(OntologyNotFoundError) as profile_error:
        api.create_session(
            QuerySessionApiCreate(
                question="ORDERS の件数を表示",
                profile_id="unknown",
            )
        )
    assert profile_error.value.code == "NL2SQL_PROFILE_NOT_FOUND"


def test_ontology_embedding_uses_oci_boundary_and_stays_in_query_cache(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, store, legacy = runtime
    legacy._embedding_client = _FakeOntologyEmbeddingClient()  # type: ignore[attr-defined]

    ontology = api._query_ontology("sales")
    api._embedding_hits(ontology.revision.id, "ORDERS の件数を表示", ontology.nodes, 5)

    vectors = api._query_embeddings[ontology.revision.id]
    assert vectors and all(len(v) == 1536 for v in vectors.values())
    assert not any(row.get("embedding") for row in store.list_nodes(ontology.revision.id))


def test_profile_view_patch_only_updates_business_metadata_and_checks_etag(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, store, _legacy = runtime
    current, ontology = api.management_profile_view("sales")
    table_id = current.physical_objects[0].node_id
    column_id = next(
        node.id
        for node in ontology.nodes
        if node.kind.value == "column" and node.id in current.node_ids
    )
    request = ProfileOntologyViewPatch(
        base_etag=current.etag,
        table_usages_ja={table_id: "販売部門の受注件数分析に使用"},
        column_policies={column_id: ColumnQueryPolicy(aggregatable=True)},
        allowed_path_ids=[],
    )

    updated, _ = api.patch_profile_view("sales", request)

    assert updated.etag != current.etag
    assert updated.table_usages_ja[table_id] == "販売部門の受注件数分析に使用"
    assert updated.column_policies[column_id].aggregatable is True
    stored = store.get_profile_view("sales")
    assert stored is not None
    assert stored["payload"]["etag"] == updated.etag
    with pytest.raises(OntologyVersionConflictError) as exc_info:
        api.patch_profile_view("sales", request)
    assert exc_info.value.code == "PROFILE_VIEW_ETAG_MISMATCH"


@pytest.mark.asyncio
async def test_http_ontology_build_persists_current_form_inputs(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    api, store, _legacy = runtime
    settings = get_settings()
    monkeypatch.setattr(settings, "local_storage_dir", str(tmp_path))
    monkeypatch.setattr(settings, "upload_storage_backend", "local")
    monkeypatch.setattr(settings, "max_upload_bytes", 1024 * 1024)
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    source_storage = OntologySourceStorage(settings)
    build_service = OntologyBuildService(
        api,
        source_storage=source_storage,
    )
    monkeypatch.setattr(ontology_router_module, "ontology_runtime", api)
    monkeypatch.setattr(ontology_router_module, "ontology_source_storage", source_storage)
    monkeypatch.setattr(ontology_router_module, "ontology_build_service", build_service)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/api/nl2sql/profiles/sales/ontology-build",
            headers={"Idempotency-Key": "test-ontology-build-form-inputs"},
            data={
                "business_text": "受注は顧客に紐づく。",
                "run_schema_naming": "true",
                "run_qa_extraction": "true",
                "run_text_extraction": "true",
            },
            files=[
                (
                    "qa_file",
                    (
                        "qa_cases.csv",
                        "QUESTION,SQL\n受注件数,SELECT COUNT(*) FROM APP.ORDERS\n".encode(),
                        "text/csv",
                    ),
                ),
            ],
        )
        list_response = await client.get(
            "/api/nl2sql/profiles/sales/ontology-source-documents?limit=10"
        )

    assert response.status_code == 202
    job = response.json()["data"]["job"]
    assert len(job["source_document_ids"]) == 1
    assert [source["filename"] for source in job["sources"]] == ["qa_cases.csv"]
    persisted = store.get_job(job["id"])
    assert persisted is not None
    assert persisted["input_payload"]["business_text"] == "受注は顧客に紐づく。"
    assert persisted["payload"]["source_document_ids"] == job["source_document_ids"]
    stored_sources = store.list_documents("source_documents", {"profile_id": "sales"})
    assert {document["payload"]["filename"] for document in stored_sources} == {
        "qa_cases.csv",
    }
    assert {
        document["payload"]["filename"]: document["payload"]["source_role"]
        for document in stored_sources
    } == {
        "qa_cases.csv": "qa",
    }
    assert list_response.status_code == 200
    listed_sources = list_response.json()["data"]["source_documents"]
    assert {document["filename"]: document["source_role"] for document in listed_sources} == {
        "qa_cases.csv": "qa",
    }
    assert all("storage_uri" not in document for document in listed_sources)
    assert all("sha256" not in document for document in listed_sources)


@pytest.mark.asyncio
async def test_http_delete_profile_source_document_removes_only_matching_profile_file(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api, store, _legacy = runtime

    class _RecordingSourceStorage:
        def __init__(self) -> None:
            self.deleted: list[str] = []

        def delete(self, source: OntologySourceDocument) -> None:
            self.deleted.append(source.id)

    source_storage = _RecordingSourceStorage()
    build_service = OntologyBuildService(api, source_storage=source_storage)  # type: ignore[arg-type]
    sales_source = _source_document("ontology_source_delete", "delete-me.md")
    sales_keep = _source_document("ontology_source_keep", "keep-me.md")
    finance_source = _source_document(
        "ontology_source_finance",
        "finance.md",
        profile_id="finance",
    )
    for source in (sales_source, sales_keep, finance_source):
        build_service._save_source_document(source)  # noqa: SLF001 - API cleanup contract setup
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_mode", "local")
    monkeypatch.setattr(ontology_router_module, "ontology_runtime", api)
    monkeypatch.setattr(ontology_router_module, "ontology_build_service", build_service)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.delete(
            "/api/nl2sql/profiles/sales/ontology-source-documents/ontology_source_delete"
        )
        cross_profile_response = await client.delete(
            "/api/nl2sql/profiles/sales/ontology-source-documents/ontology_source_finance"
        )

    assert response.status_code == 200
    assert response.json()["data"] == {
        "source_document_id": "ontology_source_delete",
        "deleted": True,
    }
    assert cross_profile_response.status_code == 404
    assert source_storage.deleted == ["ontology_source_delete"]
    assert store.get_document("source_documents", {"source_document_id": sales_source.id}) is None
    assert store.get_document("source_documents", {"source_document_id": sales_keep.id}) is not None
    assert (
        store.get_document("source_documents", {"source_document_id": finance_source.id})
        is not None
    )


@pytest.mark.asyncio
async def test_http_ontology_build_cleans_uploaded_sources_when_start_fails(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api, _store, _legacy = runtime

    class _RecordingSourceStorage:
        def __init__(self) -> None:
            self.saved: list[OntologySourceDocument] = []

        async def save_upload(
            self,
            *,
            profile_id: str,
            upload: Any,
            source_role: OntologySourceRole = OntologySourceRole.SOURCE,
        ) -> OntologySourceDocument:
            content = await upload.read()
            source = OntologySourceDocument(
                id=f"ontology_source_{len(self.saved) + 1}",
                profile_id=profile_id,
                filename=str(upload.filename or "source.md"),
                media_type=str(upload.content_type or "application/octet-stream"),
                size_bytes=len(content),
                sha256=hashlib.sha256(content).hexdigest(),
                storage_uri=f"memory://{upload.filename or 'source.md'}",
                status=OntologySourceStatus.STORED,
                source_role=source_role,
            )
            self.saved.append(source)
            return source

    class _FailingBuildService:
        def __init__(self) -> None:
            self.discarded: list[OntologySourceDocument] = []

        def start(self, *_args: Any, **_kwargs: Any) -> None:
            raise OntologyVersionConflictError(
                "IDEMPOTENCY_KEY_REUSED",
                "同じ Idempotency-Key が別の構築リクエストに使用されています。",
            )

        def discard_source_documents(self, sources: Sequence[OntologySourceDocument]) -> int:
            self.discarded.extend(sources)
            return len(sources)

    source_storage = _RecordingSourceStorage()
    build_service = _FailingBuildService()
    monkeypatch.setattr(get_settings(), "auth_mode", "local")
    monkeypatch.setattr(ontology_router_module, "ontology_runtime", api)
    monkeypatch.setattr(ontology_router_module, "ontology_source_storage", source_storage)
    monkeypatch.setattr(ontology_router_module, "ontology_build_service", build_service)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/api/nl2sql/profiles/sales/ontology-build",
            headers={"Idempotency-Key": "test-ontology-build-conflict"},
            data={
                "business_text": "受注は顧客に紐づく。",
                "run_schema_naming": "true",
                "run_qa_extraction": "true",
                "run_text_extraction": "true",
            },
            files=[
                (
                    "qa_file",
                    ("qa.csv", b"QUESTION,SQL\nQ,SELECT 1 FROM DUAL\n", "text/csv"),
                )
            ],
        )

    assert response.status_code == 409
    assert "IDEMPOTENCY_KEY_REUSED" in response.json()["error_messages"][0]
    assert [source.id for source in build_service.discarded] == [
        source.id for source in source_storage.saved
    ]


@pytest.mark.asyncio
async def test_http_ontology_build_idempotent_replay_discards_new_uploads(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api, store, _legacy = runtime

    class _RecordingSourceStorage:
        def __init__(self) -> None:
            self.saved: list[OntologySourceDocument] = []
            self.deleted: list[str] = []

        async def save_upload(
            self,
            *,
            profile_id: str,
            upload: Any,
            source_role: OntologySourceRole = OntologySourceRole.SOURCE,
        ) -> OntologySourceDocument:
            content = await upload.read()
            source = OntologySourceDocument(
                id=f"ontology_source_{len(self.saved) + 1}",
                profile_id=profile_id,
                filename=str(upload.filename or "source.md"),
                media_type=str(upload.content_type or "application/octet-stream"),
                size_bytes=len(content),
                sha256=hashlib.sha256(content).hexdigest(),
                storage_uri=f"memory://{upload.filename or 'source.md'}:{len(self.saved) + 1}",
                status=OntologySourceStatus.STORED,
                source_role=source_role,
            )
            self.saved.append(source)
            return source

        def delete(self, source: OntologySourceDocument) -> None:
            self.deleted.append(source.id)

    source_storage = _RecordingSourceStorage()
    build_service = OntologyBuildService(api, source_storage=source_storage)  # type: ignore[arg-type]
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_mode", "local")
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    monkeypatch.setattr(ontology_router_module, "ontology_runtime", api)
    monkeypatch.setattr(ontology_router_module, "ontology_source_storage", source_storage)
    monkeypatch.setattr(ontology_router_module, "ontology_build_service", build_service)

    async def post_build(key: str = "test-ontology-build-replay") -> httpx.Response:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.post(
                "/api/nl2sql/profiles/sales/ontology-build",
                headers={"Idempotency-Key": key},
                data={
                    "business_text": "受注は顧客に紐づく。",
                    "run_schema_naming": "true",
                    "run_qa_extraction": "true",
                    "run_text_extraction": "true",
                },
                files=[
                    (
                        "qa_file",
                        ("qa.csv", b"QUESTION,SQL\nQ,SELECT 1 FROM DUAL\n", "text/csv"),
                    )
                ],
            )

    first = await post_build()
    second = await post_build()

    assert first.status_code == 202
    assert second.status_code == 202
    first_job = first.json()["data"]["job"]
    second_job = second.json()["data"]["job"]
    assert second_job["id"] == first_job["id"]
    assert [source.id for source in source_storage.saved] == [
        "ontology_source_1",
        "ontology_source_2",
    ]
    assert source_storage.deleted == ["ontology_source_2"]
    stored_sources = store.list_documents("source_documents", {"profile_id": "sales"})
    assert [document["source_document_id"] for document in stored_sources] == ["ontology_source_1"]


@pytest.mark.asyncio
async def test_http_ontology_build_replay_race_discards_uploads_not_used_by_returned_job(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """同じ Idempotency-Key の先行リクエストが upload 中に start を終えても、
    再送側の資料を残さない。"""

    api, store, _legacy = runtime
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_mode", "local")
    monkeypatch.setattr(settings, "local_storage_dir", str(tmp_path))
    monkeypatch.setattr(settings, "upload_storage_backend", "local")
    monkeypatch.setattr(settings, "max_upload_bytes", 1024 * 1024)
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    source_storage = OntologySourceStorage(settings)
    build_service = OntologyBuildService(api, source_storage=source_storage)
    original_save_upload = source_storage.save_upload
    first_request: dict[str, Any] = {}

    async def save_upload_racing_first_request(**kwargs: Any) -> OntologySourceDocument:
        document = await original_save_upload(**kwargs)
        if not first_request:
            # 先行リクエスト(同じ Idempotency-Key)が、この upload 中に job 投入を完了する
            first_request["job"] = build_service.start(
                "sales",
                source_documents=[
                    document.model_copy(
                        update={"id": "ontology_source_first", "storage_uri": "memory://first.md"}
                    )
                ],
                idempotency_key="test-ontology-build-replay-race",
            )
        return document

    monkeypatch.setattr(source_storage, "save_upload", save_upload_racing_first_request)
    monkeypatch.setattr(ontology_router_module, "ontology_runtime", api)
    monkeypatch.setattr(ontology_router_module, "ontology_source_storage", source_storage)
    monkeypatch.setattr(ontology_router_module, "ontology_build_service", build_service)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/api/nl2sql/profiles/sales/ontology-build",
            headers={"Idempotency-Key": "test-ontology-build-replay-race"},
            # 画面と同じく 3 つの工程の指定を送る（送らない bool の form は False）。
            data={
                "run_schema_naming": "true",
                "run_qa_extraction": "true",
                "run_text_extraction": "true",
            },
            files=[("qa_file", ("qa.csv", b"QUESTION,SQL\nQ,SELECT 1 FROM DUAL\n", "text/csv"))],
        )

    assert response.status_code == 202
    job = response.json()["data"]["job"]
    assert job["id"] == first_request["job"].id
    assert job["source_document_ids"] == ["ontology_source_first"]
    assert [path for path in tmp_path.rglob("*") if path.is_file()] == []
    stored_sources = store.list_documents("source_documents", {"profile_id": "sales"})
    assert [document["source_document_id"] for document in stored_sources] == [
        "ontology_source_first"
    ]


@pytest.mark.asyncio
async def test_http_ontology_build_rejects_retired_uploads_without_saving_files(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """複数ファイルのうち後続が不正なとき、先に保存した資料の実体を孤児にしない。"""

    api, store, _legacy = runtime
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_mode", "local")
    monkeypatch.setattr(settings, "local_storage_dir", str(tmp_path))
    monkeypatch.setattr(settings, "upload_storage_backend", "local")
    monkeypatch.setattr(settings, "max_upload_bytes", 1024 * 1024)
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    source_storage = OntologySourceStorage(settings)
    monkeypatch.setattr(ontology_router_module, "ontology_runtime", api)
    monkeypatch.setattr(ontology_router_module, "ontology_source_storage", source_storage)
    monkeypatch.setattr(
        ontology_router_module,
        "ontology_build_service",
        OntologyBuildService(api, source_storage=source_storage),
    )
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/api/nl2sql/profiles/sales/ontology-build",
            headers={"Idempotency-Key": "test-ontology-build-invalid-second-file"},
            files=[
                ("source_files", ("ok.md", "# 受注ルール\n".encode(), "text/markdown")),
                ("source_files", ("bad.pdf", b"not a pdf", "application/pdf")),
            ],
        )

    assert response.status_code == 400
    assert [path for path in tmp_path.rglob("*") if path.is_file()] == []
    assert store.list_documents("source_documents", {"profile_id": "sales"}) == []


@pytest.mark.asyncio
async def test_http_ontology_build_rejects_non_qa_upload_before_storage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _UnexpectedSourceStorage:
        def __init__(self) -> None:
            self.calls = 0

        async def save_upload(self, **_kwargs: Any) -> None:
            self.calls += 1
            raise AssertionError("source files should be rejected before storage")

    source_storage = _UnexpectedSourceStorage()
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_mode", "local")
    monkeypatch.setattr(ontology_router_module, "ontology_source_storage", source_storage)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/api/nl2sql/profiles/sales/ontology-build",
            headers={"Idempotency-Key": "test-ontology-build-too-many-sources"},
            data={
                "business_text": "受注は顧客に紐づく。",
                "run_schema_naming": "true",
                "run_qa_extraction": "true",
                "run_text_extraction": "true",
            },
            files=[
                (
                    "source_files",
                    (f"source-{index}.md", f"# 資料 {index}\n".encode(), "text/markdown"),
                )
                for index in range(2)
            ],
        )

    assert response.status_code == 400
    payload = response.json()
    assert "UNSUPPORTED_SOURCE" in payload["error_messages"][0]
    assert source_storage.calls == 0


@pytest.mark.asyncio
async def test_ontology_proposals_does_not_block_unrelated_api(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_mode", "local")
    monkeypatch.setattr(settings, "environment", "local")

    # 秒数は止まったときに失敗にするための上限で、合否は順序で決める。
    hang_guard_seconds = 30.0
    started = threading.Event()
    release = threading.Event()
    released_by_test: list[bool] = []

    class _BlockingOntologyRuntime:
        def list_profile_proposals(self, profile_id: str) -> list[Any]:
            assert profile_id == "sales"
            started.set()
            released_by_test.append(release.wait(timeout=hang_guard_seconds))
            return []

    monkeypatch.setattr(
        ontology_router_module,
        "ontology_runtime",
        _BlockingOntologyRuntime(),
    )
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        proposal_task = asyncio.create_task(
            client.get("/api/nl2sql/profiles/sales/ontology-proposals")
        )
        try:
            assert await asyncio.to_thread(started.wait, hang_guard_seconds)

            # proposal の処理を止めたまま、別の API の応答を受け取る。
            permissions_response = await client.get("/api/security/permissions")
            assert permissions_response.status_code == 200
            assert released_by_test == []
        finally:
            release.set()
        proposal_response = await proposal_task
        # 処理が event loop や共有の資源を塞ぐと、上の応答が返らず待ちが上限で切れて False になる。
        assert released_by_test == [True]
        assert proposal_response.status_code == 200
        assert proposal_response.json()["data"]["proposals"] == []


def test_pure_physical_published_follows_schema_drift_automatically(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """空カタログで固定された純物理 published が、カタログ更新後に自動で追従する。"""

    api, _store, legacy = runtime
    populated_catalog = legacy.catalog
    legacy.catalog = SchemaCatalog(refreshed_at="2026-07-12T00:00:00Z", tables=[])

    empty_view, empty_ontology = api.profile_view("sales")
    assert empty_view.node_ids == []
    assert empty_ontology.revision.status.value == "published"

    # スキーマ refresh 相当: カタログにテーブルが入る
    legacy.catalog = populated_catalog
    view, ontology = api.profile_view("sales")

    assert ontology.revision.status.value == "published"
    assert ontology.revision.id != empty_ontology.revision.id
    assert any(node.kind == OntologyNodeKind.TABLE for node in ontology.nodes)
    assert view.node_ids  # APP.ORDERS が解決される
    assert any(item.object_name == "ORDERS" for item in view.physical_objects)


def test_business_definitions_keep_pinning_after_auto_follow_fix(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """業務定義を含む published は schema drift しても自動置換されない(pin 仕様の回帰)。"""

    api, _store, legacy = runtime
    base = api.current_ontology()
    published_base = api.publish_ontology_revision(
        base.revision.id,
        OntologyPublishRequest(etag=base.revision.etag),
    )
    table_node = next(node for node in base.nodes if node.kind == OntologyNodeKind.TABLE)
    business_node = OntologyNode(
        id="business_orders_pin",
        revision_id=base.revision.id,
        kind=OntologyNodeKind.BUSINESS_ENTITY,
        technical_name="orders",
        business_name_ja="受注",
        physical_mappings=[PhysicalMapping(object_ref=table_node.physical_mappings[0].object_ref)],
        provenance=OntologyProvenance(source_kind=OntologySourceKind.MANUAL),
        review_status=OntologyReviewStatus.APPROVED,
    )
    draft = api.create_ontology_draft(
        published_base.revision.id,
        OntologyDraftRequest(base_etag=published_base.revision.etag, node_upserts=[business_node]),
    )
    published_with_business = api.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )

    legacy.catalog = legacy.catalog.model_copy(
        update={
            "tables": [
                legacy.catalog.tables[0].model_copy(
                    update={
                        "columns": [
                            *legacy.catalog.tables[0].columns,
                            SchemaColumn(
                                column_name="UPDATED_AT",
                                logical_name="更新日時",
                                data_type="TIMESTAMP",
                            ),
                        ]
                    }
                )
            ]
        },
        deep=True,
    )
    _view, active = api.management_profile_view("sales")
    assert active.revision.id == published_with_business.revision.id


def test_profile_view_warnings_report_unresolved_objects(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, _store, legacy = runtime
    legacy.profile = legacy.profile.model_copy(
        update={"allowed_tables": ["APP.ORDERS", "APP.MISSING_TABLE"]}
    )

    view, _ontology = api.profile_view("sales")
    warnings = api.profile_view_warnings("sales", view)

    assert len(warnings) == 1
    assert "APP.MISSING_TABLE" in warnings[0]
    assert "公開済みオントロジー(スキーマ情報)" in warnings[0]


def test_context_search_is_revision_pinned_profile_scoped_and_deterministic(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    api, _store, _legacy = runtime
    view, ontology = api.profile_view("sales")
    request = OntologyContextSearchRequest(
        question="受注金額",
        ontology_revision_id=ontology.revision.id,
        top_k=8,
        max_hops=2,
    )
    first = api.search_ontology_context("sales", request)
    second = api.search_ontology_context("sales", request)

    assert first.context_hash == second.context_hash
    assert {node.id for node in first.nodes} <= set(view.node_ids)
    assert {edge.id for edge in first.edges} <= set(view.edge_ids)
    assert all(edge.review_status == OntologyReviewStatus.APPROVED for edge in first.edges)
    assert first.ontology_revision_id == ontology.revision.id
    # 公開 Markdown が無い版では、LLM に渡す文脈は空（推論・RDF の成果物から作らない）。
    assert first.llm_context == ""

    with pytest.raises(OntologyVersionConflictError):
        api.search_ontology_context(
            "sales",
            request.model_copy(update={"ontology_revision_id": "stale-revision"}),
        )


def test_publish_refreshes_persisted_published_header_before_atomic_switch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _OnePublishedEnforcingStore()
    legacy = _FakeLegacyNl2SqlService()
    api = OntologyApiRuntime(legacy_service=legacy, store=store)
    base = api.current_ontology()
    published = api.publish_ontology_revision(
        base.revision.id,
        OntologyPublishRequest(etag=base.revision.etag),
    )
    draft = api.create_ontology_draft(
        published.revision.id,
        OntologyDraftRequest(base_etag=published.revision.etag, note="reload published header"),
    )

    stale_runtime = OntologyApiRuntime(legacy_service=legacy, store=store)
    cached_draft = stale_runtime.ontology_revision(draft.revision.id)
    # 別 worker 起動直後など、draft だけを読んだ cache で published 読込済み扱いに
    # なっている状態でも、publish switch 直前に store から active header を再読込する。
    stale_runtime._ontology = cached_draft
    stale_runtime._published_revision_loaded = True

    updated = stale_runtime.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )

    assert updated.revision.status.value == "published"
    old_document = store.get_document("revisions", {"revision_id": published.revision.id})
    assert old_document is not None
    assert old_document["status"] == OntologyRevisionStatus.ARCHIVED.value


def test_atomic_revision_switch_failure_restores_in_memory_active_revision(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api, store, _legacy = runtime
    base = api.current_ontology()
    published = api.publish_ontology_revision(
        base.revision.id,
        OntologyPublishRequest(etag=base.revision.etag),
    )
    draft = api.create_ontology_draft(
        published.revision.id,
        OntologyDraftRequest(base_etag=published.revision.etag, note="atomic failure"),
    )

    def fail_atomic(*_args: Any, **_kwargs: Any) -> list[dict[str, Any]]:
        raise RuntimeError("Oracle transaction failed")

    monkeypatch.setattr(store, "save_documents_atomic", fail_atomic)
    with pytest.raises(RuntimeError, match="Oracle transaction failed"):
        api.publish_ontology_revision(
            draft.revision.id,
            OntologyPublishRequest(etag=draft.revision.etag),
        )

    _view, active = api.management_profile_view("sales")
    assert active.revision.id == published.revision.id
    assert api.ontology_revision(draft.revision.id).revision.status.value == "draft"


def test_create_session_does_not_hold_global_lock_during_llm_call(
    runtime: tuple[OntologyApiRuntime, InMemoryOntologyStore, _FakeLegacyNl2SqlService],
) -> None:
    """LLM 解釈(Enterprise AI HTTP)中はグローバルロックを保持しない
    (snapshot → 呼び出し → 再検証・書き戻し)。ハングした LLM 呼び出しが
    他の ontology エンドポイントを塞がないことの契約。"""

    api, _store, _legacy = runtime
    draft = api.current_ontology()
    api.publish_ontology_revision(
        draft.revision.id,
        OntologyPublishRequest(etag=draft.revision.etag),
    )

    llm_started = threading.Event()
    llm_release = threading.Event()

    class _BlockingClient:
        def is_configured(self) -> bool:
            return True

        def model_id(self) -> str:
            return "blocking-fake"

        def generate(self, **_kwargs: object) -> str:
            llm_started.set()
            assert llm_release.wait(timeout=10)
            return "{}"

    api.legacy_service._enterprise_ai_client = _BlockingClient()  # noqa: SLF001

    session_done = threading.Event()

    def create() -> None:
        # 応答（{}）は要件として使えないので、最後は失敗する。
        with pytest.raises(RequirementAiUnavailableError):
            api.create_session(
                QuerySessionApiCreate(question="ORDERS の件数を表示", profile_id="sales")
            )
        session_done.set()

    worker = threading.Thread(target=create, daemon=True)
    worker.start()
    try:
        assert llm_started.wait(timeout=5), "LLM 呼び出しに到達しなかった"
        # LLM がブロックしている間も、ロックを要する別 API が完了すること
        other_done = threading.Event()

        def read_revisions() -> None:
            api.list_ontology_revisions()
            other_done.set()

        reader = threading.Thread(target=read_revisions, daemon=True)
        reader.start()
        assert other_done.wait(timeout=2), "LLM 呼び出し中に他の ontology API がブロックされた"
    finally:
        llm_release.set()
    assert session_done.wait(timeout=10)
