"""登録語の補完制御、実作用 trace、対照評価の回帰テスト。"""

import json
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any, TypedDict, Unpack
from unittest.mock import patch

from rag_engine.config import Settings, get_settings
from rag_engine.evaluation.domain_keyword_eval import run_keyword_comparison, score_context, summarize_pairs
from rag_engine.evaluation.rag_eval import RagEvalCase
from rag_engine.generation.answering import (
    AnswerContext,
    _text_search_details,
    build_adb_hybrid_answer_context,
    build_question_text_search_info,
)
from rag_engine.knowledge.domain_keywords import save_domain_keywords
from rag_engine.retrieval.context_builder import ContextChildEvidence, ContextParentEvidence
from rag_engine.retrieval.text_search_tokenizer import TextSearchTokenizerConfig, tokenize_text_search_query_with_trace


class _Overrides(TypedDict, total=False):
    domain_keywords_override: tuple[str, ...]
    retrieval_query_keywords: dict[str, tuple[str, ...]]
    text_search_max_tokens: int
    output_dir: Path


class DomainKeywordImpactTests(unittest.TestCase):
    def settings(self, **kwargs: Unpack[_Overrides]) -> Settings:
        return replace(get_settings(), hybrid_search_backend="oracle_separate_sql", **kwargs)

    def test_registered_keywords_are_never_added_by_partial_match(self) -> None:
        # 質問の語と部分的に重なるだけの登録キーワードは検索文に加えない。この機能と設定は廃止した (#557)。
        info = build_question_text_search_info("登録語の前半", self.settings(domain_keywords_override=("登録語の前半と後半",)))
        self.assertNotIn("登録語の前半と後半", str(info.tokenization_traces))
        settings = get_settings(environ={"DOMAIN_KEYWORD_EXPANSION_ENABLED": "true"}, dotenv_path=None)
        self.assertFalse(hasattr(settings, "domain_keyword_expansion_enabled"))

    def test_matched_keywords_report_retained_and_truncated(self) -> None:
        result = tokenize_text_search_query_with_trace(
            "契約区分 出庫伝票",
            domain_keywords=["契約区分", "出庫伝票", "未出現"],
            config=TextSearchTokenizerConfig(),
            max_tokens=1,
        )
        self.assertEqual(result.matched_domain_keywords, ("出庫伝票", "契約区分"))
        self.assertEqual(result.selected_domain_keywords, ("出庫伝票",))
        self.assertEqual(result.truncated_domain_keywords, ("契約区分",))

    def test_empty_override_never_reads_live_dictionary(self) -> None:
        with patch("rag_engine.generation.answering.load_domain_keywords", side_effect=AssertionError("live read")):
            info = build_question_text_search_info("出庫伝票", self.settings(domain_keywords_override=()))
        self.assertFalse(info.error)
        self.assertEqual(info.tokenization_traces[0]["matched_domain_keywords"], [])

    def test_query_trace_records_actual_expression_and_protected_omissions(self) -> None:
        question = " ".join(f"ID-{index:03}" for index in range(30))
        info = build_question_text_search_info(question, self.settings(domain_keywords_override=()))
        trace = info.tokenization_traces[0]
        self.assertEqual(trace["oracle_text_query"], info.oracle_text_query)
        self.assertEqual(trace["oracle_text_query_chars"], len(info.oracle_text_query))
        self.assertTrue(trace["omitted_protected_tokens"])
        self.assertEqual(trace["tokens"], list(info.tokens))
        self.assertLessEqual(len(info.tokens), 24)

    def test_text_search_limits_come_from_settings_and_keywords_weigh_one(self) -> None:
        # 語と式の文字数の上限は設定の値を使う。ドメインキーワードと用語集の語は優先して残し、重みは 1（#5157）。
        question = "合成登録語の値と合成用語甲の値を比べる手順の概要と前提条件"
        settings = self.settings(
            domain_keywords_override=("合成登録語",),
            retrieval_query_keywords={question: ("合成用語甲",)},
            text_search_max_tokens=2,
        )
        trace = build_question_text_search_info(question, settings).tokenization_traces[0]
        self.assertEqual(trace["max_tokens"], 2)
        self.assertEqual(dict(zip(trace["tokens"], trace["weights"], strict=True)), {"合成登録語": 1.0, "合成用語甲": 1.0})
        self.assertCountEqual(trace["matched_domain_keywords"], ["合成登録語", "合成用語甲"])
        self.assertNotIn("*", trace["oracle_text_query"])

        wide = replace(settings, text_search_max_tokens=100)
        long = build_question_text_search_info(question, wide)
        short = build_question_text_search_info(question, replace(wide, text_search_max_query_chars=100))
        self.assertGreater(len(long.tokens), 2)
        self.assertGreater(len(long.oracle_text_query), 100)
        self.assertLessEqual(len(short.oracle_text_query), 100)
        self.assertTrue(short.tokenization_traces[0]["character_limit_tokens"])

    def test_metrics_use_actual_anchor_rank_and_ignore_neighbors(self) -> None:
        children = [
            ContextChildEvidence(role="retrieved_anchor", reason="", retrieval_rank=3, record=SimpleNamespace(chunk_id="hit")),
            ContextChildEvidence(role="neighbor_context", reason="", retrieval_rank=None, record=SimpleNamespace(chunk_id="neighbor")),
            ContextChildEvidence(role="retrieved_anchor", reason="", retrieval_rank=1, record=SimpleNamespace(chunk_id="miss")),
        ]
        context = AnswerContext(
            records=[],
            text="",
            evidence_tree=(ContextParentEvidence(record=None, role="synthesis_parent", reason="", children=tuple(children)),),
        )
        case = RagEvalCase("case", "question", expected_child_ids=("hit", "neighbor"))
        scores = score_context(case, context, 3)
        self.assertEqual(scores["recall_at_k"], 0.5)
        self.assertEqual(scores["reciprocal_rank"], 1 / 3)
        self.assertEqual(score_context(case, context, 2)["recall_at_k"], 0)
        self.assertIsNone(score_context(RagEvalCase("x", "q"), context, 3)["recall_at_k"])

    def test_unjudged_is_not_zero_and_regressions_are_reported(self) -> None:
        results: list[dict[str, Any]] = [
            {
                "case_id": "x",
                "without_keywords": {"recall_at_k": 1, "answer_correct": True},
                "with_keywords": {"recall_at_k": 0, "answer_correct": None},
            }
        ]
        summary = summarize_pairs(results)
        self.assertEqual(summary["recall_at_k"]["regressions"], ["x"])
        self.assertIsNone(summary["answer_correct"]["delta"])
        results[0]["with_keywords"]["answer_correct"] = False
        self.assertEqual(summarize_pairs(results)["answer_correct"]["delta"], -1)
        results[0]["with_keywords"]["answer_correct"] = "false"
        with self.assertRaises(ValueError):
            summarize_pairs(results)

    def test_comparison_pins_dictionary_and_run_without_writes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            save_domain_keywords(root, ["出庫伝票番号"])
            before = (root / "domain_keywords.json").read_bytes()
            dataset = root / "cases.json"
            dataset.write_text(json.dumps({"cases": [{"case_id": "x", "question": "出庫伝票", "reference_answer": "参照"}]}))
            observed = []

            def retrieve(question: str, run: object, engines: object, settings: Settings, **kwargs: object) -> AnswerContext:
                observed.append((settings.domain_keywords_override, kwargs["pinned_chunk_run_id"]))
                return AnswerContext(records=[], text="", status="insufficient")

            with (
                patch("rag_engine.evaluation.domain_keyword_eval.get_settings", return_value=self.settings(output_dir=root)),
                patch(
                    "rag_engine.evaluation.domain_keyword_eval.load_latest_or_source_chunk_run",
                    return_value=SimpleNamespace(chunk_run_id="abcdef"),
                ),
                patch("rag_engine.evaluation.domain_keyword_eval.build_adb_hybrid_answer_context", side_effect=retrieve),
            ):
                report = run_keyword_comparison(dataset, "source")
            json.dumps(report, ensure_ascii=False)
            self.assertEqual(observed, [((), "abcdef"), (("出庫伝票番号",), "abcdef")])
            self.assertEqual(report["results"][0]["reference_answer"], "参照")
            self.assertEqual((root / "domain_keywords.json").read_bytes(), before)
            self.assertIsNone(report["summary"]["answer_correct"]["with_keywords"])

    def test_pinned_context_never_resolves_latest(self) -> None:
        from rag_engine.adapters.oracle.store import AdbHybridSearchUnavailable

        with (
            patch("rag_engine.generation.answering.load_chunk_run_by_id", return_value=None) as direct,
            patch("rag_engine.generation.answering.load_latest_or_source_chunk_run", side_effect=AssertionError("latest read")),
            self.assertRaises(AdbHybridSearchUnavailable),
        ):
            build_adb_hybrid_answer_context("q", "source", ("docling",), self.settings(), top_k=20, pinned_chunk_run_id="abcdef")
        direct.assert_called_once()


