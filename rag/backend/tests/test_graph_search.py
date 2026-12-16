"""合成グラフで検索範囲、根拠と経路の制限を検査する。"""

from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.rag.graph_search import SearchLimits, search_graph
from app.schemas.graph_search import GraphSearchRequest as Request


def _graph(kb: str = "A", *, build: str = "v1", hidden: tuple[int, ...] = ()) -> SimpleNamespace:
    def item(key: int, **data: object) -> SimpleNamespace:
        ref = SimpleNamespace(
            document_id="doc",
            chunk_set_id="set",
            chunk_id="chunk",
            text="共有する合成の原文",
            element_ids=("element",),
        )
        return SimpleNamespace(
            knowledge_base_id=kb,
            knowledge_base_name=kb,
            build_id=build,
            item_id=key,
            type_id=None,
            type_name=None,
            evidence=(ref, ref),
            **data,
        )

    nodes = [
        item(i, title=label, color_role="primary" if kb == "A" else "group")
        for i, label in enumerate(("始点", "分岐甲", "分岐乙", "終点"), 1)
        if i not in hidden
    ]
    edges = [
        item(i, source_id=a, target_id=b)
        for i, (a, b) in enumerate(((1, 2), (1, 3), (2, 4), (3, 4), (4, 1)), 1)
    ]
    return SimpleNamespace(nodes=nodes, edges=edges, partial=False)


def _ids(graph: SimpleNamespace) -> dict[str, str]:
    return {n.label: n.id for n in search_graph(graph, Request(mode="browse")).nodes}


def test_kb_filter_precedes_top_k_and_never_merges_same_names() -> None:
    a, b = _graph(), _graph("B")
    graph = SimpleNamespace(nodes=a.nodes + b.nodes, edges=a.edges + b.edges, partial=True)
    result = search_graph(graph, Request(question="始点の関連先は何ですか", direction="out"))
    assert result.partial and len(result.nodes) == 8 and len({n.id for n in result.nodes}) == 8
    assert {n.color_role for n in result.nodes} == {"primary", "group"}
    assert len(result.evidence) == 2 and len({e.id for e in result.evidence}) == 2
    by_id = {n.id: n.kb_id for n in result.nodes}
    assert all(by_id[e.source] == by_id[e.target] == e.kb_id for e in result.edges)
    assert not search_graph(graph, Request(mode="browse", kb_ids=[])).nodes
    req = Request(question="分岐", limit=1, kb_ids=["B"])
    assert search_graph(graph, req).nodes == search_graph(b, req).nodes
    assert search_graph(graph, req).nodes[0].ranks == {"keyword": 1}
    assert not search_graph(
        graph, Request(source_id=_ids(a)["始点"], target_id=_ids(b)["終点"]), operation="paths"
    ).paths


def test_alternative_paths_share_evidence_but_keep_direction() -> None:
    graph = _graph()
    ids = _ids(graph)
    req = Request(source_id=ids["始点"], target_id=ids["終点"], direction="out")
    result = search_graph(graph, req, operation="paths")
    assert len(result.paths) == 2 and len(result.edges) == 4
    assert all(len(p.nodes) == 3 and len(set(p.nodes)) == 3 for p in result.paths)
    (ref,) = result.evidence
    assert all(item.evidence_ids == [ref.id] for item in [*result.nodes, *result.edges])
    req.direction = "in"
    reverse = search_graph(graph, req, operation="paths")
    assert len(reverse.paths) == 1 and reverse.edges[0].source == ids["終点"]
    assert reverse.paths[0].nodes == [ids["始点"], ids["終点"]]


def test_missing_middle_and_stale_ids_cannot_be_followed() -> None:
    ids = _ids(_graph())
    req = Request(source_id=ids["始点"], target_id=ids["終点"], direction="out")
    result = search_graph(_graph(hidden=(2, 3)), req, operation="paths")
    assert not (result.nodes or result.edges or result.paths or result.evidence)
    assert not search_graph(_graph(build="v2"), req, operation="paths").nodes
    assert not search_graph(
        _graph(hidden=(1,)), Request(node_id=ids["始点"]), operation="neighbors"
    ).nodes
    assert len(search_graph(_graph(hidden=(3,)), req, operation="paths").paths) == 1


