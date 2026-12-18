"""rerank の点数を候補の選択・並べ替えの主キーにする（#3504）。件数・合成の点数・語の一致は同点の順だけ。"""

from collections.abc import Sequence
from dataclasses import replace

from rag_engine.config import get_settings
from rag_engine.generation import answering as a
from rag_engine.generation.answer_models import AnswerContext, AnswerRecord
from rag_engine.generation.answer_records import _records_by_rerank_ranks
from rag_engine.generation.evidence_merge import merge_evidence
from rag_engine.models.llm import RerankTextRank
from rag_engine.retrieval.context_builder import ContextBuildRequest, ContextBundle, build_chunk_context_bundle
from rag_engine.retrieval.rerank_scores import best_rerank_score, question_rerank_score, rerank_first_key, rerank_score
from tests.record_fixtures import child, parent


def _bundle(children: list[AnswerRecord], parents: list[AnswerRecord], *, top_k: int = 20) -> ContextBundle:
    return build_chunk_context_bundle(
        ContextBuildRequest(
            question="質問",
            ranked_children=children,
            active_records=[*children, *parents],
            top_k=top_k,
            neighbor_child_count=0,
            support_record_limit=0,
            max_anchors_per_parent=2,
            max_chars=100000,
        )
    )


def test_rerank_score_helpers_read_the_ranking_and_the_original_question_scores() -> None:
    scored = child("c", 1, "本文", "a.pdf", "p", 0.8, question_score=0.6)
    plain = child("d", 2, "本文", "a.pdf", "p")
    assert (rerank_score(scored), question_rerank_score(scored)) == (0.8, 0.6)
    assert question_rerank_score(child("e", 3, "本文", "a.pdf", "p", 0.7)) == 0.7  # 検索文が無ければ同じ値
    assert rerank_score(plain) is None and best_rerank_score([plain]) is None
    assert best_rerank_score([plain, scored]) == 0.8
    assert sorted([None, 0.2, 0.9], key=rerank_first_key) == [0.9, 0.2, None]


def test_rerank_metadata_keeps_the_original_question_score() -> None:
    records = [child("a", 1, "A", "a.pdf", "pa"), child("b", 2, "B", "b.pdf", "pb")]
    ranks = [RerankTextRank(1, 0.9, question_relevance_score=0.3), RerankTextRank(0, 0.5)]
    ranked = _records_by_rerank_ranks(records, ranks, get_settings(environ={}, dotenv_path=None, rerank_min_relevance_score=0.0))
    assert [(r.id, r.metadata["rerank"]["relevance_score"], r.metadata["rerank"]["question_relevance_score"]) for r in ranked] == [
        ("b", 0.9, 0.3),
        ("a", 0.5, 0.5),
    ]


def test_every_anchor_within_top_k_reaches_the_context_beyond_twelve_parents() -> None:
    """起点 20 件が 12 を超える親に分かれても、起点の親はすべて文脈に入り、起点の rerank の順に並ぶ（#5816）。

    以前は親の枠（12 件）で切り、rerank 13 位以下の起点の親は文脈から外れていた。数は ``top_k`` だけで決め、
    1 回の生成に入らない分は分割読取で読む。起点の数の加点では並びを変えない（rerank 18・19 位の起点 2 件の親は
    その位置のまま）。
    """
    children, parents = [], []
    for i in range(20):
        score = round(0.95 - i * 0.02, 3)
        if i in (17, 18):
            children.append(child(f"c{i}", i + 1, f"本文{i}", "d.pdf", "pz", score))
        else:
            children.append(child(f"c{i}", i + 1, f"本文{i}", f"d{i}.pdf", f"p{i}", score))
            parents.append(parent(f"p{i}", i + 1, f"本文{i}", f"d{i}.pdf"))
    parents.append(parent("pz", 18, "本文17 本文18", "d.pdf"))

    bundle = _bundle(children, parents)

    assert [r.id for r in bundle.records] == [*(f"p{i}" for i in range(17)), "pz", "p19"]
    # top_k の外の候補は入らない。
    assert [r.id for r in _bundle(children, parents, top_k=14).records] == [f"p{i}" for i in range(14)]


def test_parents_follow_the_best_anchor_in_the_rerank_order() -> None:
    """親の並びは起点の最上位の順位（rerank の後の並び）。起点の数・前後の chunk の数は同点の順だけ。

    rerank の工程の明示の配置（位置を保つ候補など）は rerank の後の並びのまま。rerank が動かなかったときは
    取得の順位。
    """
    children = [
        child("u1", 1, "位置を保つ候補", "u.pdf", "pu"),
        child("s1", 2, "本文", "s.pdf", "ps", 0.6),
        child("s2", 3, "本文", "t.pdf", "pt", 0.5),
        child("s3", 4, "本文", "t.pdf", "pt", 0.4),
        child("u2", 5, "位置を保つ候補", "v.pdf", "pv"),
    ]
    parents = [
        parent(name, i, "本文", source)
        for i, (name, source) in enumerate(zip(["pu", "ps", "pt", "pv"], ["u.pdf", "s.pdf", "t.pdf", "v.pdf"], strict=True), start=1)
    ]
    assert [r.id for r in _bundle(children, parents).records] == ["pu", "ps", "pt", "pv"]


def _context(records: Sequence[AnswerRecord], children: Sequence[AnswerRecord]) -> AnswerContext:
    return a.AnswerContext(records=list(records), text="", ranked_candidates=tuple(children))


def test_crag_merge_cuts_by_rerank_score_not_by_lexical_overlap() -> None:
    """CRAG の併合の満杯時の切りは rerank の点数の順。語の一致の点数は同点の順だけ。"""
    question = "登録の手順"
    previous = [replace(parent(f"p{i}", i, "登録の手順 登録の手順" if i else "別の説明", "a.pdf"), metadata={}) for i in range(2)]
    current = [replace(parent(f"q{i}", 10 + i, "登録の手順", "b.pdf"), metadata={}) for i in range(2)]
    scores = {"p0": 0.95, "p1": 0.2, "q0": 0.5, "q1": None}
    for records in (previous, current):
        for index, record in enumerate(records):
            if scores[record.id] is not None:
                records[index] = replace(record, metadata={"rerank": {"relevance_score": scores[record.id]}})

    merged = merge_evidence(_context(previous, ()), _context(current, ()), question, max_records=1, max_chars=10000)

    # 語の一致の少ない p0（rerank 0.95）を残し、語の一致の多い p1（0.2）・点数の無い q1 を切る。
    assert [r.id for r in merged.records] == ["p0", "q0"]


def test_evidence_items_without_a_tree_are_ordered_by_rerank_score_before_rrf() -> None:
    """根拠の木の無い根拠の一覧は、回答に使った順の次に rerank の点数の順。RRF は同点の順だけ。"""
    from rag_engine.generation.answer_payload import answer_evidence_items

    def record(name: str, rerank: float | None, rrf: float) -> AnswerRecord:
        metadata = {"adb_hybrid": {"rrf_score": rrf}}
        if rerank is not None:
            metadata["rerank"] = {"relevance_score": rerank}
        return replace(parent(name, 1, f"{name} の本文", f"{name}.pdf"), metadata=metadata)

    items = answer_evidence_items([record("high_rrf", 0.2, 0.9), record("high_rerank", 0.9, 0.1), record("unscored", None, 0.95)])
    assert [item["id"] for item in items] == ["high_rerank", "high_rrf", "unscored"]
