"""合成した二つの KB で公開先の経路と認可の境界を検証する。"""

from collections.abc import Callable
from typing import Any
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.clients.graph_authorized import AuthorizedGraph, AuthorizedNode, Evidence
from app.security.permissions import KNOWLEDGE_BASES_MANAGE, MENU_GRAPH_SEARCH, ROUTE_PERMISSIONS


def _node(kb: str) -> AuthorizedNode:
    return AuthorizedNode(
        kb,
        kb,
        "build",
        1,
        None,
        None,
        (Evidence(kb, "version", "chunk", "合成原文" + kb, (), 1, 1),),
        "合成" + kb,
        "primary",
    )


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    def load(conn: object, *, knowledge_base_ids: list[str]) -> AuthorizedGraph:
        return AuthorizedGraph(tuple(_node(key) for key in knowledge_base_ids), (), False)

    app = FastAPI()
    app.include_router(api.router)
    app.include_router(api.kb_router)
    monkeypatch.setattr(api, "OracleClient", lambda: Mock(_run_transaction=transaction))
    monkeypatch.setattr(api, "get_profile_scope", lambda c, p: {"a": "A", "b": "B"})
    monkeypatch.setattr(api, "load_authorized_graph", load)
    return TestClient(app)


@pytest.mark.parametrize("operation", ["search", "neighbors", "paths"])
def test_routes_have_separate_permissions(operation: str) -> None:
    assert ROUTE_PERMISSIONS["POST", "/graph/" + operation] == {MENU_GRAPH_SEARCH}
    assert ROUTE_PERMISSIONS["POST", "/knowledge-bases/{knowledge_base_id}/graph/" + operation] == {
        KNOWLEDGE_BASES_MANAGE
    }
    assert ROUTE_PERMISSIONS["GET", "/graph/profiles/{profile_id}/scope"] == {MENU_GRAPH_SEARCH}


def test_scope_and_selection(client: TestClient) -> None:
    assert client.get("/graph/profiles/p/scope").json()["data"]["knowledge_bases"] == [
        {"id": "a", "name": "A"},
        {"id": "b", "name": "B"},
    ]
    payload = {"mode": "browse", "profile_id": "p"}
    for selection, expected in (
        ({}, {"a", "b"}),
        ({"kb_ids": ["a", "a"]}, {"a"}),
        ({"kb_ids": []}, set()),
    ):
        result = client.post("/graph/search", json={**payload, **selection}).json()["data"]
        assert {n["kb_id"] for n in result["nodes"]} == expected
        assert {e["document_id"] for e in result["evidence"]} == expected
    assert (
        client.post("/graph/search", json={**payload, "kb_ids": ["a", "hidden"]}).status_code == 404
    )


def test_scope_change_disappears(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(api, "get_profile_scope", Mock(side_effect=[{"a": "A"}, {}]))
    response = client.post("/graph/search", json={"profile_id": "p", "mode": "browse"})
    assert response.status_code == 404
    assert "合成原文" not in response.text


def test_kb_cannot_switch_to_profile(client: TestClient) -> None:
    url = "/knowledge-bases/a/graph/search"
    payload = {"question": "合成"}
    result = client.post(url, json=payload).json()["data"]
    assert [n["kb_id"] for n in result["nodes"]] == ["a"]
    override: dict[str, Any]
    for override in ({"profile_id": "p"}, {"kb_ids": ["b"]}, {"kb_ids": []}):
        assert client.post(url, json={**payload, **override}).status_code == 422
    assert client.post("/graph/search", json=payload).status_code == 422


def test_expansion_checks_current_scope(client: TestClient) -> None:
    payload = {"profile_id": "p", "mode": "browse"}
    nodes = client.post("/graph/search", json=payload).json()["data"]["nodes"]
    start = nodes[0]["id"]
    other = nodes[1]["kb_id"]
    for op, fields in (
        ("neighbors", {"node_id": start}),
        ("paths", {"source_id": start, "target_id": start}),
    ):
        url = "/graph/" + op
        assert client.post(url, json=payload).status_code == 422
        result = client.post(url, json={**payload, **fields, "kb_ids": [other]}).json()["data"]
        assert not result["nodes"] and not result["evidence"] and not result["paths"]


def test_input_validation(client: TestClient) -> None:
    for extra in ({"question": " "}, {"question": "合成", "max_hops": 100}, {"sql": "x"}):
        assert client.post("/graph/search", json={"profile_id": "p", **extra}).status_code == 422


def test_answer_requires_explicit_selection_and_both_permissions(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import AsyncMock

    from app.schemas.search import SearchResponse
    from app.security.permissions import MENU_CHAT

    allowed = {MENU_GRAPH_SEARCH, MENU_CHAT}
    principal = Mock()
    principal.has_permission.side_effect = lambda p: p in allowed
    monkeypatch.setattr(api, "current_principal", lambda req: principal)
    monkeypatch.setattr(
        api, "get_settings", lambda: Mock(rag_chat_enabled=True, rag_search_top_k_default=2)
    )
    monkeypatch.setattr(api, "enforce_rate_limit", Mock())
    monkeypatch.setattr(api, "_search_run_recorder", Mock())
    generate = AsyncMock(return_value=SearchResponse(answer="合成", trace_id="t", elapsed_ms=1))
    monkeypatch.setattr(api, "_run_search_with_timeout", generate)
    a, b, c = ("s_" + str(i) * 64 for i in range(3))

    def ask(ids: list[str]) -> int:
        return client.post(
            "/graph/answer", json={"profile_id": "p", "question": "合成", "source_ids": ids}
        ).status_code

    assert ROUTE_PERMISSIONS["POST", "/graph/answer"] == {MENU_GRAPH_SEARCH}
    for ids in ([], [a, b, c], [a, a], ["invalid"]):
        assert ask(ids) == 422
    for permission in [MENU_CHAT, MENU_GRAPH_SEARCH]:
        allowed.remove(permission)
        assert ask([a]) == 403
        allowed.add(permission)
    generate.assert_not_awaited()
    assert ask([a, b]) == 200
    assert generate.await_args and generate.await_args.kwargs["graph_sources"] == (a, b)
