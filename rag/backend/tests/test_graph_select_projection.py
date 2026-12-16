"""公開した抽出結果を一つの物理ラベルに対応させる場合の境界。"""

import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from app.rag import graph_select_ai as ai
from tests.test_graph_select_ai import _POLICY, _SQL, _graph, _search

_BINDING = dict(
    vertex_object="NODES",
    edge_object="LINKS",
    vertex_key="ID",
    source_column="A",
    destination_column="B",
)


def _config(nodes: object = "unclassified", edges: object = "unclassified") -> dict[str, object]:
    return {
        **_POLICY.model_dump(exclude={"node_type_id", "edge_type_id"}),
        "projection": {"node_type_ids": nodes, "edge_type_ids": edges},
        "binding": _BINDING,
    }


def _sample() -> SimpleNamespace:
    graph = _graph()
    for item in graph.nodes + graph.edges:
        item.type_id = None
        item.type_name = None
    for edge in graph.edges:
        edge.directed = True
    return graph


@pytest.mark.parametrize(
    "overrides",
    [
        {"binding": None},
        {"node_type_id": "node"},
        {"edge_type_id": "edge"},
        {"node_type_id": None},
        {"projection": None},
        {"projection": {}},
        {"projection": {"node_type_ids": ["a"]}},
        {
            "projection": {
                "node_type_ids": "unclassified",
                "edge_type_ids": "unclassified",
                "extra": True,
            }
        },
    ],
)
def test_projection_requires_separate_complete_binding(overrides: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        ai.parse_policy(json.dumps({**_config(), **overrides}))
    no_binding = _config()
    del no_binding["binding"]
    with pytest.raises(ValidationError):
        ai.parse_policy(json.dumps(no_binding))


@pytest.mark.parametrize(
    "ids", [[], [""], [" "], ["a ", "b"], ["a", "a"], [None], ["a", None], [1], True, "*", None, {}]
)
def test_unclassified_must_be_explicit(ids: object) -> None:
    for config in [_config(nodes=ids), _config(edges=ids)]:
        with pytest.raises(ValidationError):
            ai.parse_policy(json.dumps(config))


def test_projection_preserves_one_relationship_type_and_old_contract() -> None:
    with pytest.raises(ValidationError):
        ai.parse_policy(json.dumps(_config(edges=["a", "b"])))
    assert ai.parse_policy(_POLICY.model_dump_json()) == _POLICY
    assert "projection" not in _POLICY.model_dump()
    assert not ai.compatible(_sample(), _POLICY)
    policy = ai.parse_policy(json.dumps(_config(nodes=["unclassified"])))
    assert not ai.compatible(_sample(), policy)


@pytest.mark.parametrize("case", ["automatic", "guided", "directed"])
def test_confirmed_projection_uses_same_bounded_plan(
    monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    graph = _sample()
    config = _config()
    if case != "automatic":
        for i, n in enumerate(graph.nodes):
            n.type_id = "a" if i == 1 else "b"
        if case == "directed":
            for e in graph.edges:
                e.type_id = "e"
        config = _config(["a", "b"], ["e"] if case == "directed" else "unclassified")
    policy = ai.parse_policy(json.dumps(config))
    assert ai.parse_policy(policy.model_dump_json()) == policy
    check = Mock(return_value=True)
    generate = Mock(return_value=_SQL)
    monkeypatch.setattr(ai, "_ready", check)
    monkeypatch.setattr(ai, "_generate", generate)
    reserve = Mock(return_value=True)
    result = _search(graph, policy, reserve)
    assert result.fallback_reason is None and result.model_calls == 1
    assert len(result.result.nodes) == 3
    check.assert_called_once()
    reserve.assert_called_once()
    generate.assert_called_once()
    assert "合成本文" not in generate.call_args.args[2]


@pytest.mark.parametrize(
    "case",
    [
        "unlisted",
        "extra",
        "edge",
        "unmapped_node",
        "unmapped_edge",
        "mixed_names",
        "partial",
        "other",
        "build",
        "empty",
        "undirected",
        "ambiguous",
    ],
)
def test_ineligible_projection_never_calls_model(
    monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    graph = _sample()
    config = _config()
    if case == "unlisted":
        graph.nodes[0].type_id = "a"
    elif case == "extra":
        for n in graph.nodes:
            n.type_id = "a"
        config = _config(["a", "b"])
    elif case == "edge":
        graph.edges[0].type_id = "x"
    elif case == "unmapped_node":
        graph.nodes[0].type_name = "未対応の型"
    elif case in {"unmapped_edge", "mixed_names"}:
        graph.edges[0].type_name = "関係甲"
        if case == "mixed_names":
            graph.edges[1].type_name = "関係乙"
    elif case == "partial":
        graph.partial = True
    elif case == "other":
        graph.edges[0].knowledge_base_id = "x"
    elif case == "build":
        for item in graph.nodes + graph.edges:
            item.build_id = "old"
    elif case == "empty":
        graph.edges = []
    elif case == "undirected":
        graph.edges[0].directed = False
    else:
        graph.nodes[1].title = "起点"
    check = Mock(side_effect=AssertionError)
    monkeypatch.setattr(ai, "_ready", check)
    reserve = Mock(side_effect=AssertionError)
    result = _search(graph, ai.parse_policy(json.dumps(config)), reserve)
    assert result.model_calls == 0 and result.fallback_reason == (
        "start" if case == "ambiguous" else "scope"
    )
    check.assert_not_called()
    reserve.assert_not_called()
