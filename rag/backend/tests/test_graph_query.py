"""公式の関数と GRAPH_TABLE の呼び方、KB ごとの候補の合わせ方（D-7164）。"""

import json
import random
from itertools import pairwise, permutations
from typing import Any
from unittest.mock import MagicMock, Mock

import pytest

from app.clients import graph_query as query
from app.clients.graph_authorized import (
    AuthorizedEdge,
    AuthorizedGraph,
    AuthorizedNode,
    Evidence,
    ReadableGraph,
    ReadableNode,
)
from app.clients.graph_query import GraphHead, GraphHits, GraphSource
from app.rag import graph_lookup as lookup
from app.rag.graph_search import item_key, search_graph
from app.schemas.graph_search import GraphSearchRequest

NAME = "RAG_G_" + "A" * 20
HEAD = GraphHead("kb", "build", NAME)


def _source(i: int) -> dict[str, object]:
    return dict(id=i, document_id=f"doc{i}", chunk_set_id="v", chunk_id=f"c{i}", text_sha256="h")


def test_official_function_returns_originals_entities_and_relations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    found = {
        "chunks": [{"source": {"source_key": {"ID": i}}} for i in (7, 3, 7, 9)],
        "entities": [{"entity_id": 2}],
        "relationships": [
            {
                "relationship_id": 5,
                "source_entity_id": 2,
                "target_entity_id": 4,
                "relationship_summary": "合成の関係",
            }
        ],
    }
    monkeypatch.setattr(query, "_fetch_all", Mock(return_value=[_source(3), _source(7)]))
    cursor = MagicMock()
    cursor.__enter__.return_value = cursor
    cursor.var.return_value.getvalue.return_value = json.dumps(found)
    conn = Mock()
    conn.cursor.return_value = cursor
    hits = query.query_graph(conn, HEAD, "合成の質問", limit=8)
    assert [hit.chunk_id for hit in hits.sources] == ["c7", "c3"]
    # 見つかった関係の両端は、関係を読めるときだけ出せるように分けて持つ。
    assert hits.entities == [2] and hits.ends == {5: (2, 4)}
    assert hits.relations == {5: "合成の関係"}
    sql, binds = cursor.execute.call_args.args
    # 読めない原文も使って回答を作る `generate_answer` は使わない。
    assert "generate_answer=>FALSE" in sql and "search_type=>'HYBRID'" in sql
    assert binds["name"] == NAME and "合成の質問" not in sql
    assert json.loads(binds["params"]) == {
        "topk_chunks": 8,
        "topk_entities": 10,
        "topk_relationships": 20,
    }


def test_only_a_published_graph_with_a_known_name_is_used(monkeypatch: pytest.MonkeyPatch) -> None:
    fetch = Mock(return_value={"graph_name": NAME, "build_id": "build"})
    monkeypatch.setattr(query, "_fetch_one", fetch)
    assert query.graph_head(Mock(), "kb") == HEAD
    fetch.return_value = None
    assert query.graph_head(Mock(), "kb") is None
    fetch.return_value = {"graph_name": NAME + '" X', "build_id": "build"}
    with pytest.raises(ValueError):
        query.graph_head(Mock(), "kb")


