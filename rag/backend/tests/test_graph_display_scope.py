"""図に出す範囲と件数を、行の読み取りだけを差し替えて経路の応答で確かめる。

決定 D-7176（docs/decisions/D-7176-graph-display-counts.md）を守る。読めない関係は、内容だけで
なく、あること・数も応答から分からないようにする。
"""

import json
from collections.abc import Callable
from hashlib import sha256
from typing import Any
from unittest.mock import AsyncMock, MagicMock, Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import graph_search as api
from app.clients import graph_authorized as auth
from app.clients import graph_query as query
from app.clients.graph_query import GraphHead, GraphSource
from app.config import get_settings
from app.mcp import graph_tools as tools
from app.rag import graph_answer as answer
from app.rag import graph_lookup as lookup
from app.rag.graph_build_config import GraphBuildConfig, GraphDisplayConfig
from app.rag.graph_search import item_key
from app.schemas.graph_config import GraphConfigData
from app.schemas.search import RetrievedChunk, SearchRequest


class Store:
    """1 つの KB の合成の Graph。`hidden` の関係は、根拠の原文を読めない。"""

    def __init__(self) -> None:
        self.build = "b1"
        self.normalize = True
        # 番号 → (名前, 原文の ID)
        self.nodes: dict[int, tuple[str, str]] = {}
        # 番号 → (起点, 終点)
        self.edges: dict[int, tuple[int, int]] = {}
        self.hidden: set[int] = set()
        # 中身を読む直前と、質問で見つけた直後。
        self.on_load: Callable[[], None] = lambda: None
        self.on_found: Callable[[], None] = lambda: None

    def key(self, number: int) -> str:
        return item_key("a", self.build, "n", number)

    def head(self, _conn: object, kb: str) -> dict[str, object]:
        config = GraphConfigData(
            config=GraphBuildConfig(
                schema_version=1, mode="automatic", normalize_entities=self.normalize
            ),
            display=GraphDisplayConfig(),
            revision=1,
            display_revision=1,
        )
        return {
            "name": "合成 KB",
            "build_id": self.build,
            "generation": 1,
            "revision": 1,
            "latest_revision": 1,
            "config_json": config.model_dump_json(),
            "config_digest": config.config.digest,
        }

    def rows(
        self,
        _conn: object,
        _kb: str,
        build: str,
        _filters: object,
        *,
        edge: bool,
        remaining: int,
        node_ids: tuple[int, ...] = (),
        only_ids: set[int] | None = None,
        after: object = None,
        ids: bool = False,
    ) -> list[dict[str, object]]:
        if not edge and not ids:
            self.on_load()
        if build != self.build or after:
            return []
        found = []
        for number, value in sorted((self.edges if edge else self.nodes).items()):
            if only_ids is not None and number not in only_ids:
                continue
            extra: dict[str, object] = {}
            if edge:
                source, target = self.edges[number]
                if number in self.hidden or not {source, target} <= set(node_ids):
                    continue
                extra = {"source_id": source, "target_id": target}
                title = chunk = "関係"
            else:
                title, chunk = str(value[0]), str(value[1])
            text = f"原文 {title}。"
            found.append(
                {
                    "item_id": number,
                    "seq": 1,
                    "ref_count": 1,
                    "type_id": None,
                    "type_name": "合成型",
                    "title": title,
                    "document_id": "d",
                    "chunk_set_id": "v",
                    "chunk_id": chunk,
                    "chunk_text": text,
                    "chunk_index": 0,
                    "document_name": f"{chunk}.txt",
                    "direct_member": 1,
                    "element_ids": "[]",
                    "metadata_json": {},
                    "row_id": 1,
                    "chunk_pk": 1,
                    "text_sha256": sha256(text.encode()).hexdigest(),
                    **extra,
                }
            )
        return found if ids else found[:remaining]


@pytest.fixture
def store(monkeypatch: pytest.MonkeyPatch) -> Store:
    store = Store()

    def head(_conn: object, kb: str) -> GraphHead:
        return GraphHead(kb, store.build, "RAG_G_" + "A" * 20)

    def same(_conn: object, _head: object, numbers: set[int]) -> set[int]:
        store.on_found()
        titles = {store.nodes[n][0] for n in numbers if n in store.nodes}
        return {n for n, (title, _) in store.nodes.items() if title in titles}

    monkeypatch.setattr(auth, "_head", store.head)
    monkeypatch.setattr(auth, "_rows", store.rows)
    monkeypatch.setattr(lookup, "graph_head", head)
    monkeypatch.setattr(lookup, "with_same_names", same)
    monkeypatch.setattr(lookup, "has_undirected", lambda *_: False)
    monkeypatch.setattr(lookup, "locate", lambda *_: {"a": {1}})
    monkeypatch.setattr(lookup, "walk", lambda *_a, **_kw: (set(store.nodes), False))
    return store


