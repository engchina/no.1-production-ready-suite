"""認可済みの範囲、公開版、同名、統合と出典ページを確認する。"""

from dataclasses import replace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pr_backend_core.api import OffsetParams

from app.api.routes.graph_governance import router
from app.clients import graph_quality as store
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_search import _id
from app.schemas.graph_governance import ChangedItem, Changes
from app.security.permissions import GRAPH_EDIT, GRAPH_PUBLISH, permission_for_route

PAGE = OffsetParams(limit=25, offset=0)
BASE = "/knowledge-bases/{knowledge_base_id}/graph/governance/quality"


@pytest.fixture
def graph(monkeypatch: pytest.MonkeyPatch) -> AuthorizedGraph:
    a, b = (Evidence(doc, "v", "c" + doc, "原文" + doc, (), i, i) for i, doc in enumerate("ab", 1))
    n = AuthorizedNode("kb", "合成 KB", "job", 1, None, None, (a,), "Ａ", "primary")
    nodes = (
        n,
        replace(n, item_id=2, title="a", evidence=(b,)),
        replace(n, item_id=3, title="別", type_id="t", type_name="型", evidence=(a, b)),
    )
    edge = AuthorizedEdge("kb", "合成 KB", "job", 1, None, None, (a,), 1, 2)
    visible = AuthorizedGraph(nodes, (edge,), False)
    monkeypatch.setattr(
        store, "_head", Mock(return_value=dict(build_id="job", edit_count=1, generation=1))
    )
    monkeypatch.setattr(store, "_read", Mock(return_value=visible))
    monkeypatch.setattr(
        store, "changes_for_graph", Mock(return_value=Changes(items=[], partial=False))
    )
    return visible


def test_quality_pages(graph: AuthorizedGraph) -> None:
    result = store.quality(Mock(kb_id="kb"), "duplicates", OffsetParams(limit=1, offset=1))
    assert {m.category: m.count for m in result.metrics} == dict(
        nodes=3,
        edges=1,
        duplicates=2,
        similar_names=0,
        unclassified_nodes=2,
        unclassified_edges=1,
        missing_evidence=None,
        isolated=1,
        pending=0,
    )
    assert result.items[0].label == "a" and result.total == 2 and not result.has_next
    assert store.quality(Mock(kb_id="kb"), "missing_evidence", PAGE).items == []
    isolated = store.quality(Mock(kb_id="kb"), "isolated", PAGE).items[0]
    assert isolated.label == "別" and isolated.evidence_count == 2
    second = store.sources(Mock(kb_id="kb"), isolated.item_id, OffsetParams(limit=1, offset=1))
    assert second.build_id == "job" and second.total == 2 and second.items[0].text == "原文b"
    edge = store.quality(Mock(kb_id="kb"), "edges", PAGE).items[0]
    assert edge.label == "Ａ → a"
    assert store.sources(Mock(kb_id="kb"), edge.item_id, PAGE).items[0].text == "原文a"
    assert "原文" not in result.model_dump_json()


def test_hidden_pending_and_revoked(
    graph: AuthorizedGraph, monkeypatch: pytest.MonkeyPatch
) -> None:
    key = _id(graph.nodes[0], "n", 1)
    limited = AuthorizedGraph(graph.nodes[1:], (), False)
    draft = ChangedItem(
        item_id=key, kind="node", label="Ａ", hidden=True, has_draft=True, revision=2
    )
    monkeypatch.setattr(store, "_read", Mock(side_effect=[limited, graph] * 3))
    monkeypatch.setattr(
        store, "changes_for_graph", Mock(return_value=Changes(items=[draft], partial=False))
    )
    assert store.quality(Mock(kb_id="kb"), "duplicates", PAGE).total == 0
    assert store.quality(Mock(kb_id="kb"), "pending", PAGE).items[0].item_id == key
    assert store.sources(Mock(kb_id="kb"), key, PAGE).total == 1
    monkeypatch.setattr(store, "_read", Mock(return_value=limited))
    monkeypatch.setattr(
        store, "changes_for_graph", Mock(return_value=Changes(items=[], partial=False))
    )
    with pytest.raises(KeyError):
        store.sources(Mock(kb_id="kb"), key, PAGE)


def test_merge_sources_preserved(graph: AuthorizedGraph, monkeypatch: pytest.MonkeyPatch) -> None:
    a, b, c = graph.nodes
    key = _id(a, "n", 1)
    merged = replace(graph, nodes=(a, replace(b, merge_into=key), c))
    monkeypatch.setattr(store, "_read", Mock(side_effect=[merged, graph] * 2))
    assert store.quality(Mock(kb_id="kb"), "nodes", PAGE).total == 2
    assert store.sources(Mock(kb_id="kb"), key, PAGE).total == 2


