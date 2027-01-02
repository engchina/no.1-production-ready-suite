"""「オントロジー構築」の状態の取得が軽いこと（#7702）と、公開版が今の範囲で使えるかを
SQL 生成と同じ照合で返すこと（#7701）。

状態の取得は、以前は最新の下書きを選ぶために下書きの版ごとのグラフ（DB 構造全体のノードと辺）を
読み、DB を読む間オントロジーの runtime の lock を持ち続けていた。
"""

from __future__ import annotations

import threading
from collections import Counter
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_nl2sql_markdown_unification import prepared_workspace

from app.features.nl2sql import router as nl2sql_router
from app.features.nl2sql.ontology_markdown_workspace import (
    MarkdownConfirmRequest,
    MarkdownOntologyWorkspace,
)
from app.features.nl2sql.ontology_published_context import published_context
from app.features.nl2sql.ontology_router import OntologyApiRuntime
from app.features.nl2sql.ontology_service import OntologyGateBlockedError
from app.features.nl2sql.service import nl2sql_service
from app.settings import get_settings


@pytest.fixture(autouse=True)
def _settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "auth_mode", "local")
    monkeypatch.setattr(get_settings(), "nl2sql_ontology_worker_mode", "external")


def _publish(svc: MarkdownOntologyWorkspace, preparation: dict[str, Any], key: str) -> str:
    return svc.publish(
        "sales",
        MarkdownConfirmRequest(
            preparation_id=preparation["id"],
            draft_etag=preparation["draft_etag"],
            expected_head=preparation["expected_head"],
            confirmed=True,
        ),
        key,
        None,
    ).id


def _published() -> tuple[OntologyApiRuntime, MarkdownOntologyWorkspace, str]:
    rt, svc, _parser, preparation = prepared_workspace()
    return rt, svc, _publish(svc, preparation, "first")


def _add_drafts(rt: OntologyApiRuntime, count: int) -> None:
    """公開版と同じ本文で、下書きの版を増やす。"""
    state = rt.ontology_markdown_state("sales")
    assert state.draft_revision is not None
    for index in range(count):
        rt.create_build_markdown_draft(
            profile_id="sales",
            base_revision_id=state.draft_revision.id,
            payloads=[],
            titles=[],
            markdown=state.draft_layer_json,
            note=f"版 {index}",
            semantic_table_fingerprints={},
        )


def _count_reads(monkeypatch: pytest.MonkeyPatch, rt: OntologyApiRuntime) -> Counter[str]:
    reads: Counter[str] = Counter()
    for name in ("get_document", "list_documents"):
        original = getattr(rt.store, name)

        def recorder(collection: str, *args: Any, _original: Any = original, **kwargs: Any) -> Any:
            reads[collection] += 1
            return _original(collection, *args, **kwargs)

        monkeypatch.setattr(rt.store, name, recorder)
    return reads


def test_state_reads_do_not_grow_with_draft_versions(monkeypatch: pytest.MonkeyPatch) -> None:
    rt, _svc, _release = _published()
    counts: list[Counter[str]] = []
    versions: list[int | None] = []
    for added in (0, 6):
        _add_drafts(rt, added)
        with monkeypatch.context() as patch:
            reads = _count_reads(patch, rt)
            versions.append(rt.ontology_markdown_state("sales").draft_version)
            counts.append(reads)
    assert versions == [1, 7]
    for reads in counts:
        assert reads["nodes"] == 0 and reads["edges"] == 0
    assert counts[0] == counts[1]


def test_state_does_not_wait_for_the_runtime_lock() -> None:
    """別の処理が lock を持ったまま DB を読んでいても、状態の取得は待たない。"""
    rt, _svc, _release = _published()
    done = threading.Event()

    def read() -> None:
        rt.ontology_markdown_state("sales")
        done.set()

    with rt._lock:  # lock を持ったまま DB を読む別の処理の代わり
        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        assert done.wait(10)
    reader.join(5)


@pytest.mark.usefixtures("local_ontology_ranking")
def test_status_matches_sql_generation_and_clears_after_republishing() -> None:
    rt, svc, release = _published()
    assert rt.ontology_markdown_state("sales").ontology_status == "current"
    assert svc.publication_statuses(["sales", "other"]) == {"sales": "current"}
    assert published_context(rt, "sales", release, question="受注")

    rt.legacy_service.catalog.tables[0].columns[2].data_type = "VARCHAR2"
    with pytest.raises(OntologyGateBlockedError):
        published_context(rt, "sales", release, question="受注")
    state = rt.ontology_markdown_state("sales")
    assert state.ontology_status == "changed"
    assert state.published_revision is not None and state.published_revision.id == release
    assert svc.publication_statuses(["sales"]) == {"sales": "changed"}

    preparation = svc.prepare("sales", state.draft_etag, "second", None)
    svc.run_preparation("sales", preparation["id"])
    republished = _publish(svc, svc.preparation("sales", preparation["id"]), "second")
    assert rt.ontology_markdown_state("sales").ontology_status == "current"
    assert svc.publication_statuses(["sales"]) == {"sales": "current"}
    assert published_context(rt, "sales", republished, question="受注")


def test_status_is_unresolved_when_the_scope_cannot_be_determined() -> None:
    """同じ名前の表が 2 つの所有者にあると、所有者の無い対象は 1 つに決まらない。"""
    rt, svc, _release = _published()
    catalog = rt.legacy_service.catalog
    catalog.tables.append(catalog.tables[0].model_copy(update={"owner": "OTHER"}, deep=True))
    rt.legacy_service.profile = rt.legacy_service.profile.model_copy(
        update={"allowed_tables": ["ORDERS", "APP.CUSTOMERS"]}
    )
    assert rt.ontology_markdown_state("sales").ontology_status == "unresolved"
    assert svc.publication_statuses(["sales"]) == {"sales": "unresolved"}


def test_status_is_none_without_a_publication() -> None:
    rt, svc, _parser, _preparation = prepared_workspace()
    assert rt.ontology_markdown_state("sales").ontology_status == "none"
    assert svc.publication_statuses(["sales"]) == {}


def test_profile_list_returns_the_status_and_changes_its_etag(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """公開版の状態だけが変わったときも、古い一覧を 304 で使い続けない。"""
    statuses: dict[str, str] = {"default": "current"}
    monkeypatch.setattr(nl2sql_service, "profile_ontology_statuses", lambda _ids: dict(statuses))
    app = FastAPI()
    app.include_router(nl2sql_router.router)
    client = TestClient(app)

    def load(etag: str = "") -> Any:
        headers = {"If-None-Match": etag} if etag else {}
        return client.get("/nl2sql/profiles/search", headers=headers)

    first = load()
    items = {item["id"]: item for item in first.json()["data"]["items"]}
    assert items["default"]["ontology_status"] == "current"
    assert load(first.headers["ETag"]).status_code == 304

    statuses["default"] = "changed"
    second = load(first.headers["ETag"])
    assert second.status_code == 200
    items = {item["id"]: item for item in second.json()["data"]["items"]}
    assert items["default"]["ontology_status"] == "changed"
