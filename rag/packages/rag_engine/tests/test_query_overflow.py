"""検索超限の要求 ID・実行事実・共有予算を守る回帰。"""

from collections.abc import Callable
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest

from rag_engine.generation.answer_models import AnswerContext
from rag_engine.retrieval.extra_retrieval import ExtraRetrievalBudget
from rag_engine.retrieval.query_overflow import OverflowSearch, search_overflow_requests
from rag_engine.retrieval.request_coverage import CoverageBudget, CoverageUsage, RequestTarget
from rag_engine.retrieval.text_search_tokenizer import TextSearchTokenizationResult


def _tokens(text: str) -> TextSearchTokenizationResult:
    return TextSearchTokenizationResult(tokens=(text,), oracle_text_query="{語}", truncated_count=int(text == "原質問"))


def _target(key: str, query: str) -> RequestTarget:
    return RequestTarget(id=key, text=query, kind="request", terms=())


def _run(
    targets: list[RequestTarget],
    *,
    retrieve: Callable[[str, int], SimpleNamespace] | None = None,
    maximum: int = 8,
    usage: CoverageUsage | None = None,
    deadline: float = 10,
    clock: Callable[[], float] = lambda: 0,
    tokenize: Callable[[str], TextSearchTokenizationResult] = _tokens,
) -> tuple[list[OverflowSearch], dict[str, Any], ExtraRetrievalBudget, CoverageUsage]:
    budget = ExtraRetrievalBudget(maximum)
    used = usage or CoverageUsage()
    with patch("rag_engine.retrieval.query_overflow.coverage_targets", return_value=targets):
        results, trace = search_overflow_requests(
            "原質問",
            tokenize=tokenize,
            retrieve=retrieve or (lambda text, top_k: SimpleNamespace(records=[text])),
            extra_budget=budget,
            coverage_budget=CoverageBudget(deadline_seconds=deadline),
            usage=used,
            clock=clock,
        )
    return results, trace, budget, used


def test_same_query_different_request_ids_reuses_result_and_budget() -> None:
    calls = []

    def retrieve(query: str, top_k: int) -> SimpleNamespace:
        calls.append(query)
        return SimpleNamespace(records=["候補"])

    results, trace, budget, usage = _run([_target("Q1", "条件A 要求A"), _target("Q2", "条件A 要求A")], retrieve=retrieve)
    assert calls == ["条件A 要求A"]
    assert [result.request_id for result in results] == ["Q1", "Q2"]
    assert [row["status"] for row in trace["requests"]] == ["candidate_found", "reused"]
    assert budget.remaining == 7
    assert usage.queries == 1
    assert all(row["answerability"] == "unassessed" for row in trace["requests"])


def test_shared_budget_and_previously_searched_query_remain_visible() -> None:
    _, trace, budget, used = _run(
        [_target("Q1", "既検索"), _target("Q2", "新検索"), _target("Q3", "未検索")],
        maximum=1,
        usage=CoverageUsage(searched_queries=["既検索"]),
    )
    assert [row["status"] for row in trace["requests"]] == ["already_searched", "candidate_found", "unsearched_budget"]
    assert budget.used == {"query_overflow": 1}
    assert used.searched_queries == ["既検索", "新検索"]


def test_failures_empty_results_and_deadline_are_distinct() -> None:
    times = iter([0, 0, 0, 11, 11, 11])

    def retrieve(query: str, top_k: int) -> SimpleNamespace:
        if query == "失敗":
            raise RuntimeError("秘密の詳細")
        return SimpleNamespace(records=[])

    _, trace, budget, usage = _run(
        [_target("Q1", "失敗"), _target("Q2", "空"), _target("Q3", "期限")], retrieve=retrieve, clock=lambda: next(times)
    )
    assert [row["status"] for row in trace["requests"]] == ["failed", "no_candidates", "unsearched_deadline"]
    assert budget.used == {"query_overflow": 2}
    assert usage.elapsed_seconds == 11
    assert "秘密" not in str(trace)


def test_protected_overflow_does_not_silently_recombine_conditions() -> None:
    def tokenize(text: str) -> TextSearchTokenizationResult:
        return replace(_tokens(text), omitted_protected_tokens=("ID-999",))

    results, trace, budget, _ = _run([_target("Q1", "条件と要求")], tokenize=tokenize)
    assert not results
    assert trace["requests"][0]["status"] == "unsearched_query_overflow"
    assert trace["requests"][0]["omitted_protected_tokens"] == ["ID-999"]
    assert budget.remaining == 8