def test_empty_question_does_not_trigger_browse_or_implicit_evidence_search() -> None:
    graph = _graph()
    assert not search_graph(graph, Request()).nodes
    assert not search_graph(graph, Request(mode="entity", question="合成")).nodes
    assert len(search_graph(graph, Request(question="合成", max_hops=0)).nodes) == 4
    assert len(search_graph(graph, Request(mode="browse")).edges) == 5
    graph.nodes[0].evidence = ()
    assert len(search_graph(graph, Request(mode="browse")).edges) == 2


def test_mixed_versions_and_inconsistent_originals_are_rejected() -> None:
    graph = _graph()
    graph.nodes[0].build_id = "other"
    with pytest.raises(ValueError):
        search_graph(graph, Request(mode="browse"))
    graph = _graph()
    graph.edges[1].evidence[0].text = "異なる内容"
    with pytest.raises(ValueError):
        search_graph(graph, Request(mode="browse"))


@pytest.mark.parametrize(
    "limits",
    [
        SearchLimits(seconds=0),
        SearchLimits(visits=1),
        SearchLimits(fanout=1),
        SearchLimits(evidence=0),
    ],
)
def test_limits_never_return_edges_without_both_endpoints_or_evidence(limits: SearchLimits) -> None:
    graph = _graph()
    result = search_graph(
        graph,
        Request(node_id=_ids(graph)["始点"], direction="out"),
        operation="neighbors",
        limits=limits,
    )
    assert result.truncated
    ids = {n.id for n in result.nodes}
    assert all({e.source, e.target} <= ids for e in result.edges)
    assert all(set(n.evidence_ids) <= {ref.id for ref in result.evidence} for n in result.nodes)


def test_bounded_expansion_and_no_cycles() -> None:
    graph = _graph()
    result = search_graph(graph, Request(question="始点", max_hops=4, direction="out"))
    assert all(len(p.nodes) == len(set(p.nodes)) for p in result.paths)
    result = search_graph(graph, Request(question="始点", max_hops=1, direction="out"))
    assert {n.label for n in result.nodes} == {"始点", "分岐甲", "分岐乙"}
    assert not search_graph(
        graph,
        Request(
            source_id=_ids(graph)["始点"],
            target_id=_ids(graph)["終点"],
            direction="out",
            max_hops=1,
        ),
        operation="paths",
    ).paths


