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

    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: AsyncMock())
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


def test_graph_runs_only_store_checked_questions_and_metrics(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = AsyncMock()
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: store)
    check = AsyncMock(
        return_value=Mock(allowed=True, backend_degraded=False, sanitized_text="合成")
    )
    monkeypatch.setattr(api, "check_question_text", check)
    body = {"profile_id": "p", "mode": "browse"}
    client.post("/graph/search", json=body).raise_for_status()
    store.save_run.assert_not_awaited()
    for url, payload in (
        ("/graph/search", {"profile_id": "p"}),
        ("/knowledge-bases/a/graph/search", {}),
    ):
        client.post(
            url, json={**payload, "question": "確認前", "mode": "entity"}
        ).raise_for_status()
        record = store.save_run.await_args.args[0]
        assert record["surface"] == "graph" and record["question"] == "合成"
        assert record["search_answer_profile_id"] == payload.get("profile_id")
        assert record["stages"]["conditions"]["nodes"] == (2 if payload else 1)
        assert not record["citations"] and "合成原文" not in str(record)
    assert store.save_run.await_count == 2
    check.return_value = Mock(allowed=False, backend_degraded=False)
    assert (
        client.post("/graph/search", json={"profile_id": "p", "question": "拒否"}).status_code
        == 422
    )
    assert store.save_run.await_count == 2


def test_graph_run_filter_and_aggregate_detail(monkeypatch: pytest.MonkeyPatch) -> None:
    from tests.security_support import enable_production_auth, login
    from tests.test_run_history import _capture, _row, client

    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("viewer", ["menu.history"])
    viewer = login(client, "viewer")
    row = _row("run-graph", surface="graph")
    pool = _capture(monkeypatch, [[row], [{"count_value": 1}]])
    response = client.get("/api/history/runs", params={"surface": "graph"}, headers=viewer)
    assert response.status_code == 200, response.text
    assert response.json()["data"]["items"][0]["surface"] == "graph"
    assert all(call.parameters["run_surface"] == "graph" for call in pool.connection.calls)
    metrics = {
        "mode": "question",
        "strategy": "keyword",
        "nodes": 2,
        "edges": 1,
        "evidence": 2,
        "paths": 1,
        "max_hops": 1,
        "truncated": False,
        "partial": False,
    }
    _capture(
        monkeypatch,
        [
            [
                {
                    **row,
                    "question_full": "合成の質問",
                    "error_type": None,
                    "stages_json": {"conditions": metrics},
                    "citations_json": None,
                }
            ],
            [],
        ],
    )
    detail = client.get("/api/history/runs/run-graph", headers=viewer)
    assert detail.status_code == 200, detail.text
    data = detail.json()["data"]
    assert data["graph_search"] == metrics
    assert data["wiki_search"] is None
    assert data["citations"] == []


@pytest.mark.parametrize("code", [404, 503])
def test_graph_run_failure_omits_inaccessible_profile(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, code: int
) -> None:
    from fastapi import HTTPException

    store = AsyncMock()
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: store)
    monkeypatch.setattr(api, "_read", AsyncMock(side_effect=HTTPException(code)))
    response = client.post("/graph/search", json={"profile_id": "p", "question": "合成"})
    assert response.status_code == code
    if code == 404:
        store.save_run.assert_not_awaited()
    else:
        store.save_run.assert_awaited_once()
        record = store.save_run.await_args.args[0]
        assert record["status"] == "error"
        assert record["search_answer_profile_id"] is None