def test_revoked_during_read_and_limits(
    graph: AuthorizedGraph, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(store, "_read", Mock(side_effect=[graph, AuthorizedGraph((), (), False)]))
    with pytest.raises(BuildConflict):
        store.quality(Mock(kb_id="kb"), "nodes", PAGE)
    monkeypatch.setattr(store, "_read", Mock(side_effect=TimeoutError))
    page = store.quality(Mock(kb_id="kb"), "isolated", PAGE)
    assert all(m.count is None and m.reason == "LIMIT" for m in page.metrics) and not page.items
    monkeypatch.setattr(store, "_read", Mock(return_value=AuthorizedGraph((), (), True)))
    with pytest.raises(BuildConflict):
        store.sources(Mock(kb_id="kb"), _id(graph.nodes[0], "n", 1), PAGE)
    monkeypatch.setattr(store, "_head", Mock(return_value=None))
    assert all(
        m.reason == "NO_PUBLICATION" for m in store.quality(Mock(kb_id="kb"), "nodes", PAGE).metrics
    )
    with pytest.raises(KeyError):
        store.sources(Mock(kb_id="kb"), _id(graph.nodes[0], "n", 1), PAGE)


def test_require_management_and_validate_parameters() -> None:
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        for suffix in ("", "/sources"):
            assert permission_for_route("GET", BASE + suffix) == frozenset(
                {GRAPH_EDIT, GRAPH_PUBLISH}
            )
        path = BASE.format(knowledge_base_id="kb")
        for query in ("?limit=101", "?offset=-1", "?category=unknown", "/sources?item_id=bad"):
            assert client.get(path + query).status_code == 422


def test_review_ids_must_be_current_and_visible(
    graph: AuthorizedGraph, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        store, "_head", Mock(return_value=dict(build_id="job", edit_count=1, generation=2))
    )
    key = _id(graph.nodes[0], "n", 1)
    monkeypatch.setattr(store, "_review_ids", Mock(return_value={key, "unknown"}))
    out = store.quality(Mock(kb_id="kb"), "pending", PAGE)
    assert [item.item_id for item in out.items] == [key]
    monkeypatch.setattr(store, "_review_ids", Mock(side_effect=BuildConflict))
    out = store.quality(Mock(kb_id="kb"), "pending", PAGE)
    assert not out.items
    metrics = {m.category: m for m in out.metrics}
    assert metrics["pending"].count is None and metrics["pending"].reason == "UNVERIFIABLE"
    assert metrics["nodes"].count == 3


def test_pending_edge_has_no_borrowed_evidence(
    graph: AuthorizedGraph, monkeypatch: pytest.MonkeyPatch
) -> None:
    edge = replace(graph.edges[0], item_id=-1, evidence=(), manual=True, requires_proof=True)
    original = replace(graph, edges=(*graph.edges, edge))
    key = _id(edge, "e", -1)
    draft = ChangedItem(
        item_id=key, kind="edge", label="確認待ち", hidden=False, has_draft=True, revision=1
    )
    monkeypatch.setattr(store, "_read", Mock(side_effect=[graph, original] * 5))
    changes = Mock(return_value=Changes(items=[draft], partial=False))
    monkeypatch.setattr(store, "changes_for_graph", changes)
    jobs = Mock(kb_id="kb")
    (item,) = store.quality(jobs, "pending", PAGE).items
    assert (item.item_id, item.label, item.evidence_count) == (key, "Ａ → a", 0)
    assert store.sources(jobs, key, PAGE).total == 0
    assert store.quality(jobs, "edges", PAGE).total == 1
    changes.return_value = Changes(items=[], partial=False)
    assert store.quality(jobs, "pending", PAGE).total == 0
    with pytest.raises(KeyError):
        store.sources(jobs, key, PAGE)


def test_similar_names_only_compare_current_visible_nodes(
    graph: AuthorizedGraph, monkeypatch: pytest.MonkeyPatch
) -> None:
    nodes = tuple(
        replace(n, title=name)
        for n, name in zip(graph.nodes, ("合成部署", "合成部所", "合成部署"), strict=True)
    )
    visible = AuthorizedGraph(nodes, (), False)
    monkeypatch.setattr(store, "_read", Mock(return_value=visible))
    jobs = Mock(kb_id="kb")
    result = store.quality(jobs, "similar_names", OffsetParams(limit=1, offset=0))
    assert result.total == 3 and result.has_next
    peer = result.items[0].similar_to
    assert peer and peer.label != result.items[0].label
    assert store.sources(jobs, peer.item_id, PAGE).total >= 1
    exact = store.quality(jobs, "duplicates", PAGE)
    assert exact.total == 2 and all(item.similar_to is None for item in exact.items)
    limited = AuthorizedGraph((nodes[0], nodes[2]), (), False)
    monkeypatch.setattr(store, "_read", Mock(side_effect=[limited, visible]))
    result = store.quality(jobs, "similar_names", PAGE)
    assert result.total == 0 and "合成部所" not in result.model_dump_json()


def test_similar_names_index() -> None:
    from app.rag.graph_similar_names import similar_names

    assert similar_names({"a": "abc", "b": "abxc"}) == {"a": "b", "b": "a"}
    assert similar_names({"a": "abc", "b": "axc"}) == {"a": "b", "b": "a"}
    assert similar_names({"a": "ab", "b": "ac", "c": "abc", "d": "abc", "e": "axz"}) == {}
    assert similar_names({"a": "abc", "b": "bca"}) == {}
    assert similar_names({"a": "a" * 1500}) is None


def test_similar_names_limit_does_not_mask_exact_duplicates(
    graph: AuthorizedGraph, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.rag import graph_similar_names

    monkeypatch.setattr(graph_similar_names, "_MAX_KEY_CHARS", 3)
    nodes = tuple(
        replace(node, title="合成部署" if node.item_id != 3 else "合成部所") for node in graph.nodes
    )
    monkeypatch.setattr(store, "_read", Mock(return_value=AuthorizedGraph(nodes, (), False)))
    result = store.quality(Mock(kb_id="kb"), "similar_names", PAGE)
    metrics = {item.category: item for item in result.metrics}
    assert metrics["similar_names"].count is None and metrics["similar_names"].reason == "LIMIT"
    assert not result.items and metrics["duplicates"].count == 2
