"""合成した二つの KB で公開先の経路と認可の境界を検証する。

決定 D-7174（rag/docs/decisions/D-7174-graph-without-review.md）と
D-7176（docs/decisions/D-7176-graph-display-counts.md）を守る。
"""

from collections.abc import Callable
from dataclasses import replace
from hashlib import sha256
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.clients import graph_credential
from app.clients.graph_authorized import (
    AuthorizedEdge,
    AuthorizedGraph,
    AuthorizedNode,
    Evidence,
)
from app.clients.graph_query import GraphHead, GraphRebuildRequired, GraphSource
from app.config import get_settings
from app.rag import graph_lookup as lookup
from app.rag.graph_lookup import Found, Named, Overview
from app.rag.graph_search import _id
from app.schemas.file_scope import FileCount
from app.schemas.graph_search import SourceLabel
from app.schemas.search import RetrievedChunk
from app.security.permissions import GRAPH_ACTIONS, MENU_GRAPH_SEARCH, ROUTE_PERMISSIONS


def _node(kb: str) -> AuthorizedNode:
    return AuthorizedNode(
        kb,
        kb,
        "build",
        1,
        None,
        None,
        (Evidence(kb, "version", "chunk" + kb, "合成原文" + kb, (), 1, 1),),
        "合成" + kb,
        "primary",
    )


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    def load(
        conn: object, *, knowledge_base_ids: list[str], only: dict[str, set[int]] | None = None
    ) -> AuthorizedGraph:
        keys = [key for key in knowledge_base_ids if only is None or key in only]
        return AuthorizedGraph(tuple(_node(key) for key in keys), (), False)

    def find(
        conn: object,
        keys: list[str],
        question: str,
        *,
        limit: int,
        filters: dict[str, str],
        entity_filters: dict[str, str],
        documents: set[str],
        classified: set[str] | None = None,
    ) -> Found:
        # 件数で切る前に、原文を読み直すときと同じ範囲で除く（#7221）。
        assert not entity_filters
        assert set(keys) <= set(filters["knowledge_base_id"].split(","))
        return Found(
            sources={
                GraphSource(
                    key, "version", "chunk" + key, sha256(("合成原文" + key).encode()).hexdigest()
                ): GraphHead(key, "build", "G")
                for key in keys
            },
            candidates={key: [(_id(_node(key), "n", 1), None)] for key in keys},
            only={key: {1} for key in keys},
            calls=len(keys),
        )

    def located(conn: object, keys: list[str], items: Any, **kw: Any) -> dict[str, set[int]]:
        return {key: {1} for key in keys if _id(_node(key), "n", 1) in items}

    def current(conn: object, ids: list[str], filters: dict[str, str]) -> dict[str, RetrievedChunk]:
        return {
            "chunk" + key: RetrievedChunk(
                document_id=key,
                chunk_id="chunk" + key,
                text="合成原文" + key,
                score=0,
                metadata={"chunk_set_id": "version", "chunk_index": 0},
            )
            for key in filters["knowledge_base_id"].split(",")
        }

    def overview(
        conn: object,
        keys: list[str],
        limit: int,
        documents: set[str],
        classified: set[str] | None = None,
    ) -> Overview:
        order = [_id(_node(key), "n", 1) for key in keys]
        return Overview({key: {1} for key in keys}, order, 0, [])

    monkeypatch.setattr(lookup, "graph_head", lambda _c, kb: GraphHead(kb, "build", "G"))
    monkeypatch.setattr(api, "find", find)
    monkeypatch.setattr(api, "overview", overview)
    monkeypatch.setattr(api, "reach", lambda *a, **kw: (located(*a, **kw), False))
    monkeypatch.setattr(api, "selected", located)
    monkeypatch.setattr(api, "_current", current)

    monkeypatch.setattr(api, "GraphJobs", Mock(return_value=Mock(active=True)))
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: AsyncMock())
    app = FastAPI()
    app.include_router(api.router)
    app.include_router(api.kb_router)
    monkeypatch.setattr(api, "OracleClient", lambda: Mock(_run_transaction=transaction))
    monkeypatch.setattr(api, "get_profile_scope", lambda c, p: {"a": "A", "b": "B"})
    monkeypatch.setattr(api, "load_authorized_graph", load)
    return TestClient(app)


