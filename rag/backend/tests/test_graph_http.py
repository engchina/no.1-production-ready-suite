"""合成した二つの KB で公開先の経路と認可の境界を検証する。"""

import json
from collections.abc import Callable
from dataclasses import replace
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.clients.graph_authorized import AuthorizedGraph, AuthorizedNode, Evidence
from app.config import get_settings
from app.rag import graph_citation_plan as plan
from app.rag.graph_search import _id
from app.schemas.common import ApiResponse
from app.schemas.graph_search import DescriptionRange, GraphSearchResult
from app.security.permissions import GRAPH_ACTIONS, MENU_GRAPH_SEARCH, ROUTE_PERMISSIONS


def _node(kb: str) -> AuthorizedNode:
    node = AuthorizedNode(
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
    source = _id(node, "s", kb, "version", "chunk")
    return replace(node, description_range=DescriptionRange(source_id=source, start=0, end=4))


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    def load(conn: object, *, knowledge_base_ids: list[str]) -> AuthorizedGraph:
        return AuthorizedGraph(tuple(_node(key) for key in knowledge_base_ids), (), False)

    monkeypatch.setattr(api, "GraphJobs", Mock(return_value=Mock(active=True)))
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: AsyncMock())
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
    assert ROUTE_PERMISSIONS[
        "POST", "/knowledge-bases/{knowledge_base_id}/graph/" + operation
    ] == frozenset(GRAPH_ACTIONS)
    assert ROUTE_PERMISSIONS["GET", "/graph/profiles/{profile_id}/scope"] == {MENU_GRAPH_SEARCH}


@pytest.mark.parametrize(
    ("visible", "configured", "ready", "full", "single", "checks"),
    [
        ("ab", "ba", True, True, "", 1),
        ("ab", "b", True, False, "b", 1),
        ("a", "a", True, True, "a", 1),
        ("a", "ab", True, False, "", 0),
        ("abc", "ab", True, False, "", 0),
        ("", "a", True, False, "", 0),
        ("ab", "ab", False, False, "", 1),
        ("ab", "a", None, False, "", 1),
    ],
)
def test_citation_scope(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    visible: str,
    configured: str,
    ready: bool | None,
    full: bool,
    single: str,
    checks: int,
) -> None:
    settings = get_settings()
    policy = dict(
        enabled=True,
        profile_id="p",
        knowledge_base_ids=list(configured),
        owner="OWNER",
        graph="DEMO",
        profile="MODEL",
    )
    monkeypatch.setattr(settings, "graph_select_ai_hourly_calls", 1)
    monkeypatch.setattr(settings, "graph_citation_policy_json", json.dumps(policy))
    allowed = Mock(return_value={key: key.upper() for key in visible})
    monkeypatch.setattr(api, "get_profile_scope", allowed)
    check = Mock(return_value=ready, side_effect=RuntimeError if ready is None else None)
    monkeypatch.setattr(plan, "_ready", check)
    reserve, generate = Mock(), Mock()
    monkeypatch.setattr(plan, "reserve_plan_call", reserve)
    monkeypatch.setattr(plan, "_generate", generate)
    data = client.get("/graph/profiles/p/scope").json()["data"]
    assert data["citation_select_ai"] is full
    assert [item["id"] for item in data["knowledge_bases"] if item["citation_select_ai"]] == list(
        single
    )
    allowed.assert_called_once()
    assert check.call_count == checks
    reserve.assert_not_called()
    generate.assert_not_called()


