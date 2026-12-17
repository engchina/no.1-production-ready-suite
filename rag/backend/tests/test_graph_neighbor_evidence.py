"""近傍探索で既出の原文しかない経路を後に回す場合の表示順と上限。"""

import secrets
from dataclasses import replace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api.routes import graph_search as api
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.rag import graph_pages
from app.rag.graph_search import SearchLimits, _id, search_graph
from app.schemas.graph_search import GraphSearchRequest as Request


def _graph(*, shared: bool = False, edge_only: bool = False) -> tuple[AuthorizedGraph, Request]:
    def refs(i: int) -> tuple[Evidence, ...]:
        value = 1 if shared else i
        return (Evidence("doc", "v", str(value), f"合成原文{value}", (), value, value),)

    nodes = tuple(
        AuthorizedNode("k", "K", "b", i, None, None, refs(ref), str(i), "primary")
        for i, ref in enumerate((1, 1, 2, 2 if edge_only else 3, 4), 1)
    )
    edges = tuple(
        AuthorizedEdge("k", "K", "b", i, None, None, refs(ref), a, b)
        for i, (a, b, ref) in enumerate(
            ((1, 2, 1), (1, 3, 1), (3, 4, 3 if edge_only else 2), (2, 5, 1)), 1
        )
    )
    return AuthorizedGraph(nodes, edges, False), Request(
        node_id=_id(nodes[0], "n", 1), direction="out", limit=3, max_hops=2
    )


@pytest.mark.parametrize("edge_only", [True, False])
def test_new_source_before_repeated_neighbor(edge_only: bool) -> None:
    graph, request = _graph(edge_only=edge_only)
    assert "prefer_new_evidence" not in request.model_dump()
    first = search_graph(graph, request, operation="neighbors")
    assert {r.chunk_id for r in first.evidence} == {"1", "2"}
    request.prefer_new_evidence = True
    result = search_graph(graph, request, operation="neighbors")
    assert {r.chunk_id for r in result.evidence} == {"1", "2", "3"}
    assert [n.label for n in result.nodes] == ["1", "3", "4"]
    assert result.truncated
    request.limit = 5
    complete = search_graph(graph, request, operation="neighbors")
    assert not complete.truncated
    assert {n.label for n in complete.nodes} == {"1", "2", "3", "4", "5"}
    assert len(complete.paths) == 4


@pytest.mark.parametrize("limit", [2, 3, 5])
def test_all_shared_preserves_order_and_limits(limit: int) -> None:
    graph, request = _graph(shared=True)
    request.limit = limit
    preferred = request.model_copy(update={"prefer_new_evidence": True})
    for limits in (SearchLimits(), SearchLimits(visits=4), SearchLimits(fanout=1)):
        expected = search_graph(graph, request, operation="neighbors", limits=limits)
        assert search_graph(graph, preferred, operation="neighbors", limits=limits) == expected


def test_evidence_limit_and_scope_still_apply() -> None:
    graph, request = _graph()
    request.prefer_new_evidence = True
    request.limit = 5
    capped = search_graph(graph, request, operation="neighbors", limits=SearchLimits(evidence=2))
    assert "evidence" in capped._stops and len(capped.evidence) == 2
    assert all(
        set(item.evidence_ids) <= {r.id for r in capped.evidence}
        for item in (*capped.nodes, *capped.edges)
    )
    request.kb_ids = ["other"]
    assert not search_graph(graph, request, operation="neighbors").nodes
    request.kb_ids = ["k"]
    hidden = replace(graph, nodes=tuple(n for n in graph.nodes if n.item_id != 3))
    assert {n.label for n in search_graph(hidden, request, operation="neighbors").nodes} == {
        "1",
        "2",
        "5",
    }


def test_signed_pages_recheck_order_and_visibility(monkeypatch: pytest.MonkeyPatch) -> None:
    graph, request = _graph()
    secret = secrets.token_hex(32)
    monkeypatch.setattr(
        graph_pages,
        "current_audit_request_context",
        lambda: Mock(user_uuid="a", tenant_id_hash="t"),
    )
    request.prefer_new_evidence = True
    first = graph_pages.page(graph, request, "neighbors", ["k"], secret=secret)
    assert [n.label for n in first.nodes] == ["1", "3", "4"]
    assert first.next_cursor
    request.cursor = first.next_cursor
    second = graph_pages.page(graph, request, "neighbors", ["k"], secret=secret)
    assert {n.label for n in second.nodes} == {"1", "2", "5"}
    for view, req in [
        (replace(graph, nodes=graph.nodes[:-1]), request),
        (graph, request.model_copy(update={"prefer_new_evidence": False})),
    ]:
        with pytest.raises(HTTPException) as error:
            graph_pages.page(view, req, "neighbors", ["k"], secret=secret)
        assert error.value.status_code == 409


async def test_flag_only_for_neighbors() -> None:
    with pytest.raises(ValidationError):
        Request.model_validate({"prefer_new_evidence": 1})
    for operation in (api.paths, api.search):
        with pytest.raises(HTTPException) as error:
            await operation(
                Request(question="合成", source_id="a", target_id="b", prefer_new_evidence=True)
            )
        assert error.value.status_code == 422
