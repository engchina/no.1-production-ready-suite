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
