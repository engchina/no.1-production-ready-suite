"""ページ間の権限・版・経路の一貫性。"""

import secrets
from dataclasses import replace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.rag import graph_pages as pages
from app.schemas.graph_search import GraphSearchRequest


def _graph() -> AuthorizedGraph:
    def refs(i: int) -> tuple[Evidence, ...]:
        return (Evidence(str(i), "v", str(i), f"合成の原文{i}", (), i, i),)

    nodes = tuple(
        AuthorizedNode("k", "K", "v", i, None, None, refs(i), str(i), "primary")
        for i in range(1, 9)
    )
    edges = tuple(
        AuthorizedEdge("k", "K", "v", i, None, None, refs(i), i, i + 1) for i in range(1, 8)
    )
    return AuthorizedGraph(nodes, edges, False)


@pytest.mark.parametrize("browse", [False, True])
def test_pages_are_self_contained(monkeypatch: pytest.MonkeyPatch, browse: bool) -> None:
    monkeypatch.setattr(
        pages, "current_audit_request_context", lambda: Mock(user_uuid="a", tenant_id_hash="t")
    )
    req = GraphSearchRequest(
        profile_id="p", mode="browse" if browse else "question", question="1", max_hops=2, limit=3
    )
    graph = _graph()
    secret = secrets.token_hex(32)
    i = 0
    seen: set[str] = set()
    while True:
        result = pages.page(graph, req, "search", ["k"], secret=secret)
        i += 1
        assert result.page == i <= 10 and 0 < len(result.nodes) <= 3
        ids = {n.id for n in result.nodes}
        seen.update(n.label for n in result.nodes)
        assert all(e.source in ids and e.target in ids for e in result.edges)
        assert {r for n in [*result.nodes, *result.edges] for r in n.evidence_ids} == {
            r.id for r in result.evidence
        }
        if i > 1:
            back = pages.page(
                graph,
                req.model_copy(update={"cursor": result.previous_cursor}),
                "search",
                ["k"],
                secret=secret,
            )
            assert back.page == i - 1
        if not result.next_cursor:
            break
        req = req.model_copy(update={"cursor": result.next_cursor})
    if browse:
        assert seen == {str(i) for i in range(1, 9)} and i > 1


def test_cursor_rejected_after_change(monkeypatch: pytest.MonkeyPatch) -> None:
    actor = Mock(user_uuid="a", tenant_id_hash="t")
    monkeypatch.setattr(pages, "current_audit_request_context", lambda: actor)
    req = GraphSearchRequest(profile_id="p", mode="browse", limit=3)
    graph = _graph()
    secret = secrets.token_hex(32)
    cursor = pages.page(graph, req, "search", ["k"], secret=secret).next_cursor
    assert cursor
    req = req.model_copy(update={"cursor": cursor})
    for g, q, keys in [
        (graph, req.model_copy(update={"cursor": cursor + "x"}), ["k"]),
        (graph, req, ["other"]),
        (graph, req.model_copy(update={"limit": 4}), ["k"]),
        (replace(graph, nodes=graph.nodes[:-1]), req, ["k"]),
        (
            replace(graph, nodes=tuple(replace(n, build_id="new") for n in graph.nodes), edges=()),
            req,
            ["k"],
        ),
    ]:
        with pytest.raises(HTTPException) as exc:
            pages.page(g, q, "search", keys, secret=secret)
        assert exc.value.status_code == 409
    actor.user_uuid = "b"
    with pytest.raises(HTTPException):
        pages.page(graph, req, "search", ["k"], secret=secret)

    actor.user_uuid = "a"
    monkeypatch.setattr("app.rag.signed_url.time.time", lambda: 10**11)
    with pytest.raises(HTTPException) as expired:
        pages.page(graph, req, "search", ["k"], secret=secret)
    assert expired.value.status_code == 409


def test_timeout_does_not_issue_cursor(monkeypatch: pytest.MonkeyPatch) -> None:
    actor = Mock(user_uuid="a", tenant_id_hash="t")
    monkeypatch.setattr(pages, "current_audit_request_context", lambda: actor)
    req = GraphSearchRequest(profile_id="p", mode="browse", limit=3)
    secret = secrets.token_hex(32)
    cursor = pages.page(_graph(), req, "search", ["k"], secret=secret).next_cursor
    assert cursor
    from itertools import count

    monkeypatch.setattr("app.rag.graph_search.monotonic", count(0, 5).__next__)
    result = pages.page(_graph(), req, "search", ["k"], secret=secret)
    assert result.truncated and not result.next_cursor
    assert "_timed_out" not in result.model_dump()
    with pytest.raises(HTTPException) as exc:
        pages.page(
            _graph(), req.model_copy(update={"cursor": cursor}), "search", ["k"], secret=secret
        )
    assert exc.value.status_code == 503
