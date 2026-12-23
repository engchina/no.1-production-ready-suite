"""全文検索の語の優先と、実際に使った式の記録を確かめる。"""

import unittest
from dataclasses import replace
from typing import TypedDict, Unpack
from unittest.mock import patch

from rag_engine.config import Settings, get_settings
from rag_engine.generation.answering import (
    _text_search_details,
    build_adb_hybrid_answer_context,
    build_question_text_search_info,
)
from rag_engine.retrieval.priority_terms import extract_priority_terms
from rag_engine.retrieval.text_search_tokenizer import TextSearchTokenizerConfig, tokenize_text_search_query_with_trace


class _Overrides(TypedDict, total=False):
    retrieval_query_keywords: dict[str, tuple[str, ...]]
    text_search_max_tokens: int


class TextSearchTraceTests(unittest.TestCase):
    def settings(self, **kwargs: Unpack[_Overrides]) -> Settings:
        return replace(get_settings(), hybrid_search_backend="oracle_separate_sql", **kwargs)

    def test_matched_priority_terms_report_retained_and_truncated(self) -> None:
        result = tokenize_text_search_query_with_trace(
            "契約区分 出庫伝票",
            priority_terms=["契約区分", "出庫伝票", "未出現"],
            config=TextSearchTokenizerConfig(),
            max_tokens=1,
        )
        self.assertEqual(result.matched_priority_terms, ("出庫伝票", "契約区分"))
        self.assertEqual(result.selected_priority_terms, ("出庫伝票",))
        self.assertEqual(result.truncated_priority_terms, ("契約区分",))

    def test_query_trace_records_actual_expression_and_protected_omissions(self) -> None:
        question = " ".join(f"ID-{index:03}" for index in range(30))
        info = build_question_text_search_info(question, self.settings())
        trace = info.tokenization_traces[0]
        self.assertEqual(trace["oracle_text_query"], info.oracle_text_query)
        self.assertEqual(trace["oracle_text_query_chars"], len(info.oracle_text_query))
        self.assertTrue(trace["omitted_protected_tokens"])
        self.assertEqual(trace["tokens"], list(info.tokens))
        self.assertLessEqual(len(info.tokens), 24)

    def test_text_search_limits_come_from_settings_and_terms_weigh_one(self) -> None:
        # 語と式の文字数の上限は設定の値を使う。足した用語・同義語は優先して残し、重みは 1（#5157）。
        question = "合成登録語の値と合成用語甲の値を比べる手順の概要と前提条件"
        settings = self.settings(
            retrieval_query_keywords={question: ("合成登録語", "合成用語甲")},
            text_search_max_tokens=2,
        )
        trace = build_question_text_search_info(question, settings).tokenization_traces[0]
        self.assertEqual(trace["max_tokens"], 2)
        self.assertEqual(dict(zip(trace["tokens"], trace["weights"], strict=True)), {"合成登録語": 1.0, "合成用語甲": 1.0})
        self.assertCountEqual(trace["matched_priority_terms"], ["合成登録語", "合成用語甲"])
        self.assertNotIn("*", trace["oracle_text_query"])

        wide = replace(settings, text_search_max_tokens=100)
        long = build_question_text_search_info(question, wide)
        short = build_question_text_search_info(question, replace(wide, text_search_max_query_chars=100))
        self.assertGreater(len(long.tokens), 2)
        self.assertGreater(len(long.oracle_text_query), 100)
        self.assertLessEqual(len(short.oracle_text_query), 100)
        self.assertTrue(short.tokenization_traces[0]["character_limit_tokens"])

    def test_pinned_context_never_resolves_latest(self) -> None:
        from rag_engine.adapters.oracle.store import AdbHybridSearchUnavailable

        with (
            patch("rag_engine.generation.answering.load_chunk_run_by_id", return_value=None) as direct,
            patch("rag_engine.generation.answering.load_latest_or_source_chunk_run", side_effect=AssertionError("latest read")),
            self.assertRaises(AdbHybridSearchUnavailable),
        ):
            build_adb_hybrid_answer_context("q", "source", ("docling",), self.settings(), top_k=20, pinned_chunk_run_id="abcdef")
        direct.assert_called_once()


def test_priority_terms_prefer_longest_and_use_ascii_boundaries() -> None:
    terms = ["割引", "数量割引額", "DiscQtyRule"]

    assert extract_priority_terms("キャンペーン設定 DiscQtyRule 03 数量割引額", terms) == ["DiscQtyRule", "数量割引額"]
    assert extract_priority_terms("xxDiscQtyRuleyy", terms) == []


def test_native_text_input_does_not_tokenize() -> None:
    settings = replace(get_settings(), hybrid_search_backend="oracle_hybrid_index")
    with (
        patch("rag_engine.generation.answering.tokenizer_fingerprint", side_effect=AssertionError("Sudachi呼出し禁止")),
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
