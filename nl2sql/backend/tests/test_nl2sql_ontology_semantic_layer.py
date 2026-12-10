"""auto-ontology の構築、公開、許可範囲と結合の証拠（D-6347）。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from test_nl2sql_ontology_build import _FakeLegacyNl2SqlService

from app.features.nl2sql.ontology_build import OntologyBuildService
from app.features.nl2sql.ontology_markdown_workspace import (
    MarkdownConfirmRequest,
    MarkdownOntologyWorkspace,
)
from app.features.nl2sql.ontology_published_context import published_context
from app.features.nl2sql.ontology_router import OntologyApiRuntime
from app.features.nl2sql.ontology_semantic_layer import (
    catalog_fields,
    qa_join_pairs,
    verified_containment,
)
from app.features.nl2sql.ontology_store import InMemoryOntologyStore
from app.settings import get_settings


def test_build_and_publish_semantic_layer(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_ontology_build_mode", "auto")
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: False
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    service._embedding_client = SimpleNamespace(
        is_configured=lambda: True, embed_texts=lambda texts: [[1.0] for _ in texts]
    )
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    build = OntologyBuildService(runtime)
    job = build.run_persisted(build.start("sales", business_text="合成の命名指示").id)
    assert job.status == "succeeded", job.error_message_ja
    workspace = MarkdownOntologyWorkspace(runtime)
    prep = workspace.prepare("sales", job.draft_etag, "check", None)
    workspace.run_preparation("sales", prep["id"])
    check = workspace.preparation("sales", prep["id"])
    assert check["status"] == "ready", check
    release = workspace.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=prep["id"], draft_etag=job.draft_etag, confirmed=True
        ),
        "publish",
        None,
    )
    saved = workspace.snapshot("sales", release.revision_id)
    assert saved and len(saved["semantic_layer"]["concepts"]) == 2
    assert all(c["embedding"] == [1.0] for c in saved["semantic_layer"]["concepts"])
    assert saved["semantic_layer"]["joins"][0]["evidence"] == ["Oracle の宣言外部キー"]
    assert saved["artifacts"] == {}
    assert "合成の命名指示" in published_context(runtime, "sales", release.revision_id)
    limited = published_context(runtime, "sales", release.revision_id, {"APP.ORDERS": ["ID"]})
    assert "CUSTOMER_ID" not in limited and "合成の命名指示" not in limited


def test_qa_composite_join_and_containment() -> None:
    fields = catalog_fields(_FakeLegacyNl2SqlService().catalog.tables)
    pairs = qa_join_pairs(
        "select c.id from app.orders o join app.customers c on c.id=o.customer_id", fields
    )
    assert pairs == [(["APP.CUSTOMERS.ID"], ["APP.ORDERS.CUSTOMER_ID"])]

    def query(sql: str) -> tuple[list[str], list[tuple[int, int]]]:
        assert '"APP"."CUSTOMERS"' in sql and "EXISTS" in sql
        return [], [(10, 9)]

    assert verified_containment(*pairs[0], fields, query)
    assert not verified_containment(*pairs[0], fields, lambda sql: ([], [(10, 8)]))
    assert not verified_containment(*pairs[0], fields, lambda sql: ([], [(2, 2)]))


def test_incompatible_or_excluded_candidate_never_executes_sql() -> None:
    service = _FakeLegacyNl2SqlService()
    fields = catalog_fields(service.catalog.tables)
    key = "APP.ORDERS.CUSTOMER_ID"
    target = "APP.CUSTOMERS.ID"
    col = next(c for c in fields[key][0].columns if c.column_name == "CUSTOMER_ID")
    for data_type in ("VARCHAR2(100)", "CLOB", "XMLTYPE"):
        col.data_type = data_type
        assert verified_containment([key], [target], fields, lambda sql: pytest.fail(sql)) is None
    from app.features.nl2sql.models import SchemaColumnProfile

    col.data_type = "NUMBER"
    col.profile = SchemaColumnProfile(sampling="excluded")
    assert verified_containment([key], [target], fields, lambda sql: pytest.fail(sql)) is None


def test_removed_qa_cannot_supply_an_incremental_join() -> None:
    from app.features.nl2sql.ontology_models import QaPair
    from app.features.nl2sql.ontology_semantic_build import build_layer
    from app.features.nl2sql.ontology_semantic_layer import SemanticJoin

    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: False
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    qa = QaPair(
        question="合成の照合", sql="select * from app.orders a join app.customers b on a.id=b.id"
    )
    layer, fingerprints = build_layer(runtime, "sales", "", [qa], lambda: None)
    old_join = SemanticJoin(
        source=["APP.ORDERS.ID"], target=["APP.CUSTOMERS.ID"], evidence=["Q/A の SQL の JOIN"]
    )
    layer.joins.append(old_join)
    previous = {
        "semantic_layer": layer.model_dump(mode="json"),
        "semantic_table_fingerprints": fingerprints,
    }
    updated, _ = build_layer(runtime, "sales", "", [], lambda: None, previous)
    assert [j.source for j in updated.joins] == [["APP.ORDERS.CUSTOMER_ID"]]


def test_enabling_deepsec_hides_shared_draft_job_preparation_and_cached_release(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.features.nl2sql.models import Nl2SqlOntologyGraphSnapshot, SchemaColumnProfile
    from app.features.nl2sql.ontology_router import (
        OntologyMarkdownDraftPatch,
        QuerySessionApiCreate,
    )
    from app.features.nl2sql.ontology_service import OntologyNotFoundError

    marker = "合成サンプルの印"
    settings = get_settings()
    monkeypatch.setattr(settings, "oracle_deepsec_enabled", False)
    monkeypatch.setattr(settings, "nl2sql_ontology_build_mode", "auto")
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    service: Any = _FakeLegacyNl2SqlService()
    service._use_oracle_runtime = lambda: False
    service._enterprise_ai_client = SimpleNamespace(is_configured=lambda: False)
    service._embedding_client = SimpleNamespace(is_configured=lambda: False)
    col = service.catalog.tables[0].columns[0]
    col.profile = SchemaColumnProfile(sampling="sampled")
    col.sample_values = [marker]
    runtime = OntologyApiRuntime(legacy_service=service, store=InMemoryOntologyStore())
    build = OntologyBuildService(runtime)
    job = build.run_persisted(build.start("sales").id)
    assert marker in job.markdown_output
    workspace = MarkdownOntologyWorkspace(runtime)
    prep = workspace.prepare("sales", job.draft_etag, "test-prep", None)
    workspace.run_preparation("sales", prep["id"])
    confirm = MarkdownConfirmRequest(
        preparation_id=prep["id"], draft_etag=job.draft_etag, confirmed=True
    )
    rid = workspace.publish("sales", confirm, "test-publish", None).revision_id
    assert marker in runtime._published_release_graph(rid, profile_id="sales").model_dump_json()  # noqa: SLF001
    assert marker in runtime.published_markdown_for_revision(rid, profile_id="sales")
    state = runtime.save_ontology_markdown_draft(
        "sales",
        OntologyMarkdownDraftPatch(
            base_etag=runtime.ontology_markdown_state("sales").draft_etag,
            markdown=job.markdown_output + "\n",
        ),
    )
    assert marker in state.draft_markdown
    assert (
        state.draft_revision
        and marker not in runtime.ontology_revision(state.draft_revision.id).model_dump_json()
    )
    graph = Nl2SqlOntologyGraphSnapshot(revision_id=rid, nodes=[{"examples": [marker]}])
    assert marker in graph.model_dump_json()

    monkeypatch.setattr(settings, "oracle_deepsec_enabled", True)
    assert not workspace.snapshot("sales")
    assert not workspace.published_snapshot_id("sales")
    assert marker not in runtime.ontology_markdown_state("sales").model_dump_json()
    assert not runtime.draft_markdown_for_revision(job.draft_revision_id, profile_id="sales")
    assert marker not in build.list_profile_jobs("sales")[0].model_dump_json()
    assert marker not in graph.model_dump_json()
    service.resolve_allowed_objects = lambda profile_id, allowed: allowed
    session = runtime.create_session(
        QuerySessionApiCreate(profile_id="sales", question="件数を確認"),
        profile_confirmed=True,
        input_checked=True,
    ).session
    assert session.ontology_revision_id != rid
    assert not session.business_release_id
    for read in (
        lambda: workspace.preparation("sales", prep["id"]),
        lambda: workspace.snapshot("sales", rid),
        lambda: workspace.publish("sales", confirm, "test-publish", None),
        lambda: runtime.published_markdown_for_revision(rid, profile_id="sales"),
        lambda: runtime.ontology_revision(rid),
        lambda: runtime._published_release_graph(rid, profile_id="sales"),  # noqa: SLF001
        lambda: published_context(runtime, "sales", rid),
    ):
        with pytest.raises(OntologyNotFoundError):
            read()


def test_containment_quotes_identifiers_from_the_catalog() -> None:
    from app.features.nl2sql.models import SchemaColumn, SchemaTable
    from app.features.nl2sql.object_identity import catalog_match_key

    name = 'A"B'
    table = SchemaTable(
        owner="space owner",
        table_name="table.A",
        logical_name="合成",
        columns=[SchemaColumn(column_name=name, logical_name="合成", data_type="NUMBER")],
    )
    fields = catalog_fields([table])
    key = catalog_match_key(table.owner, table.table_name, name)

    def query(sql: str) -> tuple[list[str], list[tuple[int, int]]]:
        assert '"space owner"."table.A"' in sql and '"A""B"' in sql
        return [], [(4, 4)]

    assert verified_containment([key], [key], fields, query) == 1
    assert verified_containment(["表に無い列"], [key], fields, lambda sql: pytest.fail(sql)) is None
