"""公開済みの原文の範囲と、探索の前後の認可を確かめる。"""

from collections.abc import Callable
from dataclasses import replace
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.clients.graph_authorized import AuthorizedGraph, AuthorizedNode, Evidence
from app.rag import graph_citation_scope as scope
from app.rag.cross_references import ReferenceTarget
from app.schemas.search import RetrievedChunk
from tests.test_reference_expansion_plan import chunk, target
from tests.test_reference_graph import GraphOracle


def node(kb: str, row: RetrievedChunk, number: int) -> AuthorizedNode:
    ref = Evidence(row.document_id, "version-a", row.chunk_id, row.text, (), 1, 1)
    return AuthorizedNode(kb, kb, "build", number, None, None, (ref,), "実体", "primary")


@pytest.fixture
def fixture(monkeypatch: pytest.MonkeyPatch) -> Mock:
    root = chunk("a", "第1章", [ReferenceTarget("第2章", "chapter", "2", "合成手順書")])
    root.text = "合成手順書第2章を参照。"
    root.metadata["xml_tree_citation_label"] = "原文の項"
    mid = chunk("b", "合成手順書 > 第2章", [replace(target(3), section_path="合成手順書 > 第3章")])
    last = chunk("c", "合成手順書 > 第3章")
    for row in (mid, last):
        row.document_id = "other"
        row.file_name = "合成手順書.pdf"
    reader = GraphOracle([root], [mid, last])

    async def run(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    monkeypatch.setattr(reader, "_run_transaction", run, raising=False)
    monkeypatch.setattr(reader, "truncated", False, raising=False)
    monkeypatch.setattr(scope, "_Reader", lambda: reader)
    graph = AuthorizedGraph((node("B", last, 2), node("A", root, 1), node("B", mid, 1)), (), False)
    hooks = Mock(
        reader=reader,
        load=Mock(return_value=graph),
        originals=Mock(return_value=[last, root, mid]),
        allowed=Mock(return_value={"A": "a", "B": "b"}),
        current=AsyncMock(return_value=True),
    )
    monkeypatch.setattr(scope, "load_authorized_graph", hooks.load)
    monkeypatch.setattr(scope, "_originals", hooks.originals)
    monkeypatch.setattr(scope, "get_profile_scope", hooks.allowed)
    monkeypatch.setattr(reader, "graph_sources_current", hooks.current)
    return hooks


async def test_two_hops(fixture: Mock) -> None:
    candidates = scope.catalog(Mock(), ["B", "A"])
    assert [item.heading for item in candidates] == [
        "原文の項",
        "合成手順書 > 第2章",
        "合成手順書 > 第3章",
    ]
    result = await scope.walk("p", ["A", "B"], candidates[0])
    assert [r.kb_id for r in result.sources] == ["A", "B", "B"]
    assert [r.source_id for r in result.sources] == [item.source_id for item in candidates]
    assert [(e.source, e.target) for e in result.edges] == [(0, 1), (1, 2)]
    assert fixture.current.await_args.args[0] == {"knowledge_base_id": "A,B"}


async def test_shared_source(fixture: Mock) -> None:
    graph = fixture.load.return_value
    shared = replace(graph.nodes[1], knowledge_base_id="B", item_id=3)
    fixture.load.return_value = replace(graph, nodes=(*graph.nodes, shared))
    candidates = scope.catalog(Mock(), ["A", "B"])
    assert len(candidates) == 3
    first = candidates[0]
    assert [k for k, _ in first.origins] == ["A", "B"]
    _, source = first.origins[1]
    selected = scope.manual(candidates, "B", source)
    first_source = (await scope.walk("p", ["A", "B"], selected)).sources[0]
    assert (first_source.kb_id, first_source.source_id) == ("B", source)
    with pytest.raises(KeyError):
        scope.manual(candidates, "A", source)
    fixture.load.return_value = replace(
        graph, nodes=(*graph.nodes, replace(shared, build_id="next"))
    )
    assert scope.catalog(Mock(), ["A", "B"]) != candidates


@pytest.mark.parametrize("failure", ["version", "scope", "source", "text", "unknown"])
async def test_recheck(fixture: Mock, failure: str) -> None:
    candidate = scope.catalog(Mock(), ["A", "B"])[0]
    graph = fixture.load.return_value
    if failure == "version":
        changed = replace(graph.nodes[0], build_id="other")
        fixture.load.side_effect = [graph, replace(graph, nodes=(changed, *graph.nodes[1:]))]
    if failure == "scope":
        fixture.allowed.side_effect = [{"A": "a", "B": "b"}, {"A": "a"}]
    if failure == "source":
        fixture.current.return_value = False
    if failure == "text":
        rows = fixture.originals.return_value
        fixture.originals.return_value = [rows[0].model_copy(update={"text": "変更"}), *rows[1:]]
    if failure == "unknown":
        candidate = replace(candidate, source_id="s_" + "a" * 64)
    with pytest.raises(HTTPException) as error:
        await scope.walk("p", ["A", "B"], candidate)
    assert error.value.status_code == 404


def test_incomplete_catalog(fixture: Mock, monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(KeyError):
        scope.catalog(Mock(), ["A,B"])
    graph = fixture.load.return_value
    fixture.load.return_value = replace(graph, partial=True)
    with pytest.raises(HTTPException):
        scope.catalog(Mock(), ["A", "B"])
    fixture.load.return_value = graph
    monkeypatch.setattr(scope, "_MAX_SOURCES", 2)
    with pytest.raises(HTTPException):
        scope.catalog(Mock(), ["A", "B"])
    fixture.originals.assert_not_called()


@pytest.mark.parametrize(("missing", "expected"), [("c", 2), ("b", 1)])
async def test_unpublished_target_stops_only_its_path(
    fixture: Mock, missing: str, expected: int
) -> None:
    graph = fixture.load.return_value
    fixture.load.return_value = replace(
        graph, nodes=tuple(n for n in graph.nodes if n.evidence[0].chunk_id != missing)
    )
    fixture.originals.return_value = [
        r for r in fixture.originals.return_value if r.chunk_id != missing
    ]
    root = scope.catalog(Mock(), ["A", "B"])[0]
    result = await scope.walk("p", ["A", "B"], root)
    assert len(result.sources) == expected
    assert len(result.edges) == expected - 1
    assert [link.source for link in result.unresolved] == [expected - 1]


async def test_truncated_body_is_not_selectable(
    fixture: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.rag.graph_references._MAX_TEXT", 3)
    root = scope.catalog(Mock(), ["A", "B"])[0]
    result = await scope.walk("p", ["A", "B"], root)
    assert result.truncated
    assert len(result.sources) == 1
    assert len(result.sources[0].text) == 3
    assert result.sources[0].source_id is None
