"""一覧の寄与を合成順位で厳密に検証する。"""

from typing import Any

import pytest

from rag_engine.retrieval.weighted_rrf import RankedList, RrfWeights, fuse_rankings, source_weights


def test_defaults_use_one_pass_with_a_shared_additional_budget() -> None:
    weights = RrfWeights()
    sources = source_weights(["原質問", "追加 A", "追加 B", "追加 A", "原質問"], weights)
    assert sources == pytest.approx({"原質問": 0.7, "追加 A": 0.15, "追加 B": 0.15})
    lists = [RankedList(query, channel, ("a", "b")) for query in sources for channel in ("vector", "keyword")]
    result = fuse_rankings(lists, sources, weights, k=60)
    assert [entry.weight for entry in result.lists] == pytest.approx([0.49, 0.21, 0.105, 0.045, 0.105, 0.045])
    assert result.scores == pytest.approx({"a": 1 / 61, "b": 1 / 62})
    assert sum(c.value for c in result.contributions if c.chunk_id == "a") == pytest.approx(result.scores["a"])


def test_one_additional_expression_exact_weights() -> None:
    w = RrfWeights()
    s = source_weights(["q", "a"], w)
    result = fuse_rankings([RankedList(q, c, ("x",)) for q in s for c in ("vector", "keyword")], s, w, k=60)
    assert [x.weight for x in result.lists] == pytest.approx([0.49, 0.21, 0.21, 0.09])


def test_empty_failure_and_vector_only_do_not_redistribute() -> None:
    w = RrfWeights(vector=3, keyword=1, original=1, additional=1)
    s = source_weights(["q", "extra"], w)
    result = fuse_rankings(
        [
            RankedList("q", "vector", (), status="failed", error="TimeoutError"),
            RankedList("q", "keyword", ()),
            RankedList("extra", "vector", ("a", "a", "b")),
        ],
        s,
        w,
        k=60,
    )
    assert result.scores == pytest.approx({"a": 0.375 / 61, "b": 0.375 / 62})
    assert [x.status for x in result.lists] == ["failed", "empty", "completed"]
    assert len(result.lists) == 3


def test_no_additional_expression_normalizes_original_only() -> None:
    w = RrfWeights(original=0, additional=1)
    assert source_weights([" q ", "q", ""], w) == {"q": 1}


@pytest.mark.parametrize(
    "kwargs",
    [
        {"vector": -1},
        {"vector": 0, "keyword": 0},
        {"original": 0, "additional": 0},
        {"additional": float("nan")},
        {"keyword": float("inf")},
    ],
)
def test_invalid_ratios(kwargs: dict[str, float]) -> None:
    with pytest.raises(ValueError):
        RrfWeights(**kwargs)


def test_trace_details_use_the_same_calculation_and_safe_shared_format() -> None:
    import json

    from rag_engine.retrieval.weighted_rrf import fusion_details

    w = RrfWeights()
    s = source_weights(["q", "a"], w)
    r = fuse_rankings(
        [
            RankedList("q", "vector", ("x",), sources=("原質問",)),
            RankedList("a", "keyword", (), status="failed", error="TimeoutError", sources=("用語・同義語",)),
        ],
        s,
        w,
        k=60,
    )
    details = fusion_details(r, w, s, 60)
    assert isinstance(details["code"], list)
    assert details["code"]
    actual = json.loads(details["code"][0]["text"])
    assert actual["method_ratio"] == [7, 3]
    assert actual["source_ratio"] == [7, 3]
    assert actual["rank_constant"] == 60
    assert actual["lists"][1]["status"] == "failed"
    assert actual["lists"][1]["weight"] == pytest.approx(0.09)
    assert actual["contributions"][0]["contribution"] == r.scores["x"]