def test_scope_and_selection(client: TestClient) -> None:
    data = client.get("/graph/profiles/p/scope").json()["data"]
    assert data["citation_select_ai"] is False
    assert data["knowledge_bases"] == [
        {"id": "a", "name": "A", "select_ai": False, "citation_select_ai": False},
        {"id": "b", "name": "B", "select_ai": False, "citation_select_ai": False},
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


def test_plan_only_on_explicit_profile_question(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    generate = AsyncMock()
    monkeypatch.setattr(api, "generate", generate)
    monkeypatch.setattr(api, "policy_for", lambda keys: None)
    payload = {"profile_id": "p", "question": "合成a"}
    for strategy in ("keyword", "select_ai"):
        data = client.post("/graph/search", json={**payload, "strategy": strategy}).json()["data"]
        assert data["strategy"] == "keyword"
        assert data["fallback_reason"] == ("disabled" if strategy == "select_ai" else None)
    assert (
        client.post(
            "/graph/search", json={**payload, "mode": "browse", "strategy": "select_ai"}
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/knowledge-bases/a/graph/search", json={"question": "合成a", "strategy": "select_ai"}
        ).status_code
        == 422
    )
    assert client.post("/graph/search", json={**payload, "strategy": "auto"}).status_code == 422
    generate.assert_not_awaited()


@pytest.mark.parametrize(
    "change", ["none", "permission", "generation", "timeout", "unavailable", "budget"]
)
def test_plan_rechecks_access(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    from app.rag.graph_search import search_graph
    from app.rag.graph_select_ai import SelectAIResult

    store = AsyncMock()
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: store)
    policy = object()
    monkeypatch.setattr(api, "policy_for", lambda keys: policy)

    async def generate(
        graph: AuthorizedGraph,
        request: Any,
        config: object,
        *,
        still_current: Callable[[Any], bool],
    ) -> SelectAIResult | None:
        assert config is policy
        assert still_current(Mock())
        if change == "permission":
            monkeypatch.setattr(api, "get_profile_scope", lambda c, p: {})
        if change == "generation":
            monkeypatch.setattr(
                api, "load_authorized_graph", lambda c, **kwargs: AuthorizedGraph((), (), False)
            )
        if change == "timeout":
            raise TimeoutError
        if change == "unavailable":
            return None
        return SelectAIResult(
            search_graph(graph, request),
            "budget" if change == "budget" else None,
            int(change != "budget"),
        )

    monkeypatch.setattr(api, "generate", generate)
    response = client.post(
        "/graph/search",
        json={"profile_id": "p", "kb_ids": ["a"], "strategy": "select_ai", "question": "合成a"},
    )
    if change == "permission":
        assert response.status_code == 404
        return
    data = response.json()["data"]
    diagnostics = store.save_run.await_args.args[0]["stages"]["conditions"]["diagnostics"]
    assert diagnostics["generation_calls"] == (
        None if change in ("timeout", "unavailable") else int(change != "budget")
    )
    assert "diagnostics" not in data
    assert data["strategy"] == ("select_ai" if change == "none" else "keyword")
    assert (
        data["fallback_reason"]
        == {
            "none": None,
            "generation": "changed",
            "timeout": "timeout",
            "unavailable": "unavailable",
            "budget": "budget",
        }[change]
    )
    assert bool(data["nodes"]) == (change != "generation")
    assert bool(data["description_ranges"]) == (change != "generation")


def test_fixed_sql_paths(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    payload = {"profile_id": "p", "question": "合成a"}
    ready = Mock(return_value=False)
    monkeypatch.setattr(api, "pgq_available", ready)
    monkeypatch.setattr(api, "generate", AsyncMock(side_effect=AssertionError))
    for method in ("sql", "pgq"):
        body = {**payload, "strategy": method}
        if method == "pgq":
            assert client.post("/graph/search", json=body).status_code == 503
            ready.return_value = True
        result = client.post("/graph/search", json=body).json()["data"]
        assert result["strategy"] == method and result["nodes"]
        assert client.post("/graph/search", json={**body, "mode": "browse"}).status_code == 422


@pytest.mark.parametrize(
    "case", ["off", "bad_model", "revoked", "error", "db", "revoked_db", "during_rank", "ok"]
)
def test_vector_request(client: TestClient, monkeypatch: pytest.MonkeyPatch, case: str) -> None:
    from app.clients import graph_vectors
    from app.config import get_settings
    from app.rag.graph_search import VectorRanking

    settings = get_settings().model_copy(update={"graph_vector_enabled": case != "off"})
    monkeypatch.setattr(api, "get_settings", lambda: settings)
    monkeypatch.setattr(
        api,
        "check_question_text",
        AsyncMock(return_value=Mock(allowed=True, sanitized_text="合成a", backend_degraded=False)),
    )

    async def embed(texts: list[str], input_type: str) -> list[list[float]]:
        assert texts == ["合成a"] and input_type == "SEARCH_QUERY"
        if case == "revoked":
            monkeypatch.setattr(api, "get_profile_scope", lambda c, p: {})
        if case == "error":
            raise TimeoutError
        return [[1.0, 0.0]]

    store = AsyncMock()
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: store)
    fake = AsyncMock(side_effect=embed)
    monkeypatch.setattr(
        api, "OciGenAiClient", lambda settings: Mock(embed=fake, embedding_requests=1)
    )
    monkeypatch.setattr(
        graph_vectors,
        "sources",
        Mock(
            return_value=()
            if case == "bad_model"
            else (graph_vectors.VectorSource("a", "build", "g"),)
        ),
    )
    rank = Mock(return_value=VectorRanking({}, {}, (1.0, 1.0), 60))
    if case in ("db", "revoked_db"):

        def fail(*args: Any, **kwargs: Any) -> None:
            if case == "revoked_db":
                monkeypatch.setattr(api, "get_profile_scope", lambda c, p: {})
            raise RuntimeError("ベクトルを読み取れません")

        rank.side_effect = fail
    if case == "during_rank":

        def revoke(*args: Any, **kwargs: Any) -> VectorRanking:
            monkeypatch.setattr(
                api, "load_authorized_graph", Mock(return_value=AuthorizedGraph((), (), False))
            )
            return VectorRanking({}, {}, (1.0, 1.0), 60)

        rank.side_effect = revoke
    monkeypatch.setattr(graph_vectors, "ranks", rank)
    result = client.post(
        "/graph/search",
        json={"profile_id": "p", "question": "送信しない値", "strategy": "hybrid", "kb_ids": ["a"]},
    )
    assert fake.await_count == int(case not in ("off", "bad_model"))
    assert rank.call_count == int(case in ("ok", "db", "revoked_db", "during_rank"))
    if case in ("revoked", "revoked_db", "during_rank"):
        assert result.status_code == 404
        return
    data = result.json()["data"]
    assert data["description_ranges"][data["nodes"][0]["id"]] == {
        "source_id": data["evidence"][0]["id"],
        "start": 0,
        "end": 4,
    }
    diagnostics = store.save_run.await_args.args[0]["stages"]["conditions"]["diagnostics"]
    assert diagnostics["embedding_calls"] == (None if case == "error" else fake.await_count)
    assert data["strategy"] == ("hybrid" if case == "ok" else "keyword")
    assert (
        data["fallback_reason"]
        == {
            "off": "disabled",
            "bad_model": "incompatible",
            "error": "embedding",
            "db": "vector_read",
            "ok": None,
        }[case]
    )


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
        assert record["stages"]["conditions"]["requested_strategy"] == "keyword"
        assert record["stages"]["conditions"]["fallback_reason"] is None
        assert not record["citations"] and "合成原文" not in str(record)
    assert store.save_run.await_count == 2
    check.return_value = Mock(allowed=False, backend_degraded=False)
    assert (
        client.post("/graph/search", json={"profile_id": "p", "question": "拒否"}).status_code
        == 422
    )
    assert store.save_run.await_count == 2


@pytest.mark.parametrize(
    ("strategy", "reason"),
    [("select_ai", "budget"), ("select_ai", "timeout"), ("vector", "embedding"), ("sql", None)],
)
def test_graph_run_records_method_only(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, strategy: str, reason: str | None
) -> None:
    store = AsyncMock()
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: store)
    executed = "keyword" if reason else "sql"
    response = ApiResponse[GraphSearchResult](
        data=GraphSearchResult.model_validate(
            {"strategy": executed, "fallback_reason": reason, "fingerprints": {"A": "非公開"}}
        )
    )
    monkeypatch.setattr(api, "_execute_search", AsyncMock(return_value=response))
    client.post(
        "/graph/search", json={"profile_id": "p", "question": "合成", "strategy": strategy}
    ).raise_for_status()
    record = store.save_run.await_args.args[0]
    metrics = record["stages"]["conditions"]
    assert metrics["requested_strategy"] == strategy and metrics["strategy"] == executed
    assert metrics["fallback_reason"] == reason
    assert "非公開" not in str(record)


@pytest.mark.parametrize("legacy", [True, False])
def test_graph_run_filter_and_aggregate_detail(
    monkeypatch: pytest.MonkeyPatch, legacy: bool
) -> None:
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
    if not legacy:
        metrics.update(requested_strategy="select_ai", fallback_reason="budget")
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
    assert data["graph_search"] == {"requested_strategy": None, "fallback_reason": None, **metrics}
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


@pytest.mark.parametrize("operation", ["search", "neighbors", "paths", "export"])
@pytest.mark.parametrize("lost", ["archive", "permission"])
def test_kb_scope_lost_before_response(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, operation: str, lost: str
) -> None:
    prefix = "/knowledge-bases/a/graph/"
    page = client.post(prefix + "search", json={"mode": "browse"}).json()["data"]
    key = page["nodes"][0]["id"]
    body = {
        "search": {"mode": "browse"},
        "neighbors": {"node_id": key},
        "paths": {"source_id": key, "target_id": key},
        "export": {"format": "json", "items": page["fingerprints"]},
    }[operation]
    revoked = Mock(active=False) if lost == "archive" else KeyError()
    access = Mock(side_effect=[Mock(active=True), revoked])
    monkeypatch.setattr(api, "GraphJobs", access)
    result = client.post(prefix + operation, json=body)
    assert result.status_code == 404 and "合成原文" not in result.text
    assert access.call_count == 2


def test_archived_kb_denied_before_loading_an_unpublished_kb_is_empty(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = "/knowledge-bases/a/graph/search"
    graph = Mock(return_value=AuthorizedGraph((), (), True))
    monkeypatch.setattr(api, "load_authorized_graph", graph)
    monkeypatch.setattr(api, "GraphJobs", Mock(return_value=Mock(active=False)))
    assert client.post(url, json={"mode": "browse"}).status_code == 404
    graph.assert_not_called()
    monkeypatch.setattr(api, "GraphJobs", Mock(return_value=Mock(active=True)))
    result = client.post(url, json={"mode": "browse"})
    assert result.status_code == 200 and result.json()["data"]["nodes"] == []


@pytest.mark.parametrize("operation", ["search", "neighbors", "paths", "export"])
@pytest.mark.parametrize("profile", [True, False])
def test_source_changed_during_read(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, operation: str, profile: bool
) -> None:
    from dataclasses import replace

    prefix = "/graph/" if profile else "/knowledge-bases/a/graph/"
    scope = {"profile_id": "p", "kb_ids": ["a"]} if profile else {}
    page = client.post(prefix + "search", json={**scope, "mode": "browse"}).json()["data"]
    key = page["nodes"][0]["id"]
    body = {
        "search": {"mode": "browse"},
        "neighbors": {"node_id": key},
        "paths": {"source_id": key, "target_id": key},
        "export": {"format": "json", "items": page["fingerprints"]},
    }[operation]
    node = _node("a")
    changed = replace(node, evidence=(replace(node.evidence[0], text="更新後"),))
    monkeypatch.setattr(
        api,
        "load_authorized_graph",
        Mock(side_effect=[AuthorizedGraph((n,), (), False) for n in (node, changed)]),
    )
    result = client.post(prefix + operation, json={**scope, **body})
    assert result.status_code == 404 and "合成原文" not in result.text


def test_history_rechecks_graph_paths_and_evidence(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from dataclasses import replace

    from app.clients.graph_authorized import AuthorizedEdge

    store = AsyncMock()
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: store)
    principal = Mock()
    grants = {"menu.history", "menu.graph_search"}
    principal.has_permission.side_effect = grants.__contains__
    monkeypatch.setattr(api, "current_principal", lambda _: principal)
    one = _node("a")
    two = replace(one, item_id=2, title="別の項目")
    edge = AuthorizedEdge("a", "a", "build", 3, None, "関係", one.evidence, 1, 2)
    graph = AuthorizedGraph((one, two), (edge,), False)
    load = Mock(return_value=graph)
    monkeypatch.setattr(api, "load_authorized_graph", load)
    monkeypatch.setattr(
        api,
        "check_question_text",
        AsyncMock(return_value=Mock(allowed=True, backend_degraded=False, sanitized_text="合成")),
    )
    result = client.post(
        "/graph/search", json={"profile_id": "p", "kb_ids": ["a"], "question": "合成"}
    ).json()["data"]
    assert result["paths"]
    record = store.save_run.await_args.args[0]
    stages = record["stages"]
    assert "別の項目" not in str(stages) and "合成原文" not in str(stages)
    row = {**record, "stages_json": stages}
    store.get_run.return_value = row
    url = "/graph/runs/r/evidence"
    for missing in list(grants):
        grants.remove(missing)
        assert client.get(url).status_code == 403
        grants.add(missing)
    store.get_run.assert_not_awaited()
    restored = client.get(url).json()["data"]
    assert restored["paths"] == result["paths"]
    assert load.call_args.kwargs["knowledge_base_ids"] == ["a"]
    assert stages["graph_proof"]["selected"] != ["a"]
    with monkeypatch.context() as patch:
        patch.setattr(api, "get_profile_scope", Mock(return_value={"b": "B"}))
        assert client.get(url).status_code == 404
    with monkeypatch.context() as patch:
        from app.rag import graph_run_proof

        patch.setattr(graph_run_proof, "select_export", Mock(side_effect=TimeoutError))
        assert client.get(url).status_code == 503
    assert restored["evidence"] == result["evidence"]
    load.return_value = replace(graph, nodes=(replace(one, color_role="group"), two))
    assert client.get(url).json()["data"]["paths"] == result["paths"]
    export = {"format": "json", "profile_id": "p", "items": result["fingerprints"]}
    assert client.post("/graph/export", json=export).status_code == 409
    assert store.save_run.await_count == 1
    for invalid in (
        None,
        {**row, "surface": "chat"},
        {**row, "status": "error"},
        {**row, "stages_json": {}},
        {**row, "stages_json": {"graph_proof": {"version": 2}}},
    ):
        store.get_run.return_value = invalid
        assert client.get(url).status_code == 404
    store.get_run.return_value = row
    updated = replace(one, evidence=(replace(one.evidence[0], text="更新した原文"),))
    for old in (replace(one, build_id="v2"), updated, replace(one, title="新名称")):
        load.return_value = replace(graph, nodes=(old, two))
        response = client.get(url)
        assert response.status_code == 404 and "原文" not in response.text
    load.side_effect = [graph, replace(graph, nodes=(), edges=())]
    assert client.get(url).status_code == 404
    load.side_effect = None
    load.return_value = graph
    monkeypatch.setattr(api, "get_profile_scope", Mock(side_effect=[{"a": "A"}, {}]))
    assert client.get(url).status_code == 404
    monkeypatch.setattr(api, "get_profile_scope", Mock(return_value={"a": "A"}))
    stages["graph_proof"]["paths"][0]["edges"] = ["missing"]
    assert client.get(url).status_code == 404


@pytest.mark.parametrize("admin", [False, True])
@pytest.mark.parametrize("reason", [None, "start", "changed", "start_invalid", "start_mismatch"])
def test_graph_details_hide_admin_metrics(
    monkeypatch: pytest.MonkeyPatch, admin: bool, reason: str | None
) -> None:
    from tests.security_support import enable_production_auth, login
    from tests.test_run_history import _capture, _row, client

    auth = enable_production_auth(monkeypatch)
    role = auth.create_role(["menu.history"])
    auth.create_user("viewer", [role], system_admin=admin)
    viewer = login(client, "viewer")
    diag = {
        "seeds": 4,
        "duplicate_refs": 2,
        "stops": ["seeds", "fanout"],
        "generation_calls": None,
        "embedding_calls": 0,
    }
    metrics = {
        "mode": "question",
        "strategy": "keyword",
        "nodes": 2,
        "edges": 1,
        "evidence": 1,
        "paths": 1,
        "max_hops": 1,
        "truncated": True,
        "partial": False,
        "diagnostics": diag,
        **({"fallback_reason": reason} if reason else {}),
    }
    row = {
        **_row("run-graph", surface="graph"),
        "question_full": "合成の質問",
        "error_type": None,
        "stages_json": {"conditions": metrics},
        "citations_json": None,
    }
    _capture(monkeypatch, [[row], []])
    detail = client.get("/api/history/runs/run-graph", headers=viewer)
    assert detail.status_code == 200, detail.text
    data = detail.json()["data"]
    assert data["graph_diagnostics"] == (diag if admin else None)
    assert data["graph_search"]["fallback_reason"] == reason
    assert "diagnostics" not in data["graph_search"]
    assert admin or "duplicate_refs" not in detail.text
