"""以前の版が保存した実行履歴の指紋と、今の計算が一致することを確かめる。"""

import pytest

from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.rag.graph_run_proof import capture, restore
from app.rag.graph_search import search_graph
from app.schemas.graph_search import GraphEdge, GraphEvidence, GraphSearchRequest, GraphSearchResult


def test_relation_fingerprint_matches_the_one_saved_by_earlier_versions() -> None:
    """関係の項目を廃止しても、以前の履歴の根拠を開ける（#7174・#7184）。

    期待値は、`directed` があった版（#7183 の時点）の `_fingerprints` で計算した。
    """
    result = GraphSearchResult(
        edges=[
            GraphEdge(
                id="e",
                kb_id="kb",
                kb_name="KB",
                build_id="b",
                type_id=None,
                type_name=None,
                evidence_ids=["r"],
                source="n1",
                target="n2",
            )
        ],
        nodes=[],
        evidence=[
            GraphEvidence(
                id="r",
                kb_id="kb",
                build_id="b",
                document_id="d",
                chunk_set_id="s",
                chunk_id="c",
                element_ids=[],
                text="原文",
            )
        ],
        strategy="browse",
        partial=False,
        truncated=False,
    )
    proof = capture(result)
    assert proof and proof["items"] == {
        "e": "a018f7864f660b4c04d24ed684f1023c4df8b0024fcef25c579cd7e414b8ad80"
    }


def _shared(*keys: str) -> AuthorizedGraph:
    """実体 1 の根拠が `keys` の Graph。実体 2 と関係の根拠は `a` だけ。"""
    refs = {key: Evidence(key, "v", key, f"原文{key}", (), 1, 1) for key in "ab"}
    mine = (refs["a"],)
    return AuthorizedGraph(
        tuple(
            AuthorizedNode("kb", "KB", "b", number, None, None, found, "名前", "primary")
            for number, found in ((1, tuple(refs[key] for key in keys)), (2, mine))
        ),
        (AuthorizedEdge("kb", "KB", "b", 1, None, None, mine, 1, 2),),
        False,
    )


def test_evidence_that_became_readable_later_does_not_close_the_history() -> None:
    """外したファイルを戻した後や、全部読める管理者でも、検索したときの根拠で開ける（D-7225）。"""
    request = GraphSearchRequest(profile_id="p", mode="browse")
    proof = capture(search_graph(_shared("a"), request))
    assert proof
    result = restore(_shared("a", "b"), proof)
    assert {ref.document_id for ref in result.evidence} == {"a"}
    assert len(result.nodes) == 2 and len(result.edges) == 1
    # 検索したときの根拠を今は読めないときと、以前の版の記録は、今までどおり開かない。
    both = capture(search_graph(_shared("a", "b"), request))
    assert both and restore(_shared("a", "b"), both)
    for raw, graph in ((both, _shared("a")), ({**proof, "evidence": None}, _shared("a", "b"))):
        with pytest.raises(KeyError):
            restore(graph, raw)
