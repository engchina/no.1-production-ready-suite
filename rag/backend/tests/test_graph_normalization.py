"""出典が一致する重複だけを代表にまとめ、元の項目と根拠を保持する。"""

from dataclasses import replace

import pytest

from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.rag.graph_search import _id, search_graph
from app.schemas.graph_search import GraphSearchRequest, GraphSearchResult

REF = Evidence("d", "v", "c", "合成甲は合成乙を含む。", (), 1, 1)
NODE = AuthorizedNode(
    "a", "A", "b", 1, None, "型", (REF,), "合成甲", "primary", normalize_mention=True
)
COPY = replace(NODE, item_id=2)
EDGE = AuthorizedEdge("a", "A", "b", 1, None, "関係", (REF,), 2, 3)


def _browse(
    *nodes: AuthorizedNode, edges: tuple[AuthorizedEdge, ...] = (), partial: bool = False
) -> GraphSearchResult:
    return search_graph(AuthorizedGraph(nodes, edges, partial), GraphSearchRequest(mode="browse"))


def test_representative_preserves_both_originals_and_edges_in_either_order() -> None:
    extra = replace(REF, chunk_id="c2", text="合成甲。", row_id=2)
    first = replace(NODE, evidence=(REF, extra))
    second = replace(COPY, evidence=(extra, REF))
    other = replace(NODE, item_id=3, title="合成乙")
    for pair in [(first, second), (second, first)]:
        graph = _browse(*pair, other, edges=(EDGE,))
        assert len(graph.nodes) == 2
        key = _id(first, "n", 1)
        assert graph.edges[0].source == key and graph.edges[0].target == _id(other, "n", 3)
        assert len(next(n for n in graph.nodes if n.id == key).evidence_ids) == 2
        assert {e.chunk_id for e in graph.evidence} == {"c", "c2"}


@pytest.mark.parametrize(
    "other",
    [
        replace(COPY, normalize_mention=False),
        replace(COPY, knowledge_base_id="other"),
        replace(COPY, tenant_id_hash="other"),
        replace(COPY, type_name="別の型"),
        replace(COPY, type_id="another"),
        replace(COPY, title="合成乙"),
        replace(COPY, evidence=(replace(REF, document_id="d2"),)),
        replace(COPY, evidence=(replace(REF, chunk_set_id="v2"),)),
        replace(COPY, evidence=(replace(REF, chunk_pk=2),)),
        replace(COPY, evidence=(REF, replace(REF, chunk_id="c2"))),
    ],
)
def test_different_or_edited_mentions_are_independent(other: AuthorizedNode) -> None:
    assert len(_browse(NODE, other).nodes) == 2


@pytest.mark.parametrize("title,text", [("甲", "甲と甲"), ("甲甲", "甲甲甲"), ("甲", "乙")])
def test_original_must_locate_one_unambiguous_mention(title: str, text: str) -> None:
    node = replace(NODE, title=title, evidence=(replace(REF, text=text),))
    assert len(_browse(node, replace(node, item_id=2)).nodes) == 2


def test_truncated_graph_uses_the_same_representative() -> None:
    """読み切れない全体の表示で得た ID が、少数だけ読む展開・出力でも同じになる（#7171）。"""
    whole, part = _browse(NODE, COPY, partial=True), _browse(NODE, COPY)
    assert whole.partial and [n.id for n in whole.nodes] == [n.id for n in part.nodes]
    assert whole.nodes[0].id == _id(NODE, "n", 1)


def test_distinct_endpoints_and_manual_decisions_take_priority() -> None:
    assert len(_browse(NODE, COPY, edges=(replace(EDGE, target_id=1),)).nodes) == 2
    assert len(_browse(replace(NODE, type_name=None), replace(COPY, type_name=None)).nodes) == 2
    assert len(_browse(NODE, COPY, replace(COPY, item_id=3, normalize_mention=False)).nodes) == 3
    member = replace(
        COPY, item_id=3, title="合成乙", merge_into=_id(NODE, "n", 1), normalize_mention=False
    )
    assert len(_browse(NODE, COPY, member).nodes) == 2