def test_no_overflow_does_not_run_extra_search() -> None:
    results, trace, budget, _ = _run([_target("Q1", "対象")], tokenize=lambda text: replace(_tokens(text), truncated_count=0))
    assert not results
    assert trace["triggered"] is False
    assert not trace["requests"]
    assert budget.remaining == 8


def test_original_request_and_shared_preamble_are_used_without_model() -> None:
    question = "対象は ID-123、版は v2.3 です。\n(1) 接続の手順を教えてください。\n(2) 設定の確認方法を教えてください。"
    queries: list[str] = []

    def retrieve(text: str, top_k: int) -> SimpleNamespace:
        queries.append(text)
        return SimpleNamespace(records=[])

    def tokenize(text: str) -> TextSearchTokenizationResult:
        return TextSearchTokenizationResult(tokens=("語",), oracle_text_query="{語}", truncated_count=int(text == question))

    results, trace = search_overflow_requests(
        question,
        tokenize=tokenize,
        retrieve=retrieve,
        extra_budget=ExtraRetrievalBudget(8),
        coverage_budget=CoverageBudget(),
        usage=CoverageUsage(),
    )
    assert len(results) == 1
    assert [result.request_id for result in results] == ["Q1"]
    assert queries == [question]
    assert all("ID-123" in query and "v2.3" in query for query in queries)
    assert trace["llm_calls"] == 0


def _uid(name: str) -> SimpleNamespace:
    return SimpleNamespace(chunk_uid=f"run:{name}")


def test_each_request_search_is_cut_to_its_share_of_the_chunk_limit() -> None:
    """要求ごとの検索の top_k は、足す根拠の上限を要求の数で割った件数（切り上げ）と残りの小さい方（#5173）。"""
    cuts = []

    def retrieve(query: str, top_k: int) -> SimpleNamespace:
        cuts.append((query, top_k))
        return SimpleNamespace(records=[_uid(f"{query}-{n}") for n in range(top_k)])

    targets = [_target("Q1", "要求A"), _target("Q2", "要求B"), _target("Q3", "要求C")]
    budget = ExtraRetrievalBudget(8)
    usage = CoverageUsage()
    with patch("rag_engine.retrieval.query_overflow.coverage_targets", return_value=targets):
        results, trace = search_overflow_requests(
            "原質問",
            tokenize=_tokens,
            retrieve=retrieve,
            extra_budget=budget,
            coverage_budget=CoverageBudget(max_chunks=4),
            usage=usage,
        )
    # 4 件を 3 要求で割って 2 件ずつ。3 つ目は残りの 0 件で検索しない。
    assert cuts == [("要求A", 2), ("要求B", 2)]
    assert [row["status"] for row in trace["requests"]] == ["candidate_found", "candidate_found", "unsearched_evidence_budget"]
    assert [row["top_k"] for row in trace["requests"][:2]] == [2, 2]
    assert usage.chunks == 4 and len(results) == 2


def test_candidates_already_in_the_main_evidence_do_not_use_the_chunk_limit() -> None:
    """主の検索の根拠にある候補は新しい根拠に数えない（合わせるときは印だけ。#5173）。"""

    def retrieve(query: str, top_k: int) -> SimpleNamespace:
        return SimpleNamespace(records=[_uid("old"), _uid(f"{query}-new")][:top_k])

    usage = CoverageUsage()
    with patch("rag_engine.retrieval.query_overflow.coverage_targets", return_value=[_target("Q1", "要求A"), _target("Q2", "要求B")]):
        _results, trace = search_overflow_requests(
            "原質問",
            tokenize=_tokens,
            retrieve=retrieve,
            extra_budget=ExtraRetrievalBudget(8),
            coverage_budget=CoverageBudget(max_chunks=2),
            usage=usage,
            existing_keys={"run:old"},
        )
    assert [row["new_candidates"] for row in trace["requests"]] == [0, 0]
    assert [row["top_k"] for row in trace["requests"]] == [1, 1]
    assert usage.chunks == 0


