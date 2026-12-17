"""別のナレッジベースへの一意な直接参照だけを表示する。"""

from dataclasses import replace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.rag import graph_citation_plan, graph_citations
from app.rag import graph_citation_scope as scope
from app.rag import graph_cross_kb_suggestions as service
from app.rag.cross_references import ReferenceTarget
from app.rag.reference_graph import walk_references
from app.schemas.search import RetrievedChunk
from app.security.permissions import MENU_GRAPH_SEARCH, ROUTE_PERMISSIONS
from tests.test_graph_citation_scope import fixture as fixture
from tests.test_reference_expansion_plan import target

URL = "/graph/citations/suggestions"


@pytest.fixture
def case(fixture: Mock, monkeypatch: pytest.MonkeyPatch) -> Mock:
    fixture.candidates = scope.catalog(Mock(), ["A", "B"])
    fixture.body = {"profile_id": "p", "kb_id": "A", "source_id": fixture.candidates[0].source_id}
    fixture.choose = AsyncMock()
    monkeypatch.setattr(graph_citation_plan, "choose", fixture.choose)
    monkeypatch.setattr(graph_citations, "get_profile_scope", fixture.allowed)
    monkeypatch.setattr(service, "OracleClient", lambda: fixture.reader)
    app = FastAPI()
    app.include_router(api.router)
    fixture.client = TestClient(app)
    return fixture


def test_direct_only(case: Mock) -> None:
    assert ROUTE_PERMISSIONS["POST", URL] == {MENU_GRAPH_SEARCH}
    _, root, mid = case.originals.return_value
    root.text = "📗" + root.text
    response = case.client.post(URL, json=case.body)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["source"]["source_id"] == case.body["source_id"]
    assert data["source"]["text"] == root.text
    assert data["ambiguous"] == data["unresolved"] == 0
    (item,) = data["items"]
    assert item["quote"] == root.text[item["start"] : item["end"]] == "第2章"
    assert item["target"]["kb_id"] == "B"
    assert item["target"]["source_id"] == case.candidates[1].source_id
    assert item["target"]["text"] == mid.text
    case.choose.assert_not_awaited()


@pytest.mark.parametrize("reason", ["shared", "repeated", "missing", "same", "unpublished"])
def test_no_suggestion(case: Mock, reason: str) -> None:
    graph = case.load.return_value
    root = case.originals.return_value[1]
    if reason == "shared":
        case.load.return_value = replace(
            graph, nodes=(*graph.nodes, replace(graph.nodes[2], knowledge_base_id="A", item_id=4))
        )
    if reason == "same":
        case.load.return_value = replace(
            graph,
            nodes=(*graph.nodes[:2], replace(graph.nodes[2], knowledge_base_id="A", item_id=4)),
        )
    if reason == "repeated":
        root.text += root.text
    if reason == "missing":
        root.text = "他の表記"
    if reason == "unpublished":
        case.load.return_value = replace(graph, nodes=graph.nodes[:2])
        case.originals.return_value = case.originals.return_value[:2]
    data = case.client.post(URL, json=case.body).json()["data"]
    assert data["items"] == []
    assert data["ambiguous"] == int(reason in ("shared", "repeated"))
    assert data["unresolved"] == int(reason in ("missing", "unpublished"))


@pytest.mark.parametrize(
    "reason",
    [
        "revoked",
        "changed",
        "current",
        "origin",
        "outside",
        "extra",
        "partial",
        "truncated",
        "budget",
    ],
)
def test_closed(case: Mock, reason: str, monkeypatch: pytest.MonkeyPatch) -> None:
    if reason == "revoked":
        case.allowed.side_effect = [{"A", "B"}] * 3 + [{"A"}]
    if reason == "changed":
        graph = case.load.return_value
        case.load.side_effect = [
            graph,
            graph,
            replace(graph, nodes=(*graph.nodes[:2], replace(graph.nodes[2], build_id="new"))),
        ]
    if reason == "current":
        case.current.return_value = False
    if reason == "origin":
        case.body["kb_id"] = "B"
    if reason == "outside":
        case.body["kb_ids"] = ["A", "C"]
    if reason == "extra":
        case.body["confirm_cost"] = True
    if reason == "partial":
        case.load.return_value = replace(case.load.return_value, partial=True)
    if reason == "truncated":
        case.reader.truncated = True
    if reason == "budget":
        monkeypatch.setattr(service, "_MAX_TEXT", len(case.originals.return_value[1].text))
    response = case.client.post(URL, json=case.body)
    assert response.status_code == (
        422 if reason in ("extra", "partial", "truncated", "budget") else 404
    )
    assert case.originals.return_value[1].text not in response.text
    case.choose.assert_not_awaited()


@pytest.mark.parametrize("includes_root", [True, False])
async def test_overlapping_labels_keep_all_targets(case: Mock, includes_root: bool) -> None:
    other, root, first = case.originals.return_value
    root.text += " 第3章も参照。"

    async def links(source: RetrievedChunk) -> list[ReferenceTarget]:
        assert source == root
        return [target(2), target(3)]

    async def read(source: RetrievedChunk, link: ReferenceTarget) -> list[RetrievedChunk]:
        return [first] if link.key == "2" else [root if includes_root else first, other]

    path = await walk_references(root, links, read, lambda: False, 3, 1000, direct_only=True)
    assert path.rows == [first, other]
    response = service._collect(
        case.candidates[0], scope._entries(Mock(), ["A", "B"]), root, path, False
    )
    assert response.ambiguous == 1
    assert [r.quote for r in response.items] == ["第2章"]


def test_origin_selected_in_shared_source(case: Mock) -> None:
    graph = case.load.return_value
    shared = replace(graph.nodes[1], knowledge_base_id="C", item_id=3)
    case.load.return_value = replace(graph, nodes=(*graph.nodes, shared))
    case.allowed.return_value = {"A", "B", "C"}
    first = scope.catalog(Mock(), ["A", "B", "C"])[0]
    kb_id, source_id = first.origins[1]
    data = case.client.post(URL, json={**case.body, "kb_id": kb_id, "source_id": source_id}).json()[
        "data"
    ]
    assert (data["source"]["kb_id"], data["source"]["source_id"]) == ("C", source_id)
    assert data["items"][0]["target"]["kb_id"] == "B"


def test_transient_publication(case: Mock) -> None:
    graph = case.load.return_value
    updated = replace(graph, nodes=(*graph.nodes[:2], replace(graph.nodes[2], build_id="new")))
    case.load.side_effect = [graph, updated, updated, graph]
    assert case.client.post(URL, json=case.body).status_code == 404