@pytest.fixture
def post(store: Store, monkeypatch: pytest.MonkeyPatch) -> Callable[..., Any]:
    """図の件数は、最初 3・続き 2・上限 8。"""

    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    for name, value in (("initial", 3), ("expand", 2), ("max", 8)):
        monkeypatch.setattr(get_settings(), f"graph_display_{name}_nodes", value)
    monkeypatch.setattr(api, "GraphJobs", Mock(return_value=Mock(active=True)))
    monkeypatch.setattr(api, "OracleClient", lambda: Mock(_run_transaction=transaction))
    app = FastAPI()
    app.include_router(api.kb_router)
    client = TestClient(app)

    def call(path: str, *, status: int = 200, **body: Any) -> Any:
        if path == "search":
            body = {"mode": "browse", **body}
        response = client.post(f"/knowledge-bases/a/graph/{path}", json=body)
        assert response.status_code == status, response.text
        return response.json().get("data")

    return call


@pytest.mark.parametrize(
    ("normalize", "chunks", "expected"),
    [
        # 名前が同じでも、別の原文に出た別のエンティティ。
        (True, ("c1", "c2", "c3"), 7),
        # 同じ箇所の重複だが、「同じエンティティをまとめる」がオフ。
        (False, ("c1", "c1", "c1"), 7),
        # 同じ箇所の重複は、代表の 1 つにまとまる。
        (True, ("c1", "c1", "c1"), 5),
    ],
)
def test_every_item_is_reached_with_a_stable_total(
    store: Store,
    post: Callable[..., Any],
    normalize: bool,
    chunks: tuple[str, str, str],
    expected: int,
) -> None:
    """同じ名前のエンティティも最後まで出し、総数は続きの途中で変わらない。

    integration: component
    """
    store.normalize = normalize
    store.nodes = {n: (f"名前{n}", f"n{n}") for n in range(2, 6)}
    store.nodes |= {n: ("同名", chunk) for n, chunk in zip((1, 6, 7), chunks, strict=True)}
    store.edges = {1: (1, 2), 2: (1, 3), 3: (4, 5)}
    for path, args in (("search", {}), ("find", {"name": "名"})):
        shown: list[str] = []
        limit = None
        while True:
            data = post(path, **args, **({"limit": limit} if limit else {}))
            page = data["hits"] if path == "find" else [node["id"] for node in data["nodes"]]
            assert page[: len(shown)] == shown and data["total"] == expected
            shown, limit = page, data["next_limit"]
            if limit is None:
                break
        assert len(set(shown)) == expected


def test_unreadable_relations_do_not_change_the_order_or_the_first_page(
    store: Store, post: Callable[..., Any]
) -> None:
    """integration: component"""
    store.nodes = {n: (f"名前{n}", f"n{n}") for n in range(1, 7)}
    store.edges = {1: (1, 2), 2: (1, 3), **{n: (6, n - 9) for n in range(10, 15)}}
    store.hidden = set(range(10, 15))
    with_hidden = post("search"), post("find", name="名前", limit=2)
    store.edges = {1: (1, 2), 2: (1, 3)}
    assert with_hidden == (post("search"), post("find", name="名前", limit=2))
    assert [node["label"] for node in with_hidden[0]["nodes"]] == ["名前1", "名前2", "名前3"]


def test_an_unreadable_relation_does_not_reveal_its_other_end(
    store: Store, post: Callable[..., Any]
) -> None:
    """両端は読めるが関係は読めないとき、相手を出さない。

    integration: component
    """
    store.nodes = {1: ("中心", "n1"), 2: ("読める相手", "n2"), 3: ("隠れた相手", "n3")}
    store.edges = {1: (1, 2), 2: (1, 3)}
    store.hidden = {2}
    for path, args in (
        ("find", {"name": "中心"}),
        ("neighbors", {"node_id": store.key(1), "max_hops": 1}),
    ):
        data = post(path, **args)
        assert {node["label"] for node in data["nodes"]} == {"中心", "読める相手"}
        assert "隠れた相手" not in str(data) and "n3" not in str(data)
        assert len(data["evidence"]) == len(data["source_labels"]) == 3
    data = post("paths", source_id=store.key(1), target_id=store.key(3))
    assert not data["paths"] and not data["nodes"] and not data["evidence"]


def test_names_read_a_bounded_number_of_related_items(
    store: Store, post: Callable[..., Any]
) -> None:
    """integration: component"""
    store.nodes = {1: ("中心", "n1")} | {n: (f"相手{n}", f"n{n}") for n in range(2, 60)}
    store.edges = {n: (1, n) for n in range(2, 60)}
    data = post("find", name="中心")
    assert data["hits"] == [store.key(1)] and data["total"] == 1
    assert len(data["nodes"]) == 8 and not data["truncated"]