def test_every_original_has_its_file_name_when_a_knowledge_base_is_unreadable(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """読めない KB があって一部だけの結果でも、原文の見出しを欠かさない（#7171）。

    integration: component
    """
    monkeypatch.setattr(
        api,
        "load_authorized_graph",
        lambda c, *, knowledge_base_ids, only=None: AuthorizedGraph((_node("a"),), (), True),
    )
    data = client.post("/graph/search", json={"profile_id": "p", "question": "質問"}).json()["data"]
    assert data["partial"] and len(data["sources"]) == 2
    assert set(data["source_labels"]) == set(data["sources"])


@pytest.mark.parametrize("mode", ["question", "browse"])
def test_unbuilt_knowledge_base_is_told_apart_from_a_failure(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    """未構築の KB が混ざっても失敗にせず、構築済みの KB の出典の名前を残す（#7672）。

    integration: component
    """
    source = _node("a").evidence[0]
    label = SourceLabel(file_name="合成.md", chunk_index=0)
    graph = AuthorizedGraph(
        (_node("a"),),
        (),
        False,
        unbuilt=("b",),
        labels={("a", "build", source.document_id, source.chunk_set_id, source.chunk_id): label},
    )
    monkeypatch.setattr(api, "load_authorized_graph", lambda *_args, **_kwargs: graph)
    store = AsyncMock()
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: store)
    body = {"profile_id": "p", "mode": mode, "question": "質問" if mode == "question" else ""}
    data = client.post("/graph/search", json=body).json()["data"]
    assert not data["partial"] and data["unbuilt_kb_ids"] == ["b"]
    [evidence] = data["nodes"][0]["evidence_ids"]
    assert data["source_labels"][evidence]["file_name"] == "合成.md"
    if mode == "question":
        conditions = store.save_run.await_args.args[0]["stages"]["conditions"]
        assert conditions["unbuilt"] and not conditions["partial"]


def test_unread_routes_are_reported(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """読み切れなかった経路を「無い」と見せない（#7171）。

    integration: component
    """
    monkeypatch.setattr(api, "reach", lambda *a, **kw: ({"a": {1}}, True))
    body = {"profile_id": "p", "source_id": "x", "target_id": "y"}
    data = client.post("/graph/paths", json=body).json()["data"]
    assert data["paths"] == [] and data["truncated"]


@pytest.mark.parametrize("operation", ["search", "neighbors", "paths"])
def test_routes_have_separate_permissions(operation: str) -> None:
    assert ROUTE_PERMISSIONS["POST", "/graph/" + operation] == {MENU_GRAPH_SEARCH}
    assert ROUTE_PERMISSIONS[
        "POST", "/knowledge-bases/{knowledge_base_id}/graph/" + operation
    ] == frozenset(GRAPH_ACTIONS)
    assert ROUTE_PERMISSIONS["GET", "/graph/profiles/{profile_id}/scope"] == {MENU_GRAPH_SEARCH}


def test_scope_and_selection(client: TestClient) -> None:
    data = client.get("/graph/profiles/p/scope").json()["data"]
    assert data == {
        "knowledge_bases": [{"id": "a", "name": "A"}, {"id": "b", "name": "B"}],
        "file_limit": 50,
    }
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


def test_files_narrow_the_search_and_are_limited(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """選んだファイルを検索に渡し、当たった全部のファイルを候補に返す（D-7187）。"""
    asked: list[Any] = []
    near = ""

    def overview(
        conn: object,
        keys: list[str],
        limit: int,
        documents: set[str],
        classified: set[str] | None = None,
    ) -> Overview:
        asked.append(documents)
        return Overview({}, [], 0, [FileCount(id="x", name="合成.txt", count=3)])

    find: Any = api.__dict__["find"]

    def found(*args: Any, documents: set[str], **kwargs: Any) -> Found:
        asked.append(documents)
        result: Found = find(*args, documents=documents, **kwargs)
        # 絞ると a の原文だけが残る。
        result.everywhere = list(result.sources)
        result.sources = {k: v for k, v in result.sources.items() if k.document_id in documents}
        if near:
            result.everywhere = [hit for hit in result.everywhere if hit.document_id == near]
        # 絞ると、選ぶ前の当たりに無かった a の原文も見つかる。
        text = sha256("合成原文a2".encode()).hexdigest()
        result.sources[GraphSource("a", "version", "chunka2", text)] = GraphHead("a", "build", "G")
        return result

    read: Any = api.__dict__["_current"]

    def current(*args: Any) -> dict[str, RetrievedChunk]:
        chunks: dict[str, RetrievedChunk] = read(*args)
        more = chunks["chunka"].model_copy(update={"chunk_id": "chunka2", "text": "合成原文a2"})
        return {**chunks, "chunka2": more}

    monkeypatch.setattr(api, "overview", overview)
    monkeypatch.setattr(api, "find", found)
    monkeypatch.setattr(api, "_current", current)
    base = {"profile_id": "p", "document_ids": ["a"]}
    data = client.post("/graph/search", json={**base, "mode": "browse"}).json()["data"]
    assert data["files"] == [{"id": "x", "name": "合成.txt", "count": 3}]
    data = client.post("/graph/search", json={**base, "question": "合成"}).json()["data"]
    assert len(data["sources"]) == 2
    # 件数は、絞った後の 2 件ではなく、選ぶ前の 1 件のまま。
    assert {(f["id"], f["count"]) for f in data["files"]} == {("a", 1), ("b", 1)}
    assert asked == [{"a"}, {"a"}]
    # 選ぶ前の当たりに無いファイルを選んだときだけ、絞った結果の件数を足す。
    near = "b"
    data = client.post("/graph/search", json={**base, "question": "合成"}).json()["data"]
    assert {(f["id"], f["count"]) for f in data["files"]} == {("a", 2), ("b", 1)}
    # 同じファイルの重複は 1 件に数える。
    twice = {**base, "mode": "browse", "document_ids": ["a"] * 51}
    assert client.post("/graph/search", json=twice).status_code == 200
    assert asked[2:] == [{"a"}, {"a"}]
    many = {"profile_id": "p", "mode": "browse", "document_ids": [str(i) for i in range(51)]}
    assert client.post("/graph/search", json=many).status_code == 422
    assert client.post("/graph/neighbors", json={**base, "node_id": "n"}).status_code == 422
    assert len(asked) == 4


def test_scope_change_disappears(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(api, "get_profile_scope", Mock(side_effect=[{"a": "A"}, {}]))
    response = client.post("/graph/search", json={"profile_id": "p", "mode": "browse"})
    assert response.status_code == 404
    assert "合成原文" not in response.text


def test_kb_cannot_switch_to_profile(client: TestClient) -> None:
    url = "/knowledge-bases/a/graph/search"
    payload = {"mode": "browse"}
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


def test_question_returns_originals_in_rank_order_without_an_answer(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """質問は公式の関数の順で原文と関係を返す。回答文は作らない（D-7164）。

    integration: component
    """
    data = client.post("/graph/search", json={"profile_id": "p", "question": "合成"}).json()["data"]
    assert data["strategy"] == "graph" and {n["ranks"]["graph"] for n in data["nodes"]} == {1, 2}
    texts = {ref["id"]: ref["text"] for ref in data["evidence"]}
    assert [texts[key] for key in data["sources"]] == ["合成原文a", "合成原文b"]
    # 今は読めない原文は、Graph に残っていても出さない（D-6494）。
    monkeypatch.setattr(api, "_current", Mock(return_value={}))
    data = client.post("/graph/search", json={"profile_id": "p", "question": "合成"}).json()["data"]
    assert data["sources"] == []


@pytest.mark.parametrize("found_any", [True, False])
def test_one_failed_graph_keeps_the_others(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, found_any: bool
) -> None:
    """integration: component"""
    original: Any = api.__dict__["find"]

    def find(conn: Any, keys: list[str], question: str, **kw: Any) -> Found:
        found: Found = original(conn, keys[:1] if found_any else [], question, **kw)
        found.error = RuntimeError("合成の失敗")
        return found

    monkeypatch.setattr(api, "find", find)
    response = client.post("/graph/search", json={"profile_id": "p", "question": "合成"})
    if found_any:
        data = response.json()["data"]
        assert data["partial"] and len(data["sources"]) == 1
    else:
        assert response.status_code >= 500


@pytest.mark.parametrize(
    ("codes", "registered", "expected"),
    [
        ("ORA-20003 ORA-20002 ORA-20401", 1, True),
        ("ORA-20003 ORA-20002 ORA-20001", 0, True),
        # 認証情報があるのに出た `ORA-20001` と、モデルが無い失敗は、認証情報のせいと書かない。
        ("ORA-20003 ORA-20002 ORA-20001", 1, False),
        ("ORA-20003 ORA-20002 ORA-20404", 0, False),
        ("ORA-20401", 0, False),
    ],
)
def test_credential_failure_is_named_only_when_certain(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    codes: str,
    registered: int,
    expected: bool,
) -> None:
    """認証情報が原因と確かめられたときだけ、そう書く（D-7199）。

    integration: component
    """
    error = RuntimeError(codes + " https://example.invalid/secret")
    monkeypatch.setattr(api, "find", lambda *_a, **_k: Found(error=error))
    monkeypatch.setattr(graph_credential, "_fetch_one", lambda _c, _s, binds: {"found": registered})
    response = client.post("/graph/search", json={"profile_id": "p", "question": "合成"})
    assert response.status_code >= 500
    assert ("Graph の認証情報" in response.text) is expected
    assert "ORA-" not in response.text and "example.invalid" not in response.text


@pytest.mark.parametrize("operation", ["neighbors", "paths"])
def test_old_graph_asks_for_a_rebuild(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, operation: str
) -> None:
    """プロパティ・グラフの無い公開版は、展開と経路だけ再構築を案内する（D-7164）。

    integration: component
    """
    monkeypatch.setattr(api, "reach", Mock(side_effect=GraphRebuildRequired))
    key = "n_" + "0" * 64
    body = {"profile_id": "p", "node_id": key, "source_id": key, "target_id": key}
    response = client.post("/graph/" + operation, json=body)
    assert response.status_code == 409 and "再構築" in response.text


@pytest.mark.parametrize(
    "removed",
    [
        {"strategy": "graph"},
        {"mode": "entity"},
        {"alias_document_id": "d"},
        {"select_ai_start_id": "n_" + "0" * 64},
        {"cursor": "g1.x.y"},
        {"prefer_new_evidence": True},
    ],
)
def test_removed_methods_are_rejected(client: TestClient, removed: dict[str, str]) -> None:
    """やめた検索方法・訂正・ページ送り・出力は受け付けない（#7171・#7174・D-7176）。

    integration: component
    """
    body = {"profile_id": "p", "question": "合成", **removed}
    assert client.post("/graph/search", json=body).status_code == 422
    prefix = "/knowledge-bases/{knowledge_base_id}/graph/"
    for path in ("/graph/answer", "/graph/citations", "/graph/references", "/graph/export"):
        assert ("POST", path) not in ROUTE_PERMISSIONS
    assert not any(
        path.startswith(prefix) and path.endswith(("/publish", "/inspection", "/export"))
        for _, path in ROUTE_PERMISSIONS
    )
    assert not any("/graph/governance" in path for _, path in ROUTE_PERMISSIONS)


def _ring(size: int) -> AuthorizedGraph:
    """番号 1 とほかの全部をつないだ合成の Graph。"""
    ref = _node("a").evidence
    nodes = tuple(replace(_node("a"), item_id=i, title=f"合成{i}") for i in range(1, size + 1))
    edges = tuple(
        AuthorizedEdge("a", "a", "build", i, None, "関係", ref, 1, i) for i in range(2, size + 1)
    )
    return AuthorizedGraph(nodes, edges, False)


@pytest.fixture
def many(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """エンティティ 9 件。最初 3・続き 2・図の上限 8。"""
    for name, value in (("initial", 3), ("expand", 2), ("max", 8)):
        monkeypatch.setattr(get_settings(), f"graph_display_{name}_nodes", value)
    whole = _ring(9)

    def load(
        conn: object, *, knowledge_base_ids: list[str], only: dict[str, set[int]]
    ) -> AuthorizedGraph:
        kept = only.get("a", set())
        return AuthorizedGraph(
            tuple(n for n in whole.nodes if n.item_id in kept),
            tuple(e for e in whole.edges if {e.source_id, e.target_id} <= kept),
            False,
        )

    def overview(
        conn: object,
        keys: list[str],
        limit: int,
        documents: set[str],
        classified: set[str] | None = None,
    ) -> Overview:
        chosen = list(range(1, 10))[:limit]
        order = [_id(whole.nodes[i - 1], "n", i) for i in chosen]
        return Overview({"a": set(chosen)}, order, 9 - limit, [])

    monkeypatch.setattr(api, "load_authorized_graph", load)
    monkeypatch.setattr(api, "overview", overview)
    monkeypatch.setattr(api, "reach", lambda *a, **kw: ({"a": set(range(1, 10))}, False))
    return client


def test_browse_grows_to_the_display_limit_without_a_warning(many: TestClient) -> None:
    """最初の数から続きを足し、前に出したものは残る。件数だけでは警告しない（D-7176）。

    integration: component
    """
    url = "/knowledge-bases/a/graph/search"
    body: dict[str, Any] = {"mode": "browse"}
    shown: list[list[str]] = []
    while True:
        data = many.post(url, json=body).json()["data"]
        ids = [node["id"] for node in data["nodes"]]
        assert not shown or ids[: len(shown[-1])] == shown[-1]
        shown.append(ids)
        # 関係は件数で切らない。端点が両方あるものだけを出す。
        assert len(data["edges"]) == len(ids) - 1
        assert data["total"] == 9 and data["max_nodes"] == 8 and not data["truncated"]
        if data["next_limit"] is None:
            break
        body["limit"] = data["next_limit"]
    assert [len(ids) for ids in shown] == [3, 5, 7, 8]
    # 上限より大きい件数を求めても、設定の上限までしか読まない。
    assert len(many.post(url, json={**body, "limit": 5000}).json()["data"]["nodes"]) == 8


def test_neighbors_and_paths_continue_from_the_same_request(many: TestClient) -> None:
    """integration: component"""
    prefix = "/knowledge-bases/a/graph/"
    start = _id(_ring(1).nodes[0], "n", 1)
    body: dict[str, Any] = {"node_id": start, "max_hops": 1}
    sizes = []
    while True:
        data = many.post(prefix + "neighbors", json=body).json()["data"]
        sizes.append(len(data["nodes"]) - 1)
        assert data["total"] == 8 and not data["truncated"]
        if data["next_limit"] is None:
            break
        body["limit"] = data["next_limit"]
    assert sizes == [2, 4, 6, 8]
    end = _id(replace(_node("a"), item_id=2), "n", 2)
    data = many.post(prefix + "paths", json={"source_id": start, "target_id": end}).json()["data"]
    assert len(data["paths"]) == 1 and data["total"] is None and not data["truncated"]


def test_names_are_found_beyond_the_displayed_nodes(
    many: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """図に出ていないエンティティも名前で見つけ、当たりの総数を伝える（D-7176）。

    integration: component
    """
    url = "/knowledge-bases/a/graph/find"
    nodes = _ring(9).nodes
    keys = [_id(nodes[i - 1], "n", i) for i in range(1, 10)]
    calls: list[tuple[str, int]] = []

    def named(conn: object, kb: str, name: str, limit: int, most: int) -> Named:
        assert most == 8
        calls.append((name, limit))
        # 9 と 8 が当たり、1 は直接つながるだけ。
        shown = [9, 8][:limit]
        order = [keys[i - 1] for i in (*shown, 1)]
        return Named({"a": {*shown, 1}}, order, set(order[:-1]), 2 - len(shown))

    monkeypatch.setattr(api, "named", named)
    data = many.post(url, json={"name": " 合成 ", "limit": 1}).json()["data"]
    assert data["hits"] == [keys[8]] and data["total"] == 2 and data["next_limit"] == 3
    assert {(e["source"], e["target"]) for e in data["edges"]} == {(keys[0], keys[8])}
    data = many.post(url, json={"name": "合成"}).json()["data"]
    assert data["hits"] == [keys[8], keys[7]] and data["next_limit"] is None
    assert calls == [("合成", 1), ("合成", 2)] and not data["truncated"]
    for bad in ({"name": " "}, {"name": "x", "question": "y"}, {}):
        assert many.post(url, json=bad).status_code == 422
    monkeypatch.setattr(api, "GraphJobs", Mock(return_value=Mock(active=False)))
    assert many.post(url, json={"name": "合成"}).status_code == 404


def test_only_unread_results_are_reported_as_incomplete(
    many: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """件数ではなく、読み切れなかったときだけ知らせる（D-7176）。

    integration: component
    """
    monkeypatch.setattr(api, "_DISPLAY_LIMITS", replace(api._DISPLAY_LIMITS, evidence=0))
    data = many.post("/knowledge-bases/a/graph/search", json={"mode": "browse"}).json()["data"]
    assert data["truncated"]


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
    # ナレッジベースの画面では質問の検索を受け付けず、確認も記録もしない（D-7176）。
    for body in ({"question": "確認前"}, {"mode": "question", "question": "確認前"}):
        assert client.post("/knowledge-bases/a/graph/search", json=body).status_code == 422
    check.assert_not_awaited()
    client.post("/graph/search", json={"profile_id": "p", "question": "確認前"}).raise_for_status()
    record = store.save_run.await_args.args[0]
    assert record["surface"] == "graph" and record["question"] == "合成"
    assert record["search_answer_profile_id"] == "p"
    assert record["stages"]["conditions"]["nodes"] == 2
    assert record["stages"]["conditions"]["strategy"] == "graph"
    assert not record["citations"] and "合成原文" not in str(record)
    assert store.save_run.await_count == 1
    check.return_value = Mock(allowed=False, backend_degraded=False)
    assert (
        client.post("/graph/search", json={"profile_id": "p", "question": "拒否"}).status_code
        == 422
    )
    assert store.save_run.await_count == 1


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
    if legacy:
        # やめた検索方法の記録も読める（#7171）。
        metrics.update(strategy="hybrid", mode="entity")
    else:
        metrics.update(files=3, requested_strategy="select_ai", fallback_reason="budget")
    _capture(
        monkeypatch,
        [
            [
                {
                    **row,
                    "question": "合成の質問",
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
    # 絞ったファイルの数を残す前の記録は 0 として読む（#7187）。
    assert data["graph_search"] == {
        "requested_strategy": None,
        "fallback_reason": None,
        "unbuilt": False,
        "files": 0,
        "filters": {},
        **metrics,
    }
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


@pytest.mark.parametrize("operation", ["search", "neighbors", "paths"])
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


@pytest.mark.parametrize("operation", ["search", "neighbors", "paths"])
@pytest.mark.parametrize("profile", [True, False])
def test_source_changed_during_read(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, operation: str, profile: bool
) -> None:
    prefix = "/graph/" if profile else "/knowledge-bases/a/graph/"
    scope = {"profile_id": "p", "kb_ids": ["a"]} if profile else {}
    page = client.post(prefix + "search", json={**scope, "mode": "browse"}).json()["data"]
    key = page["nodes"][0]["id"]
    body = {
        "search": {"mode": "browse"},
        "neighbors": {"node_id": key},
        "paths": {"source_id": key, "target_id": key},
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
    ids = [_id(node, "n", node.item_id) for node in (one, two)]
    monkeypatch.setattr(
        api,
        "find",
        Mock(
            return_value=Found(candidates={"a": [(key, None) for key in ids]}, only={"a": {1, 2}})
        ),
    )
    monkeypatch.setattr(
        api,
        "check_question_text",
        AsyncMock(return_value=Mock(allowed=True, backend_degraded=False, sanitized_text="合成")),
    )
    result = client.post(
        "/graph/search", json={"profile_id": "p", "kb_ids": ["a"], "question": "合成"}
    ).json()["data"]
    # 質問の結果は経路を持たない。経路を保存した以前の記録も復元できる。
    assert result["edges"] and not result["paths"]
    record = store.save_run.await_args.args[0]
    stages = record["stages"]
    assert "別の項目" not in str(stages) and "合成原文" not in str(stages)
    [link] = result["edges"]
    path = {"nodes": [link["source"], link["target"]], "edges": [link["id"]]}
    stages["graph_proof"]["paths"] = [path]
    row = {**record, "stages_json": stages}
    store.get_run.return_value = row
    url = "/graph/runs/r/evidence"
    for missing in list(grants):
        grants.remove(missing)
        assert client.get(url).status_code == 403
        grants.add(missing)
    store.get_run.assert_not_awaited()
    restored = client.get(url).json()["data"]
    assert restored["paths"] == [path]
    assert load.call_args.kwargs["knowledge_base_ids"] == ["a"]
    assert stages["graph_proof"]["selected"] != ["a"]
    with monkeypatch.context() as patch:
        patch.setattr(api, "get_profile_scope", Mock(return_value={"b": "B"}))
        assert client.get(url).status_code == 404
    with monkeypatch.context() as patch:
        from app.rag import graph_run_proof

        patch.setattr(graph_run_proof, "_select", Mock(side_effect=TimeoutError))
        assert client.get(url).status_code == 503
    assert {ref["chunk_id"] for ref in restored["evidence"]} == {"chunka"}
    load.return_value = replace(graph, nodes=(replace(one, color_role="group"), two))
    assert client.get(url).json()["data"]["paths"] == [path]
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
        "question": "合成の質問",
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
