"""選択原文の明示参照は同じ KB の二段まで。回答や検索の順位は使わない。"""

from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.clients.graph_authorized import AuthorizedGraph
from app.clients.graph_query import GraphHead, GraphSource
from app.clients.oracle import OracleClient
from app.rag import graph_answer as ga
from app.rag import graph_references as ref
from app.rag.graph_search import search_graph
from app.rag.reference_graph import Walk
from app.schemas.graph_search import GraphSearchRequest
from app.schemas.search import RetrievedChunk
from app.security.permissions import MENU_GRAPH_SEARCH, ROUTE_PERMISSIONS
from tests.test_graph_http import _node
from tests.test_reference_expansion_plan import chunk, target
from tests.test_reference_graph import GraphOracle

URL = "/graph/references"


@pytest.fixture
def setup(monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, dict[str, str], Mock]:
    graph = AuthorizedGraph((_node("a"),), (), False)
    source_id = search_graph(graph, GraphSearchRequest(mode="browse")).evidence[0].id
    root = chunk("a", "第1章", [target(2)])
    root.text = "第2章を参照。"
    visible = [
        chunk("b", "第2章", [target(3)]),
        chunk("c", "第3章", [target(4)]),
        chunk("d", "第4章"),
    ]
    db = GraphOracle([root], visible)

    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    checks = Mock(
        scope=Mock(return_value={"a": "A", "b": "B"}), current=AsyncMock(return_value=True)
    )

    head, hit = GraphHead("a", "build", "G"), GraphSource("a", "v", "a", "hash")

    def current(conn: object, ids: list[str], filters: dict[str, str]) -> dict[str, RetrievedChunk]:
        assert filters == {"knowledge_base_id": "a"}
        return {"a": root}

    def located(conn: object, heads: list[GraphHead], keys: tuple[str, ...]) -> dict[str, Any]:
        assert heads == [head]
        return {source_id: (head, hit)} if source_id in keys else {}

    monkeypatch.setattr(db, "_run_transaction", transaction, raising=False)
    monkeypatch.setattr(db, "truncated", False, raising=False)
    monkeypatch.setattr(db, "graph_sources_current", checks.current)
    monkeypatch.setattr(ref, "_Reader", lambda: db)
    monkeypatch.setattr(ga, "get_profile_scope", checks.scope)
    monkeypatch.setattr(ga, "graph_head", Mock(return_value=head))
    monkeypatch.setattr(ga, "locate_sources", located)
    monkeypatch.setattr(ga, "_current", current)
    monkeypatch.setattr(ga, "readable", lambda found, _hit: found["a"])
    app = FastAPI()
    app.include_router(api.router)
    checks.db = db
    return TestClient(app), {"kb_id": "a", "profile_id": "p", "source_id": source_id}, checks


def test_only_selected_source_and_two_hops(setup: tuple[TestClient, dict[str, str], Mock]) -> None:
    client, payload, checks = setup
    assert ROUTE_PERMISSIONS["POST", URL] == {MENU_GRAPH_SEARCH}
    data = client.post(URL, json=payload).json()["data"]
    assert [s["index"] for s in data["sources"]] == [0, 1, 2]
    assert all("source_id" not in s for s in data["sources"])
    assert data["edges"] == [
        {"source": 0, "target": 1, "label": "第2章"},
        {"source": 1, "target": 2, "label": "参照"},
    ]
    assert not data["truncated"] and not data["unresolved"]
    assert checks.scope.call_count == 2
    assert all(c["filters"] == {"knowledge_base_id": "a"} for c in checks.db.reference_calls)
    assert [r.chunk_id for r in checks.current.await_args.args[1]] == ["a", "b", "c"]


@pytest.mark.parametrize("case", ["access", "text", "source", "scope"])
def test_stale_and_unknown_return_same_error(
    setup: tuple[TestClient, dict[str, str], Mock], case: str
) -> None:
    client, payload, checks = setup
    if case == "access":
        checks.scope.side_effect = [{"a": "A"}, {}]
    if case == "text":
        checks.current.return_value = False
    if case == "source":
        payload["source_id"] = "s_" + "0" * 64
    if case == "scope":
        checks.scope.return_value = {"b": "B"}
    result = client.post(URL, json=payload)
    assert result.status_code == 404 and result.json() == {"detail": "対象が見つかりません。"}


def test_empty_and_no_caller_control_of_filters(
    setup: tuple[TestClient, dict[str, str], Mock],
) -> None:
    client, payload, checks = setup
    inputs: list[dict[str, object]] = [
        {"kb_id": "a,b"},
        {"source_id": "unknown"},
        {"text": "追加"},
        {"max_hops": 3},
        {"filters": {}},
    ]
    for extra in inputs:
        assert client.post(URL, json={**payload, **extra}).status_code == 422
    checks.db.sections = []
    data = client.post(URL, json=payload).json()["data"]
    assert data["edges"] == [] and len(data["sources"]) == 1
    assert data["unresolved"] == [{"source": 0, "label": "第2章"}]


async def test_oversized_section_is_not_partially_resolved(monkeypatch: pytest.MonkeyPatch) -> None:
    rows = [chunk("b", "第2章"), chunk("c", "第2章")]
    read = AsyncMock(return_value=rows)
    monkeypatch.setattr(OracleClient, "retrieval_reference_chunks", read)
    db = ref._Reader()
    db.remaining = 1
    assert not await db.retrieval_reference_chunks(
        {}, document_id="d", section_path="第2章", limit=None
    )
    assert read.await_args is not None
    assert db.truncated and read.await_args.kwargs["limit"] == 2
    rows[0].text = "あ" * ref._MAX_TEXT
    preview = ref._preview(rows[1], Walk(rows=[rows[0]]), False)
    assert preview.truncated and not preview.edges and len(preview.sources) == 1