def test_answer_flow_does_not_search_multiline_question_again(monkeypatch: pytest.MonkeyPatch) -> None:
    """改行を含む質問も主検索の文と同じ key になり、要求別補完で同じ質問を検索し直さない（#5160）。

    主検索の文は改行を空白にした形で、要求別補完の key（``normalize_text_search_text``）も改行を空白として比べる。
    """
    from rag_engine.config import get_settings
    from rag_engine.generation import answering as a
    from tests.test_answer_generation import _chunk_run_stub
    from tests.test_request_coverage import context, parent

    question = "対象は ID-123 です。\n(1) 接続の手順を教えてください。\n\t(2) 設定の確認方法を教えてください。"
    calls = []

    def search(text: str, *args: object, **kwargs: object) -> AnswerContext:
        calls.append((text, kwargs))
        return context(parent("old", "既存の根拠"))

    monkeypatch.setattr(a, "load_latest_or_source_chunk_run", lambda *a, **k: _chunk_run_stub())
    monkeypatch.setattr(a, "check_adb_hybrid_search_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        a,
        "tokenize_text_search_query_with_trace",
        lambda text, **kwargs: TextSearchTokenizationResult(tokens=("語",), oracle_text_query="{語}", truncated_count=1),
    )
    monkeypatch.setattr(a, "build_adb_hybrid_answer_context", search)
    result = a.answer_question_result(
        question,
        "abcdef",
        ["docling"],
        replace(get_settings(environ={}, dotenv_path=None), extra_retrieval_max_queries=1),
        chunk_top_k=20,
        generate_answer=False,
    )
    assert [kwargs["retrieval_queries"] for _, kwargs in calls] == [
        ("対象は ID-123 です。 (1) 接続の手順を教えてください。 (2) 設定の確認方法を教えてください。",)
    ]
    trace = result.generation_trace["query_overflow"]
    assert trace["triggered"] is True
    assert [row["status"] for row in trace["requests"]] == ["already_searched"]
    assert trace["budget"]["used"] == {}


def test_failed_queries_are_not_executed_again_for_another_request() -> None:
    calls = []

    def retrieve(query: str, top_k: int) -> SimpleNamespace:
        calls.append(query)
        raise RuntimeError("詳細は公開しない")

    _, trace, budget, _ = _run([_target("Q1", "同じ検索"), _target("Q2", "同じ検索")], retrieve=retrieve)
    assert calls == ["同じ検索"]
    assert [row["status"] for row in trace["requests"]] == ["failed", "reused_failed"]
    assert budget.remaining == 7


def test_original_query_only_is_not_implicitly_expanded() -> None:
    def tokenize(text: str) -> TextSearchTokenizationResult:
        raise AssertionError("呼び出さない")

    results, trace = search_overflow_requests(
        "原質問",
        tokenize=tokenize,
        retrieve=lambda _query, _top_k: None,
        extra_budget=ExtraRetrievalBudget(8),
        coverage_budget=CoverageBudget(),
        usage=CoverageUsage(),
        allow_split=False,
    )
    assert results == []
    assert trace["skipped"] == "original_query_only"


def test_exhausted_evidence_budget_does_not_spend_queries() -> None:
    results, trace, budget, _ = _run([_target("Q1", "新検索")], usage=CoverageUsage(chunks=4))
    assert not results
    assert trace["requests"][0]["status"] == "unsearched_evidence_budget"
    assert budget.remaining == 8


def test_alias_expansion_overflow_can_search_the_unexpanded_original_request() -> None:
    queries: list[str] = []

    def retrieve(text: str, top_k: int) -> SimpleNamespace:
        queries.append(text)
        return SimpleNamespace(records=["根拠"])

    with patch("rag_engine.retrieval.query_overflow.coverage_targets", return_value=[_target("Q1", "元の要求")]):
        results, trace = search_overflow_requests(
            "元の要求",
            tokenize=lambda text: replace(_tokens(text), truncated_count=0),
            retrieve=retrieve,
            extra_budget=ExtraRetrievalBudget(8),
            coverage_budget=CoverageBudget(),
            usage=CoverageUsage(),
            searched_queries=["元の要求 大量の登録別名"],
            initial_query_overflowed=True,
        )
    assert queries == ["元の要求"]
    assert results[0].request_id == "Q1"
    assert trace["initial_query_overflowed"] is True