@pytest.mark.parametrize(
    ("direction", "pattern", "back"),
    [
        ("out", "(a IS entity)-[r IS relation]->(b", "(a IS entity)<-[r IS relation]-(b"),
        ("in", "(a IS entity)<-[r IS relation]-(b", "(a IS entity)-[r IS relation]->(b"),
        ("both", "(a IS entity)-[r IS relation]-(b", "(a IS entity)-[r IS relation]-(b"),
    ],
)
def test_walk_widens_one_step_at_a_time_from_both_ends(
    monkeypatch: pytest.MonkeyPatch, direction: Any, pattern: str, back: str
) -> None:
    """1 → 2 → 3 の経路。5 は 1 の隣だが、3 まで 2 段では届かないので入れない。"""
    monkeypatch.setattr(query, "_fetch_one", Mock(return_value={"found": 1}))
    # 4 と 7・8 は Oracle の表にだけある（読めない、または型の一覧に無い）。
    hidden = Mock(side_effect=[[4], [7, 8]])
    monkeypatch.setattr(query, "readable_items", hidden)
    fetch = Mock(
        side_effect=[
            [{"origin": 3, "target": 2}],
            [{"origin": 1, "target": 2}, {"origin": 1, "target": 5}],
            [{"origin": 2, "target": 3}],
        ]
    )
    monkeypatch.setattr(query, "_fetch_all", fetch)
    assert query.walk(
        Mock(), HEAD, {1}, direction=direction, hops=2, ends={3}, filters={"key": "値"}
    ) == ({1, 2, 3}, False)
    for part, call in zip(("ENT", "REL"), hidden.call_args_list, strict=True):
        assert f'"AI$GRAPH${part}_{NAME}"' in call.kwargs["missing_from"]
        assert call.args[3] == {"key": "値"}
    calls = [call.args for call in fetch.call_args_list]
    assert back in calls[0][1] and pattern in calls[1][1] and pattern in calls[2][1]
    assert [binds["origins"] for _, _, binds in calls] == ["[3]", "[1]", "[2]"]
    for _, sql, binds in calls:
        assert f'GRAPH_TABLE ("{NAME}_P"' in sql
        # 番号は bind で渡し、今読めないエンティティと関係は `WHERE` で除く（#7221）。
        assert binds["nodes"] == "[4]" and binds["edges"] == "[7, 8]"
        for part in ("target NOT IN (SELECT id FROM JSON_TABLE(:nodes,", "JSON_TABLE(:edges,"):
            assert sql.index("GRAPH_TABLE") < sql.index(part)


def _adjacent(monkeypatch: pytest.MonkeyPatch, edges: list[tuple[int, int]]) -> None:
    """`GRAPH_TABLE` の代わりに、合成の関係から隣を返す。"""

    def fetch(_conn: object, sql: str, binds: dict[str, str]) -> list[dict[str, object]]:
        pairs = set()
        if "<-[" not in sql:
            pairs |= set(edges)
        if "]->" not in sql:
            pairs |= {(target, source) for source, target in edges}
        origins = json.loads(binds["origins"])
        return [{"origin": a, "target": b} for a, b in sorted(pairs) if a in origins]

    monkeypatch.setattr(query, "_fetch_one", Mock(return_value={"found": 1}))
    monkeypatch.setattr(query, "readable_items", Mock(return_value=[]))
    monkeypatch.setattr(query, "_fetch_all", fetch)


@pytest.mark.parametrize("direction", ["both", "out", "in"])
def test_paths_contain_only_what_lies_on_a_path_without_return(
    monkeypatch: pytest.MonkeyPatch, direction: Any
) -> None:
    """合成の図で、全部の並びを試した結果と同じになる。"""
    rnd = random.Random(7)
    for _ in range(40):
        edges = [(rnd.randint(1, 7), rnd.randint(1, 7)) for _ in range(9)]
        _adjacent(monkeypatch, edges)
        steps = {
            "both": {*edges, *((b, a) for a, b in edges)},
            "out": set(edges),
            "in": {(b, a) for a, b in edges},
        }[direction]
        for hops in range(1, 5):
            expected = {1}
            for length in range(hops):
                for middle in permutations(range(3, 8), length):
                    path = (1, *middle, 2)
                    if steps.issuperset(pairwise(path)):
                        expected.update(path)
            found = query.walk(
                Mock(), HEAD, {1}, direction=direction, hops=hops, ends={2}, filters={}
            )
            assert found == (expected, False)


