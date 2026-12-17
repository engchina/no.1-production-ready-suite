"""モデルの一致、許可済み ID と順位の統合を合成グラフで検証する。"""

import json
from unittest.mock import Mock

import pytest

from app.clients import graph_vectors as v
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.rag.graph_search import VectorRanking, _id, search_graph
from app.schemas.graph_search import GraphSearchRequest


def fixture() -> AuthorizedGraph:
    ref = (Evidence("d", "v", "c", "合成", (), 1, 1),)
    return AuthorizedGraph(
        tuple(
            AuthorizedNode("a", "A", "v", i, None, None, ref, title, "primary")
            for i, title in enumerate(["赤", "青", "緑"], 1)
        ),
        (AuthorizedEdge("a", "A", "v", 1, None, None, ref, 1, 2),),
        False,
    )


def test_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    name = "RAG_G_" + "1" * 20
    read = Mock(side_effect=[None, {"graph_name": "bad"}, {"graph_name": name}])
    monkeypatch.setattr(v, "_fetch_one", read)
    assert not v.sources(Mock(), fixture(), "")
    assert not v.sources(Mock(), fixture(), "model")
    assert not v.sources(Mock(), fixture(), "model")
    assert v.sources(Mock(), fixture(), "model") == (v.VectorSource("a", "v", name),)
    assert read.call_args.args[2] == {"kb": "a", "ver": "v", "model": "model"}


@pytest.mark.parametrize(
    "invalid", ["version", "extra", "dimension", "missing", "zero", "nonfinite", "name", "valid"]
)
def test_vector_scope(monkeypatch: pytest.MonkeyPatch, invalid: str) -> None:
    graph = fixture()
    rows = [{"item_id": i, "dimensions": 2, "distance": i / 10} for i in range(1, 4)]
    if invalid == "extra":
        rows[1]["item_id"] = 4
    if invalid == "dimension":
        rows[1]["dimensions"] = 1
    if invalid == "missing":
        rows.pop()
    fetch = Mock(side_effect=[rows, rows[:1]])
    monkeypatch.setattr(v, "_fetch_all", fetch)
    source = v.VectorSource(
        "a",
        "old" if invalid == "version" else "v",
        "invalid" if invalid == "name" else "RAG_G_" + "1" * 20,
    )

    def invoke() -> VectorRanking:
        return v.ranks(
            Mock(),
            graph,
            (source,),
            {"zero": [0.0, 0.0], "nonfinite": [float("nan"), 1.0]}.get(invalid, [1.0, 0.0]),
            dimension=2,
            minimum=0.75,
            limit=3,
            weights=(1.0, 1.0),
            k=60,
        )

    if invalid == "version":
        assert not invoke().nodes
        fetch.assert_not_called()
    elif invalid == "valid":
        ranking = invoke()
        assert list(ranking.nodes.values()) == [1, 2]
        assert list(ranking.edges.values()) == [1]
        assert json.loads(fetch.call_args_list[0].args[2]["allowed"]) == [1, 2, 3]
        assert json.loads(fetch.call_args_list[1].args[2]["allowed"]) == [1]
    else:
        with pytest.raises(ValueError):
            invoke()


def test_hybrid_seeds_and_edge_direction() -> None:
    graph = fixture()
    node = _id(graph.nodes[2], "n", 3)
    edge = _id(graph.edges[0], "e", 1)
    ranking = VectorRanking({node: 1, "hidden": 2}, {edge: 1}, (1.0, 1.0), 60)
    req = GraphSearchRequest(question="赤", strategy="vector", max_hops=0)
    assert [n.label for n in search_graph(graph, req, ranking=ranking).nodes] == ["緑"]
    hybrid = search_graph(graph, req.model_copy(update={"strategy": "hybrid"}), ranking=ranking)
    assert {n.label for n in hybrid.nodes} == {"赤", "緑"}
    for direction, label in (("out", "赤"), ("in", "青")):
        found = search_graph(
            graph, req.model_copy(update={"direction": direction, "max_hops": 1}), ranking=ranking
        )
        assert [n.label for n in found.nodes if "relation" in n.ranks] == [label]
        assert found.edges[0].vector_rank == 1