def test_single_main_search_shows_the_full_text_query_and_no_source_ratio() -> None:
    """主検索は 1 回: 全文検索の一覧は語を足した文を示し、原質問と追加検索文の比重は出さない（#5159）。"""
    from rag_engine.retrieval.weighted_rrf import fusion_details

    w = RrfWeights()
    s = source_weights(["q"], w)
    r = fuse_rankings(
        [
            RankedList("q", "vector", ("x",), sources=("原質問",)),
            RankedList("q", "keyword", ("y",), sources=("原質問 + 用語・同義語",), text="q 語"),
        ],
        s,
        w,
        k=60,
    )
    details = fusion_details(r, w, s, 60)
    assert isinstance(details["fields"], list)
    assert isinstance(details["lines"], list)
    assert isinstance(details["rrf"], dict)
    labels = [field["label"] for field in details["fields"]]
    assert "原質問と追加検索文の比重" not in labels
    assert "ベクトル検索と全文検索の比重" in labels
    assert "全文検索の文: q 語" in details["lines"][1]
    assert "全文検索の文" not in details["lines"][0]
    assert [entry["text_query"] for entry in details["rrf"]["lists"]] == ["", "q 語"]
    assert r.scores == pytest.approx({"x": 0.7 / 61, "y": 0.3 / 61})


def test_source_ratio_is_shown_when_the_original_and_other_queries_are_fused() -> None:
    from rag_engine.retrieval.weighted_rrf import fusion_details

    w = RrfWeights()
    s = source_weights(["q", "a"], w)
    r = fuse_rankings([RankedList(q, "vector", ("x",)) for q in s], s, w, k=60)
    fields = fusion_details(r, w, s, 60)["fields"]
    assert isinstance(fields, list)
    assert "原質問と追加検索文の比重" in [field["label"] for field in fields]


def test_normalized_duplicates_and_large_finite_ratios() -> None:
    w = RrfWeights(1e308, 1e308, 1e308, 1e308)
    s = source_weights(["Ａ", "a", " B ", "b"], w)
    assert s == {"Ａ": 0.5, "B": 0.5}
    r = fuse_rankings(
        [RankedList("Ａ", "vector", ("x",)), RankedList("a", "vector", ("x",)), RankedList("B", "keyword", ("y",))], s, w, k=60
    )
    assert len(r.lists) == 2
    assert r.scores == pytest.approx({"x": 0.25 / 61, "y": 0.25 / 61})


def test_zero_weight_distinguishes_deduplication_from_candidate_admission() -> None:
    weights = RrfWeights(vector=0, keyword=1)
    sources = source_weights(["q"], weights)
    result = fuse_rankings([RankedList("q", "vector", ("a",)), RankedList("q", "keyword", ("b",))], sources, weights, k=60)
    record = result.diagnostics(weights, sources, 60)
    assert record["raw_count"] == 2
    assert record["unique_count"] == 2
    assert record["candidate_count"] == 1
    assert result.scores == pytest.approx({"b": 1 / 61})


@pytest.mark.parametrize(
    "rankings,sources,weights,expected",
    [
        ([RankedList("q", "hybrid", ("a",), native_scores=(0.01,))], {"q": 1.0}, RrfWeights(), "native_only"),
        (
            [RankedList("q", "hybrid", ("a",), native_scores=(0.01,)), RankedList("extra", "vector", ("b",))],
            {"q": 0.7, "extra": 0.3},
            RrfWeights(),
            "additional_to_native",
        ),
        ([RankedList("q", "vector", ("a",)), RankedList("q", "keyword", ("b",))], {"q": 1.0}, RrfWeights(), "outer_rrf"),
        ([RankedList("q", "hybrid", ("a",))], {"q": 1.0}, RrfWeights(), "outer_rrf"),
        ([RankedList("q", "hybrid", ())], {"q": 1.0}, RrfWeights(), "empty"),
        ([RankedList("q", "hybrid", (), status="failed")], {"q": 1.0}, RrfWeights(), "empty"),
        (
            [RankedList("q", "hybrid", ("a",), native_scores=(0.01,)), RankedList("extra", "vector", ("b",))],
            {"q": 1.0, "extra": 0.0},
            RrfWeights(),
            "native_only",
        ),
    ],
)
def test_fusion_execution_is_based_on_real_contributions(
    rankings: list[RankedList], sources: dict[str, float], weights: RrfWeights, expected: str
) -> None:
    result = fuse_rankings(rankings, sources, weights, k=60)
    original_scores = dict(result.scores)
    assert result.execution(sources) == expected
    assert result.diagnostics(weights, sources, 60)["fusion_execution"] == expected
    assert result.scores == original_scores

    import json

    from rag_engine.retrieval.weighted_rrf import fusion_details

    diagnostics = result.diagnostics(weights, sources, 60)
    details = fusion_details(result, weights, sources, 60)
    assert isinstance(details["fields"], list)
    assert isinstance(details["code"], list)
    assert isinstance(details["lines"], list)
    fields = {field["label"]: field["value"] for field in details["fields"]}
    if expected == "native_only":
        assert "引き継いだ検索結果" in fields and "結果" not in fields
        assert "この段で追加の統合は行っていません" in fields["指標"]
        assert details["code"][0]["label"] == "原質問の検索から引き継いだ融合記録"
        assert any("引き継いだ融合スコア" in line and "引継元の一覧内順位" in line for line in details["lines"])
    else:
        assert "結果" in fields and "引き継いだ検索結果" not in fields
        assert details["code"][0]["label"] == "RRF の計算記録"
    assert json.loads(details["code"][0]["text"]) == diagnostics
    assert details["rrf"] == diagnostics
    assert result.scores == original_scores