@pytest.mark.parametrize(
    "payload",
    [
        {"max_hops": -1},
        {"max_hops": 5},
        {"limit": True},
        {"limit": 0},
        {"limit": 101},
        {"sql": "x"},
        {"strategy": "unsupported"},
    ],
)
def test_invalid_parameters_are_rejected(payload: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        Request.model_validate(payload)


def test_sentence_matches_original_without_spaces_and_expands_before_limit() -> None:
    graph = _graph()
    result = search_graph(graph, Request(question="合成の原文について教えてください", limit=2))
    assert len(result.nodes) == 2 and result.paths and result.truncated
    assert result.nodes[0].ranks["keyword"] == 1


def test_english_words_do_not_match_arbitrary_parts_of_names() -> None:
    graph = _graph()
    for node, title in zip(graph.nodes, ("Alpha", "Chair", "Dashboard", "Display"), strict=True):
        node.title = title
    req = Request(question="What is a chair?", max_hops=0)
    assert [node.label for node in search_graph(graph, req).nodes] == ["Chair"]
    result = search_graph(graph, Request(question=req.question, limit=2))
    assert result.paths and result.nodes[0].label == "Chair"


def test_common_fragments_alone_do_not_seed_unrelated_originals() -> None:
    graph = _graph()
    for i, node in enumerate(graph.nodes):
        node.evidence[0].chunk_id = str(i)
        node.evidence[0].text = "照会窓口です。" if not i else "別の場所です。"
    graph.edges = []
    result = search_graph(graph, Request(question="照会窓口はどこですか"))
    assert [n.label for n in result.nodes] == ["始点"]


def test_exact_names_take_precedence_over_expansion_across_kbs() -> None:
    a, b = _graph(), _graph("B")
    graph = SimpleNamespace(nodes=a.nodes + b.nodes, edges=a.edges + b.edges, partial=False)
    result = search_graph(graph, Request(question="始点", limit=2))
    assert {n.kb_id for n in result.nodes if n.label == "始点"} == {"A", "B"}
    assert result.truncated


@pytest.mark.parametrize("direction", ["in", "out", "both"])
def test_undirected_traversal_is_symmetric_but_preserves_original_endpoints(direction: str) -> None:
    from app.rag.graph_search import VectorRanking, _Index

    graph = _graph()
    graph.edges = graph.edges[:1]
    graph.edges[0].directed = False
    keys = _ids(graph)
    source, target = keys["始点"], keys["分岐甲"]
    req = Request.model_validate({"direction": direction, "max_hops": 1})
    for a, b in ((source, target), (target, source)):
        result = search_graph(
            graph, req.model_copy(update={"source_id": a, "target_id": b}), operation="paths"
        )
        assert [p.nodes for p in result.paths] == [[a, b]]
        assert [(e.source, e.target, e.directed) for e in result.edges] == [(source, target, False)]
        result = search_graph(graph, req.model_copy(update={"node_id": a}), operation="neighbors")
        assert b in [n.id for n in result.nodes]
    index = _Index()
    index.load(graph, req, float("inf"))
    key = next(iter(index.edges))
    ranked = index.rerank(
        [], VectorRanking({}, {key: 1}, (1, 1), 60), hybrid=False, direction=direction, hops=1
    )
    assert set(ranked) == {source, target}
    graph.edges[0].target_id = 1
    loop = _Index()
    loop.load(graph, req, float("inf"))
    assert loop.adjacent[source] == [(source, key)]


def test_undirected_does_not_restore_invisible_endpoints_or_change_directed_edges() -> None:
    graph = _graph()
    graph.edges = graph.edges[:1]
    ids = _ids(graph)
    req = Request(source_id=ids["分岐甲"], target_id=ids["始点"], direction="out", max_hops=1)
    assert not search_graph(graph, req, operation="paths").paths
    graph.edges[0].directed = False
    graph.nodes = graph.nodes[1:]
    assert not search_graph(graph, Request(mode="browse")).edges


@pytest.mark.parametrize(
    ("limits", "stop"),
    [
        (SearchLimits(seconds=0), "time"),
        (SearchLimits(visits=1), "visits"),
        (SearchLimits(fanout=1), "fanout"),
        (SearchLimits(evidence=0), "evidence"),
    ],
)
def test_diagnostic_reasons_remain_private(limits: SearchLimits, stop: str) -> None:
    graph = _graph()
    result = search_graph(
        graph,
        Request(node_id=_ids(graph)["始点"], direction="out"),
        operation="neighbors",
        limits=limits,
    )
    assert stop in result._stops
    assert "_stops" not in result.model_dump()
    assert "_seed_count" not in result.model_dump()


def test_diagnostic_counts_only_authorized_candidates_and_returned_references() -> None:
    from app.api.routes.graph_search import _diagnostics

    result = search_graph(_graph(), Request(question="分岐", limit=1))
    assert result._seed_count == 2 and "seeds" in result._stops
    result = search_graph(_graph(hidden=(3,)), Request(question="分岐"))
    metrics = _diagnostics(result)
    assert metrics.seeds == 1 and len(result.evidence) == 1
    assert metrics.duplicate_refs == len(result.nodes) + len(result.edges) - 1
    assert metrics.embedding_calls == metrics.generation_calls == 0
    assert "共有する合成" not in metrics.model_dump_json()