@pytest.mark.parametrize(
    ("edges", "hops", "nodes"), [([(1, 2), (2, 3)], 4, {1, 2, 3}), ([(1, 3)], 3, {1, 3})]
)
def test_leaves_of_a_hub_do_not_hide_the_path(
    monkeypatch: pytest.MonkeyPatch, edges: list[tuple[int, int]], hops: int, nodes: set[int]
) -> None:
    """ハブに葉が多くても、MCP の上限（1 つにつき 50 本）の中で経路が見つかる。"""
    hub = edges[0][1] if len(edges) == 2 else 1
    edges = [*edges, *((hub, leaf) for leaf in range(100, 160))]
    _adjacent(monkeypatch, edges)
    found, truncated = query.walk(
        Mock(), HEAD, {1}, direction="both", hops=hops, ends={3}, filters={}
    )
    assert found == nodes and not truncated
    refs = (Evidence("d", "v", "c", "原文", (), 1, 1),)
    graph = AuthorizedGraph(
        tuple(
            AuthorizedNode("A", "A", "b", n, None, None, refs, f"名前{n}", "primary") for n in found
        ),
        tuple(
            AuthorizedEdge("A", "A", "b", i, None, None, refs, *ends)
            for i, ends in enumerate(edges)
            if found.issuperset(ends)
        ),
        False,
    )
    request = GraphSearchRequest(
        profile_id="p",
        kb_ids=["A"],
        source_id=item_key("A", "b", "n", 1),
        target_id=item_key("A", "b", "n", 3),
        max_hops=hops,
    )
    assert len(search_graph(graph, request, operation="paths").paths) == 1


def test_shared_neighbors_of_both_ends_do_not_multiply(monkeypatch: pytest.MonkeyPatch) -> None:
    """両端に共通の隣が多くても、終点を途中で通る枝を数え上げない。"""
    shared = range(10, 1010)
    _adjacent(monkeypatch, [(end, n) for end in (1, 2) for n in shared])
    # 探索の 1 歩ごとに 1 回並べ替える。
    ordered = Mock(side_effect=sorted)
    monkeypatch.setattr(query, "sorted", ordered, raising=False)
    assert query.walk(Mock(), HEAD, {1}, direction="both", hops=4, ends={2}, filters={}) == (
        {1, 2, *shared},
        False,
    )
    assert ordered.call_count < 10_000