@pytest.mark.parametrize("path", ["search", "find"])
@pytest.mark.parametrize("rebuilds", [1, 2])
def test_a_rebuild_between_the_reads_is_read_again_once(
    store: Store, post: Callable[..., Any], path: str, rebuilds: int
) -> None:
    """選んだ後に版が替わったら 1 回だけ読み直す。古い番号の空の図を返さない。

    integration: component
    """
    store.normalize = False
    store.nodes = {n: (f"名前{n}", f"n{n}") for n in range(1, 6)}
    store.edges = {1: (1, 2)}
    left = rebuilds

    def rebuild() -> None:
        nonlocal left
        if left:
            left -= 1
            store.build += "+"

    store.on_load = rebuild
    args = {"find": {"name": "名前"}}.get(path, {})
    if rebuilds == 2:
        post(path, status=404, **args)
        return
    data = post(path, **args)
    assert data["nodes"] and {node["build_id"] for node in data["nodes"]} == {"b1+"}


def test_the_evidence_limit_is_reported_as_truncated_not_as_a_failed_scope(
    store: Store, post: Callable[..., Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """根拠の行の上限は、ナレッジベースを読めなかったこととは別に知らせる。

    integration: component
    """
    store.nodes = {n: (f"名前{n}", f"n{n}") for n in range(1, 4)}
    original = auth.load_authorized_graph
    monkeypatch.setattr(
        api,
        "load_authorized_graph",
        lambda *args, **kwargs: original(*args, max_evidence_rows=2, **kwargs),
    )
    for path, args in (("search", {}), ("find", {"name": "名前"})):
        data = post(path, **args)
        assert data["truncated"] and not data["partial"] and len(data["nodes"]) == 2
        assert len(data["source_labels"]) == 2


@pytest.fixture
def ask(store: Store, monkeypatch: pytest.MonkeyPatch) -> Callable[..., Any]:
    """質問の検索を、画面・MCP・チャットの経路で呼ぶ。公式の関数の戻り値だけを固定する。"""
    original = "合成の原文"
    source = GraphSource("d", "v", "c", sha256(original.encode()).hexdigest())
    chunk = RetrievedChunk(
        document_id="d", chunk_id="c", text=original, score=0, metadata={"chunk_set_id": "v"}
    )
    # 関係の根拠。チャットは、根拠を今も読める関係だけを渡す。
    proof = chunk.model_copy(update={"chunk_id": "関係", "text": "原文 関係。"})
    monkeypatch.setattr(query, "_sources", lambda *_: {1: source})
    for module in (api, tools, answer):
        monkeypatch.setattr(module, "get_profile_scope", lambda *_a, **_kw: {"a": "合成 KB"})
        monkeypatch.setattr(module, "_current", lambda *_: {"c": chunk, "関係": proof})
    guard = Mock(backend_degraded=False, allowed=True, sanitized_text="質問")
    monkeypatch.setattr(api, "check_question_text", AsyncMock(return_value=guard))
    monkeypatch.setattr(api, "RunHistoryStore", lambda _oracle: AsyncMock())

    def call(path: str, entities: list[int], relations: list[int], limit: int = 10) -> Any:
        cursor = MagicMock()
        cursor.__enter__.return_value = cursor
        cursor.var.return_value.getvalue.return_value = json.dumps(
            {
                "chunks": [{"source": {"source_key": {"ID": 1}}}],
                "entities": [{"entity_id": number} for number in entities],
                "relationships": [
                    {
                        "relationship_id": number,
                        "source_entity_id": store.edges[number][0],
                        "target_entity_id": store.edges[number][1],
                        "relationship_summary": f"関係の説明{number}",
                    }
                    for number in relations
                ],
            }
        )
        conn = Mock()
        conn.cursor.return_value = cursor
        if path == "mcp":
            args = tools.Search(search_answer_profile_id="p", query="質問", limit=limit)
            return tools._read(conn, args).model_dump()
        if path == "chat":
            request = SearchRequest(
                query="質問", search_answer_profile_id="p", filters={"knowledge_base_id": "a"}
            )
            found = answer._read(conn, request, limit, 0)
            assert found
            return [c.metadata.get("graph_relations") for c in found.chunks]

        async def transaction(fn: Callable[..., Any]) -> Any:
            return fn(conn)

        monkeypatch.setattr(api, "OracleClient", lambda: Mock(_run_transaction=transaction))
        app = FastAPI()
        app.include_router(api.router)
        response = TestClient(app).post(
            "/graph/search", json={"profile_id": "p", "question": "質問"}
        )
        if response.status_code == 404:
            raise KeyError
        assert response.status_code == 200, response.text
        return response.json()["data"]

    return call


@pytest.mark.parametrize("path", ["page", "mcp"])
def test_a_question_does_not_reveal_an_unreadable_relation(
    store: Store, ask: Callable[..., Any], path: str
) -> None:
    """関数が返した関係の両端は、その関係を読めるときだけ出す。

    integration: component
    """
    store.nodes = {n: (f"名前{n}", f"n{n}") for n in range(1, 7)}
    store.edges = {1: (5, 6), 2: (1, 3), 3: (4, 2)}
    store.hidden = {2, 3}
    data = ask(path, [1], [2, 3, 1])
    assert [node["label"] for node in data["nodes"]] == ["名前1", "名前5", "名前6"]
    assert len(data["edges"]) == 1
    # 読めない関係が見つかっても、見つからなかったときと同じ応答になる。
    assert data == ask(path, [1], [1])
    # 関数がエンティティとしても返したものは、読める範囲で出す。
    data = ask(path, [1, 3], [2])
    assert [node["label"] for node in data["nodes"]] == ["名前1", "名前3"] and not data["edges"]


@pytest.mark.parametrize("path", ["page", "mcp", "chat"])
@pytest.mark.parametrize("rebuilds", [1, 2])
def test_a_rebuild_during_a_question_is_read_again_once(
    store: Store, ask: Callable[..., Any], path: str, rebuilds: int
) -> None:
    """見つけた番号と中身の版が違うまま、空の結果を返さない。

    integration: component
    """
    store.normalize = False
    store.nodes = {n: (f"名前{n}", f"n{n}") for n in range(1, 4)}
    store.edges = {1: (1, 2)}
    left = rebuilds

    def rebuild() -> None:
        nonlocal left
        if left:
            left -= 1
            store.build += "+"

    store.on_found = rebuild
    if rebuilds == 2:
        with pytest.raises(KeyError):
            ask(path, [3], [1])
        return
    data = ask(path, [3], [1])
    if path == "chat":
        assert data == [None, ["関係の説明1"]]
        return
    assert [node["label"] for node in data["nodes"]] == ["名前3", "名前1", "名前2"]
    assert {node["build_id"] for node in data["nodes"]} == {"b1+"} and len(data["edges"]) == 1


@pytest.mark.parametrize(
    ("path", "operation"),
    [
        ("page", "neighbors"),
        ("page", "paths"),
        ("mcp", "neighbors"),
        ("mcp", "paths"),
        ("mcp", "entity"),
    ],
)
def test_a_rebuild_makes_the_given_node_unavailable(
    store: Store,
    post: Callable[..., Any],
    ask: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    operation: str,
) -> None:
    """ID は版を含むので、読み直しても見つからない。「つながりが無い」と答えずに失敗にする。

    integration: component
    """

    def locate(_conn: object, _heads: object, items: list[str]) -> dict[str, set[int]]:
        found = {n for n in store.nodes if store.key(n) in items}
        return {"a": found} if found else {}

    monkeypatch.setattr(lookup, "locate", locate)
    store.normalize = False
    store.nodes = {n: (f"名前{n}", f"n{n}") for n in range(1, 4)}
    store.edges = {1: (1, 2)}
    start, end = store.key(1), store.key(2)

    def rebuild() -> None:
        store.build = "b1+"

    store.on_load = rebuild
    if path == "page":
        nodes = {"source_id": start, "target_id": end}
        post(operation, status=404, **({"node_id": start} if operation == "neighbors" else nodes))
        return
    args: tools.Scope
    if operation == "neighbors":
        args = tools.Neighbors(search_answer_profile_id="p", node_id=start)
    elif operation == "entity":
        args = tools.Entity(search_answer_profile_id="p", node_id=start)
    else:
        args = tools.Paths(search_answer_profile_id="p", source_id=start, target_id=end)
    with pytest.raises(KeyError):
        tools._read(Mock(), args)


def test_a_rebuild_of_another_scope_keeps_the_neighbors(
    store: Store, ask: Callable[..., Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """起点の無いナレッジベースだけが再構築されたときは、読み直して答える。

    integration: component
    """
    other = "b1"

    def head(_conn: object, kb: str) -> GraphHead:
        return GraphHead(kb, store.build if kb == "a" else other, "RAG_G_" + "A" * 20)

    def rebuild() -> None:
        nonlocal other
        other = "b2"

    monkeypatch.setattr(lookup, "graph_head", head)
    monkeypatch.setattr(tools, "get_profile_scope", lambda *_a, **_kw: {"a": "A", "b": "B"})
    store.normalize = False
    store.nodes = {n: (f"名前{n}", f"n{n}") for n in range(1, 3)}
    store.edges = {1: (1, 2)}
    store.on_load = rebuild
    result = tools._read(
        Mock(), tools.Neighbors(search_answer_profile_id="p", node_id=store.key(1))
    )
    assert [node.label for node in result.nodes] == ["名前1", "名前2"]