def test_native_text_input_does_not_tokenize_or_read_registered_dictionary() -> None:
    settings = replace(get_settings(), hybrid_search_backend="oracle_hybrid_index")
    with (
        patch("rag_engine.generation.answering.tokenizer_fingerprint", side_effect=AssertionError("Sudachi呼出し禁止")),
        patch("rag_engine.generation.answering.load_domain_keywords", side_effect=AssertionError("辞書読出し禁止")),
    ):
        info = build_question_text_search_info("合成の原質問", settings, query_variants=["合成の原質問", "合成の追加文"])
    assert info.tokenizer == "oracle_hybrid_index"
    assert "共通の検索語処理" in info.tokenizer_label
    assert "共通の検索語処理で全文式を作り" in _text_search_details(info)[0]
    assert not info.tokens and not info.oracle_text_query
    assert [row["native_search_text"] for row in info.tokenization_traces] == ["合成の原質問", "合成の追加文"]


def test_native_mode_never_falls_through_to_independent_legacy_schema() -> None:
    import pytest

    from rag_engine.adapters.oracle.native_hybrid import NativeHybridUnavailable
    from rag_engine.adapters.oracle.store import search_adb_hybrid_chunks

    settings = replace(get_settings(), hybrid_search_backend="oracle_hybrid_index")
    with (
        patch("rag_engine.adapters.oracle.store.connect_adb_thin", side_effect=AssertionError("旧schemaへの接続禁止")),
        pytest.raises(NativeHybridUnavailable),
    ):
        search_adb_hybrid_chunks(retrieval_queries=["合成の原質問"], settings=settings)


def test_search_backend_names_describe_execution_path() -> None:
    import pytest

    for backend in ("oracle_hybrid_index", "oracle_separate_sql"):
        settings = get_settings(environ={"RAG_HYBRID_SEARCH_BACKEND": backend}, dotenv_path=None)
        assert settings.hybrid_search_backend == backend
    for old in ("oracle_native", "sudachi"):
        with pytest.raises(ValueError, match="検索方式"):
            get_settings(environ={"RAG_HYBRID_SEARCH_BACKEND": old}, dotenv_path=None)