def test_walk_does_not_start_from_an_unreadable_item(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(query, "_fetch_one", Mock(return_value={"found": 1}))
    monkeypatch.setattr(query, "readable_items", Mock(return_value=[1]))
    fetch = Mock()
    monkeypatch.setattr(query, "_fetch_all", fetch)
    assert query.walk(Mock(), HEAD, {1}, direction="both", hops=4, filters={}) == ({1}, False)
    fetch.assert_not_called()


def test_walk_keeps_the_nearest_and_reports_the_rest(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(query, "_MAX_REACHED", 3)
    # 番号の小さい 2 より、近い 9 を先に残す。
    _adjacent(monkeypatch, [(1, 9), (9, 2), (9, 3)])
    assert query.walk(Mock(), HEAD, {1}, direction="both", hops=3, filters={}) == ({1, 9, 2}, True)
    # 経路は、段数ごとに数える。2 段が 4 通りあり、3 通りまで読む。
    _adjacent(monkeypatch, [(1, n) for n in (3, 4, 5, 6)] + [(n, 2) for n in (3, 4, 5, 6)])
    assert query.walk(Mock(), HEAD, {1}, direction="both", hops=2, ends={2}, filters={}) == (
        {1, 2, 3, 4, 5},
        True,
    )


def test_walk_needs_the_property_graph_and_a_bounded_length(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(query, "_fetch_one", Mock(return_value=None))
    with pytest.raises(query.GraphRebuildRequired):
        query.walk(Mock(), HEAD, {1}, direction="both", hops=1, filters={})
    for hops in (0, 5):
        with pytest.raises(ValueError):
            query.walk(Mock(), HEAD, {1}, direction="both", hops=hops, filters={})


@pytest.fixture(autouse=True)
def summaries(monkeypatch: pytest.MonkeyPatch) -> Mock:
    saved = Mock(return_value={})
    monkeypatch.setattr(lookup, "saved_summaries", saved)
    return saved


@pytest.fixture
def graphs(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    hits: dict[str, Any] = {}
    monkeypatch.setattr(
        lookup, "graph_head", lambda _c, kb: GraphHead(kb, "b", NAME) if kb in hits else None
    )

    def run(_conn: object, head: GraphHead, _question: str, *, limit: int, **_: Any) -> GraphHits:
        value = hits[head.knowledge_base_id]
        if isinstance(value, Exception):
            raise value
        assert isinstance(value, GraphHits)
        return value

    monkeypatch.setattr(lookup, "query_graph", run)
    _all_usable(monkeypatch)
    return hits


def _all_usable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(lookup, "usable", Mock(return_value=Mock(keep=lambda hits: hits)))


def _find(keys: list[str], limit: int = 5, **args: Any) -> lookup.Found:
    args.setdefault("entity_filters", {})
    return lookup.find(
        Mock(), keys, "質問", limit=limit, filters={"knowledge_base_id": "A,B"}, **args
    )


def _hits(numbers: range, relations: range) -> GraphHits:
    """番号の順に近い合成の結果。関係 n の両端は n と n+1。"""
    return GraphHits(
        [GraphSource(f"doc{i}", "v", f"c{i}", "h") for i in numbers],
        list(numbers),
        {i: f"関係{i}" for i in relations},
        {i: (i, i + 1) for i in relations},
    )


def test_unreadable_hits_do_not_use_up_the_counts(monkeypatch: pytest.MonkeyPatch) -> None:
    """外したファイルのものを除いた分は、続きの読めるもので補う（#7221）。"""
    monkeypatch.setattr(lookup, "graph_head", lambda _c, kb: GraphHead(kb, "b", NAME))
    first, whole = _hits(range(1, 5), range(1, 4)), _hits(range(1, 30), range(1, 29))
    call = Mock(side_effect=lambda *_, limit, **__: whole if limit == query.WIDE else first)
    monkeypatch.setattr(lookup, "query_graph", call)
    # 1〜3 は外したファイルだけのもの。関係 6 は、根拠の一部を読めない。
    visible = frozenset(range(4, 30))
    ok = query.Usable(
        frozenset(hit for hit in whole.sources if int(hit.chunk_id[1:]) in visible),
        visible,
        frozenset(range(1, 29)) - {6},
    )
    usable = Mock(return_value=ok)
    monkeypatch.setattr(lookup, "usable", usable)
    found = _find(["A"], entity_filters={"exclude_document_ids": "[]"})
    assert found.calls == 2
    # 別の KB に残っていても、この KB から外したファイルは使わない。
    assert usable.call_args.args[2:] == (
        {"knowledge_base_id": "A"},
        {"exclude_document_ids": "[]"},
    )
    # 残った 4 が先頭のまま、減った分だけを足し、件数は除く前と同じになる。
    assert [hit.chunk_id for hit in found.sources] == ["c4", "c5", "c6", "c7"]
    assert [i for i, relation in enumerate(found.candidates["A"]) if relation[1] is None] == [
        0,
        1,
        2,
        3,
    ]
    assert list(found.relations) == [("A", "b", n) for n in (4, 5, 7)]
    # 外したファイルのものは、読み直す番号にもファイルの候補にも入れない。
    assert found.only == {"A": {4, 5, 6, 7, 8}} and found.everywhere == list(found.sources)
    assert [c.kwargs["limit"] for c in call.call_args_list] == [20, query.WIDE]


def test_nothing_unreadable_keeps_the_first_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    """除くものが無ければ 1 回だけ呼び、並びも変えない（#7221）。"""
    monkeypatch.setattr(lookup, "graph_head", lambda _c, kb: GraphHead(kb, "b", NAME))
    call = Mock(return_value=_hits(range(1, 5), range(1, 4)))
    monkeypatch.setattr(lookup, "query_graph", call)
    numbers = frozenset(range(1, 9))
    ok = query.Usable(frozenset(call.return_value.sources), numbers, numbers)
    monkeypatch.setattr(lookup, "usable", Mock(return_value=ok))
    found = _find(["A"])
    assert list(found.sources) == call.return_value.sources
    call.assert_called_once()


def test_graphs_are_merged_by_rank_and_failures_are_kept(graphs: dict[str, Any]) -> None:
    a, b = (GraphSource(f"doc{i}", "v", f"c{i}", "h") for i in (1, 2))
    graphs["A"] = GraphHits([a, b], [1], {5: "関係"}, {6: (7, 8), 5: (2, 1)})
    graphs["B"] = GraphHits([b], [1, 3], {})
    graphs["C"] = RuntimeError("合成の失敗")
    found = _find(["C", "B", "A", "none"])
    assert list(found.sources) == [b, a] and found.calls == 2
    assert found.only == {"A": {1, 2, 7, 8}, "B": {1, 3}}
    # 同じ番号でも KB と版が違えば別のノード・関係として扱う。
    refs = (Evidence("d", "v", "c", "原文", (), 1, 1),)
    graph = AuthorizedGraph(
        tuple(
            AuthorizedNode(kb, kb, "b", number, None, None, refs, "名前", "primary")
            for kb, numbers in (("A", (1, 2, 7, 8)), ("B", (1, 3)))
            for number in numbers
        ),
        (AuthorizedEdge("A", "A", "b", 5, None, None, refs, 2, 1),),
        False,
    )
    shown = found.nodes(graph)
    assert set(shown[:2]) == {item_key(kb, "b", "n", 1) for kb in "AB"}
    # 読めない関係 6 の両端（7・8）は出さず、後ろの順位も下げない。
    assert set(shown[2:]) == {item_key("A", "b", "n", 2), item_key("B", "b", "n", 3)}
    assert found.relations == {("A", "b", 5): "関係"}
    assert isinstance(found.error, RuntimeError)


def test_two_points_in_different_graphs_are_never_connected(
    graphs: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    graphs.update(A=None, B=None)
    keys = {kb: item_key(kb, "b", "n", 1) for kb in "AB"}
    monkeypatch.setattr(query, "_fetch_all", Mock(return_value=[{"node_id": 1}, {"node_id": 2}]))
    walk = Mock(return_value=({1, 2}, True))
    monkeypatch.setattr(lookup, "walk", walk)
    conn = Mock()
    assert lookup.reach(
        conn, ["A", "B"], keys["A"], direction="both", hops=2, end=keys["B"], filters={"key": "値"}
    ) == (
        {},
        False,
    )
    # 範囲の外の KB の ID を渡しても、起点は見つからない。
    assert lookup.reach(
        conn, ["B"], keys["A"], direction="both", hops=1, filters={"key": "値"}
    ) == ({}, False)
    walk.assert_not_called()
    assert lookup.reach(
        conn, ["A"], keys["A"], direction="both", hops=1, filters={"key": "値"}
    ) == (
        {"A": {1, 2}},
        True,
    )
    assert walk.call_args.kwargs["filters"] == {"key": "値"}
    assert lookup.selected(conn, ["A", "B"], [keys["B"]]) == {"B": {1}}


def _readable(
    titles: dict[int, str], *edges: tuple[int, int], files: dict[int, str] | None = None
) -> ReadableGraph:
    """`files` は、根拠のファイルの 1 文字の ID を並べたもの（無ければ全部 `d`）。"""
    nodes = {
        number: ReadableNode(title, "型", frozenset((files or {}).get(number, "d")))
        for number, title in titles.items()
    }
    names: dict[str, str | None] = {
        key: f"{key}.txt" for node in nodes.values() for key in node.documents
    }
    return ReadableGraph(nodes, edges, "b", names)


def test_overview_picks_the_most_connected_readable_nodes(monkeypatch: pytest.MonkeyPatch) -> None:
    """読めるノードだけから、つながりの多い順に選ぶ。件数を増やしても前の順は変わらない（D-7176）。"""
    # 99 は 2 と同じ名前の別のノード。黙って落とさず、残りに数える。
    readable = {
        "A": _readable({1: "甲", 2: "乙", 99: "乙"}, (2, 1), (2, 2), (2, 1)),
        "B": _readable({1: "甲", 3: "丙"}, (1, 3)),
    }
    monkeypatch.setattr(lookup, "readable_graph", lambda _c, kb: readable.get(kb))
    first = lookup.overview(Mock(), ["B", "A", "none"], 2)
    assert first.order == [item_key("A", "b", "n", 2), item_key("A", "b", "n", 1)]
    assert first.only == {"A": {1, 2}} and first.waiting == 3
    more = lookup.overview(Mock(), ["A", "B"], 9)
    assert more.order[:2] == first.order and len(more.order) == 5 and more.waiting == 0
    assert more.only == {"A": {1, 2, 99}, "B": {1, 3}}


def test_overview_of_files_puts_their_nodes_before_the_neighbors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """選んだファイルのノードを先に、別のファイルの隣を後ろに出す（D-7187）。"""
    # 1・4 は x、2・3 は y、5 は両方。3 は x のどのノードともつながらない。
    graph = _readable(
        dict.fromkeys(range(1, 6), "名前"),
        (1, 2),
        (2, 5),
        (2, 3),
        (2, 3),
        files={1: "x", 2: "y", 3: "y", 4: "x", 5: "xy"},
    )
    hidden = ReadableGraph({}, (), "b", {"x": None})
    graphs = {"A": graph, "B": hidden}
    monkeypatch.setattr(lookup, "readable_graph", lambda _c, kb: graphs[kb])

    def key(number: int) -> str:
        return item_key("A", "b", "n", number)

    whole = lookup.overview(Mock(), ["A", "B"], 9, {"x"})
    assert whole.order == [key(n) for n in (1, 5, 4, 2)] and whole.waiting == 0
    # 総数・続きは、絞った後の数で数え直す。
    part = lookup.overview(Mock(), ["A", "B"], 3, {"x"})
    assert part.order == whole.order[:3] and part.waiting == 1
    # 候補の件数は、選択で変わらない。別の KB の「名前なし」で名前を消さない。
    everything = lookup.overview(Mock(), ["A", "B"], 9)
    assert whole.files == everything.files
    assert {(f.id, f.name, f.count) for f in whole.files} == {("x", "x.txt", 3), ("y", "y.txt", 3)}
    # 読めないファイルを選んでも、あることを示さない。
    unknown = lookup.overview(Mock(), ["A", "B"], 9, {"secret"})
    assert not unknown.order and not unknown.waiting and unknown.files == everything.files


def test_relations_are_described_by_the_published_copy(
    graphs: dict[str, Any], summaries: Mock
) -> None:
    """差分の反映の途中に Oracle の側で変わった説明は、公開の写しで置き換える（D-7325）。"""
    graphs["A"] = GraphHits([], [], {5: "途中の説明", 6: "写しの無い版"}, {5: (1, 2), 6: (2, 3)})
    summaries.return_value = {5: ""}
    assert _find(["A"]).relations == {("A", "b", 5): "", ("A", "b", 6): "写しの無い版"}
    assert list(summaries.call_args.args[2]) == [5, 6]


def test_question_in_files_keeps_their_originals_and_relations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """関数の結果をファイルで絞る。関係は、片方の端がファイルにあれば残す（D-7187）。"""
    x, y, far = (GraphSource(key, "v", key, "h") for key in ("x", "y", "z"))
    hits = GraphHits(
        [y, x, far],
        [2, 1],
        {7: "残す", 8: "別", 9: "読めない"},
        {7: (2, 1), 8: (2, 3), 9: (4, 1)},
    )
    # 件数を変えると並びも変わるので、候補は選ばないときと同じ検索で求める。
    whole = GraphHits([y, x], [3], {})
    graph = _readable({1: "甲", 2: "乙", 3: "丙"}, (1, 2), (2, 3), files={1: "x", 2: "y", 3: "y"})
    monkeypatch.setattr(lookup, "readable_graph", lambda *_: graph)
    monkeypatch.setattr(lookup, "graph_head", lambda _c, kb: GraphHead(kb, "b", NAME))
    call = Mock(side_effect=lambda *_, limit, **__: hits if limit == query.WIDE else whole)
    monkeypatch.setattr(lookup, "query_graph", call)
    _all_usable(monkeypatch)
    found = _find(["A"], documents={"x"})
    assert list(found.sources) == [x] and found.everywhere == [y, x]
    assert found.relations == {("A", "b", 7): "残す", ("A", "b", 9): "読めない"}
    # 関係の先を読めなければ、図を読むときに落ちる（ここでは番号だけを渡す）。
    assert found.only == {"A": {1, 2, 4}}
    # 選んだファイルのノードを先に、関係の相手を後に並べる。
    refs = (Evidence("d", "v", "c", "原文", (), 1, 1),)
    shown = AuthorizedGraph(
        tuple(
            AuthorizedNode("A", "A", "b", n, None, None, refs, "名前", "primary") for n in (1, 2, 4)
        ),
        tuple(
            AuthorizedEdge("A", "A", "b", n, None, None, refs, *ends)
            for n, ends in ((7, (2, 1)), (9, (4, 1)))
        ),
        False,
    )
    found.candidates["A"].sort(key=lambda item: item[1] is None)
    assert found.nodes(shown) == [item_key("A", "b", "n", n) for n in (1, 2, 4)]
    # 絞ると減るので、Graph の全部を受け取る。
    assert [c.kwargs["limit"] for c in call.call_args_list] == [20, query.WIDE]
    assert set(call.call_args.kwargs["topk"].values()) == {query.WIDE}
    _find(["A"])
    assert call.call_args.kwargs == {"limit": 20}


def test_names_are_matched_without_a_model_and_ordered_by_closeness(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """読めるノードの名前だけを、表記の幅と大文字・小文字をそろえて比べる（D-7176）。"""
    titles = {1: "合成 ABC 装置", 2: "ＡＢＣ", 3: "abc 部品", 4: "ABC 部品 2", 5: "別の名前"}
    # 5 は 2 と 4 に直接つながる。4 は 3 よりつながりが多い。
    graph = _readable(titles, (2, 5), (4, 5), (4, 4))
    monkeypatch.setattr(lookup, "readable_graph", lambda _c, kb: graph if kb == "A" else None)
    run = Mock(side_effect=AssertionError("モデルを呼ばない"))
    monkeypatch.setattr(lookup, "query_graph", run)

    def key(number: int) -> str:
        return item_key("A", "b", "n", number)

    found = lookup.named(Mock(), "A", "abc", 2, 9)
    # 名前が同じもの、前方が一致するもの（つながりの多い順）の順。
    assert found.order == [key(n) for n in (2, 4, 5)]
    assert found.only == {"A": {2, 4, 5}} and found.waiting == 2
    assert found.matched == {key(2), key(4)}
    assert lookup.named(Mock(), "A", "部品 ABC", 9, 9).order == [key(n) for n in (4, 3, 5)]
    # 直接つながるノードは、当たりと合わせた上限までにする。
    assert lookup.named(Mock(), "A", "abc", 2, 2).order == [key(2), key(4)]
    for name in ("無い名前", " "):
        found = lookup.named(Mock(), "A", name, 9, 9)
        assert not found.order and not found.matched and not found.waiting
    assert lookup.named(Mock(), "none", "abc", 9, 9) == lookup.Named()
