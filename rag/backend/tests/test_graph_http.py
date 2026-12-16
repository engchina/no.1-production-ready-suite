"""合成した二つの KB で公開先の経路と認可の境界を検証する。"""

from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock, Mock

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


@pytest.mark.parametrize("operation", ["search", "neighbors", "paths", "export"])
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


def test_graph_question_is_checked_before_lookup(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    check = AsyncMock(return_value=Mock(allowed=False, backend_degraded=False))
    monkeypatch.setattr(api, "check_question_text", check)
    load = Mock()
    monkeypatch.setattr(api, "get_profile_scope", load)
    response = client.post("/graph/search", json={"profile_id": "p", "question": "合成"})
    assert response.status_code == 422
    load.assert_not_called()
    check.assert_awaited_once()

    check.return_value = Mock(allowed=False, backend_degraded=True)
    assert (
        client.post("/graph/search", json={"profile_id": "p", "question": "合成"}).status_code
        == 503
    )
    load.assert_not_called()
    check.return_value = Mock(allowed=True, backend_degraded=False, sanitized_text="合成")
    load.return_value = {"a": "A"}
    result = client.post("/graph/search", json={"profile_id": "p", "question": "xxxx"})
    assert result.json()["data"]["nodes"][0]["label"] == "合成a"


def test_export_rechecks_content_and_scope(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = {"profile_id": "p", "mode": "browse"}
    data = client.post("/graph/search", json=payload).json()["data"]
    node = data["nodes"][0]
    item = {node["id"]: data["fingerprints"][node["id"]]}
    body = {"profile_id": "p", "format": "json", "items": item}
    exported = client.post("/graph/export", json=body).json()["data"]
    assert exported["nodes"] == [node]
    assert len(exported["evidence"]) == 1
    assert client.post("/graph/export", json={**body, "text": "x"}).status_code == 422
    assert client.post("/graph/export", json={**body, "kb_ids": ["b"]}).status_code == 409
    url = "/knowledge-bases/a/graph/export"
    assert client.post(url, json=body).status_code == 422
    assert client.post(url, json={"format": "png", "items": item}).status_code == 200
    monkeypatch.setattr(api, "get_profile_scope", lambda c, p: {"b": "B"})
    assert client.post("/graph/export", json=body).status_code == 409
    from dataclasses import replace

    changed = replace(_node("a"), title="変更後")
    monkeypatch.setattr(
        api, "load_authorized_graph", lambda *a, **kw: AuthorizedGraph((changed,), (), False)
    )
    assert client.post(url, json={"format": "csv", "items": item}).status_code == 409
