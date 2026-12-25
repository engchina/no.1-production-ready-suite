"""以前の版が保存した実行履歴の指紋と、今の計算が一致することを確かめる。"""

from app.rag.graph_run_proof import capture
from app.schemas.graph_search import GraphEdge, GraphEvidence, GraphSearchResult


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