def test_explicit_competition_ranks_survive_outer_fusion_and_duplicate_ids() -> None:
    weights = RrfWeights(vector=1, keyword=1)
    result = fuse_rankings(
        [
            RankedList("q", "keyword", ("a", "b", "a", "c"), ranks=(1, 1, 1, 4)),
        ],
        {"q": 1.0},
        weights,
        k=60,
    )
    assert result.scores == pytest.approx({"a": 0.5 / 61, "b": 0.5 / 61, "c": 0.5 / 64})
    assert [c.rank for c in result.contributions] == [1, 1, 4]


@pytest.mark.parametrize("ranks", [(1,), (0, 1), (-1, 1), (1.5, 2), (True, 2)])
def test_invalid_original_ranks_are_rejected(ranks: tuple[Any, ...]) -> None:
    with pytest.raises(ValueError, match="原順位"):
        RankedList("q", "keyword", ("a", "b"), ranks=ranks)


def _retrieval(method: str) -> dict[str, object]:
    return {
        "method": method,
        "scope_vector_chunks": 12,
        "exact_max_chunks": 50,
        "requested": 5,
        "expected": 5,
        "returned": 4,
        "shortage": True,
    }


@pytest.mark.parametrize(
    ("method", "score_source", "oracle_fusion", "reading"),
    [
        ("exact_scope", "method_ranks", False, "範囲の行を距離順に読む"),
        ("native_index", "oracle_wrrf", True, "原生索引の近似検索"),
    ],
    ids=["exact_scope", "native_index"],
)
def test_hybrid_list_records_the_vector_reading_and_the_real_score_source(
    method: str, score_source: str, oracle_fusion: bool, reading: str
) -> None:
    """混合検索の一覧の寄与の出所とベクトルの読み方を、実際の経路に合わせて記録する（#4198）。"""
    from rag_engine.retrieval.weighted_rrf import fusion_details

    w = RrfWeights()
    s = source_weights(["q"], w)
    ranking = RankedList("q", "hybrid", ("x", "y"), sources=("原質問",), native_scores=(0.02, 0.01), vector_retrieval=_retrieval(method))
    details = fusion_details(fuse_rankings([ranking], s, w, k=60), w, s, 60)

    assert isinstance(details["rrf"], dict)
    assert isinstance(details["lines"], list)
    (entry,) = details["rrf"]["lists"]
    assert entry["score_source"] == score_source
    assert entry["vector_retrieval"] == _retrieval(method)
    assert details["rrf"]["oracle_internal_fusion"] is oracle_fusion
    assert f"ベクトルの読み方: {reading}" in details["lines"][0]
    assert "候補不足" in details["lines"][0]
    assert ("Oracle 内部融合（WRRF）" in details["lines"][0]) is oracle_fusion


def test_ranked_lists_without_native_scores_keep_the_rank_source() -> None:
    w = RrfWeights()
    s = source_weights(["q"], w)
    result = fuse_rankings([RankedList("q", "vector", ("x",), vector_retrieval=_retrieval("exact_scope"))], s, w, k=60)
    diagnostics = result.diagnostics(w, s, 60)
    assert isinstance(diagnostics["lists"], list)
    (entry,) = diagnostics["lists"]
    assert entry["score_source"] == "rank"
    assert diagnostics["oracle_internal_fusion"] is False
