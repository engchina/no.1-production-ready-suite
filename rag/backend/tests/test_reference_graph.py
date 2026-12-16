"""検索範囲の原文だけを使う参照経路の回帰テスト（#6490）。"""

from typing import Any

import pytest

from app.rag.answer_engine import _SearchState
from app.rag.cross_references import ReferenceTarget
from app.rag.reference_graph import (
    MAX_DECLARATIONS,
    bind_declarations,
    paragraph_rows,
    paragraph_targets,
    previous,
    walk_references,
)
from app.rag.saved_evidence import visible_reference_paths
from app.schemas.search import RetrievedChunk, SearchRequest
from tests.test_cross_references import ReferenceOracle, _engine
from tests.test_reference_expansion_plan import chunk, target


class GraphOracle(ReferenceOracle):
    current = True

    async def retrieval_alias_declarations(self, *args: Any, **kwargs: Any) -> list[RetrievedChunk]:
        return []

    async def graph_sources_current(self, scope: Any, rows: list[RetrievedChunk]) -> bool:
        assert [r.chunk_id for r in rows] == ["a", "b", "c"]
        return self.current


@pytest.mark.parametrize("current", [True, False])
async def test_two_hops_and_version_check(current: bool) -> None:
    root = chunk("a", "第1章", [target(2)])
    mid = chunk("b", "第2章", [target(3)])
    last = chunk("c", "第3章", [target(4)])
    oracle = GraphOracle([root], [mid, last, chunk("d", "第4章")])
    oracle.current = current
    state = _SearchState(chunks={"a": root})
    rows = await _engine(oracle, rag_graph_search_enabled=True)._graph_expansion(
        SearchRequest(query="合成の質問"), state, root
    )
    assert state.reference_read_targets == 2
    if current:
        assert [r.chunk_id for r in rows] == ["b", "c"]
        graph: Any = state.chunks["a"].metadata["reference_graph"]
        assert graph["edges"][1]["source"] == "b"
    else:
        assert not rows and state.chunks == {"a": root}
        assert not state.graph_sources


async def test_cycle_and_limits() -> None:
    root, child = chunk("a", "A"), chunk("b", "B")

    async def links(row: RetrievedChunk) -> list[ReferenceTarget]:
        return [target(2)] if row == root else [target(1), target(3)]

    async def read(row: RetrievedChunk, link: ReferenceTarget) -> list[RetrievedChunk]:
        return {"1": [root], "2": [child]}.get(link.key, [])

    full = await walk_references(root, links, read, lambda: False, 3, 100)
    assert full.rows == [child] and full.duplicates == 1
    assert full.unresolved == [{"source": "b", "label": "第3章"}]
    limited = await walk_references(root, links, read, lambda: False, 1, 100)
    assert limited.stopped and limited.reads == 1
    expired = await walk_references(root, links, read, lambda: True, 3, 100)
    assert expired.stopped and expired.reads == 0
    small = await walk_references(root, links, read, lambda: False, 3, 1)
    assert small.stopped and not small.rows


def test_paragraph_order_fragments_and_ambiguity() -> None:
    first, second = chunk("a", "A"), chunk("b", "A")
    second.text = "前項を参照する。"
    assert previous(second) is None
    for n, row in enumerate([first, second], 1):
        row.metadata.update(
            xml_tree_parent_label="A", xml_tree_paragraph_num=str(n), element_ids=[str(n)]
        )
    prior = previous(second)
    assert prior
    fragment = first.model_copy(update={"chunk_id": "a2"})
    assert paragraph_rows(second, prior, [first, fragment, second]) == [first, fragment]
    assert not paragraph_rows(second, prior, [second, first])
    fragment.metadata = {**first.metadata, "element_ids": ["other"]}
    assert not paragraph_rows(second, prior, [first, fragment, second])
    first.metadata["chunk_set_id"] = "old"
    assert not paragraph_rows(second, prior, [first, second])


def test_multiple_paragraphs_and_local_alias() -> None:
    root = chunk("a", "A")
    root.text = "第三条第一項及び第三条第二項の規定による。"
    link = ReferenceTarget("第三条第一項", "article", "3")
    assert {r.label for r in paragraph_targets(root, [link])} == {"第三条第一項", "第三条第二項"}
    root.text = "甲第三条第一項"
    a, b = chunk("b", "B"), chunk("c", "C")
    a.text = "文書A（以下「甲」という。）"
    b.text = "文書B（以下「甲」という。）"
    assert bind_declarations(root, [link], [a, b])[0].document_title is None
    b.metadata["content_kind"] = "document_summary"
    assert bind_declarations(root, [link], [a, b])[0].document_title == "文書A"
    assert bind_declarations(root, [link], [a] * MAX_DECLARATIONS + [b])[0].document_title is None
    b.metadata.pop("content_kind")
    b.metadata["chunk_set_id"] = "old"
    assert bind_declarations(root, [link], [a, b])[0].document_title == "文書A"


def test_hidden_or_stale_intermediate_hides_descendants() -> None:
    root, mid, last = chunk("a", "A"), chunk("b", "B"), chunk("c", "C")
    root.metadata["reference_graph"] = {
        "edges": [
            {"source": "a", "target": "b", "label": "B"},
            {"source": "b", "target": "c", "label": "C"},
            None,
        ],
        "unresolved": [{"source": "b", "label": "D"}],
    }
    graph: Any = visible_reference_paths([root, mid, last])[0].metadata["reference_graph"]
    assert len(graph["edges"]) == 2
    assert "reference_graph" not in visible_reference_paths([root, last])[0].metadata
    mid.metadata["source_stale"] = True
    assert "reference_graph" not in visible_reference_paths([root, mid, last])[0].metadata


async def test_unverified_paragraph_preserves_ordinary_section_read() -> None:
    link = ReferenceTarget("第3条第2項", "article", "3", section_path="第3条")
    root = chunk("a", "第1条", [link])
    section = chunk("b", "第3条")
    assert bind_declarations(root, [link], [section] * 65) == [link]
    oracle = GraphOracle([root], [section])
    engine = _engine(oracle, rag_graph_search_enabled=True)
    state = _SearchState(chunks={"a": root}, graph_sources={"a"})
    result = await engine._reference_expansion(
        SearchRequest(query="合成の質問"), state, [root], existing={"a"}
    )
    assert [row.chunk_id for row in result["a"]] == ["b"]
