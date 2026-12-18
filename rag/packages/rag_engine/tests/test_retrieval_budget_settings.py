"""生成の原文予算は回答のモデルの入力の上限の 1/2 (#5813)。context の親の数の上限は持たない (#5816)。"""

import unittest
from typing import Any, Never
from unittest.mock import patch

from rag_engine.config import get_settings
from rag_engine.generation import answering
from rag_engine.generation.answer_models import AnswerContext

# 既定の回答のモデルの入力の上限（128000 tokens）の 1/2。
DEFAULT_BUDGET = 64000


class RetrievalBudgetSettingsTest(unittest.TestCase):
    def test_defaults_match_the_code_constants(self) -> None:
        settings = get_settings(environ={}, dotenv_path=None)
        self.assertEqual(settings.evidence_budget_chars, DEFAULT_BUDGET)
        self.assertEqual(settings.evidence_budget_chars, settings.answer_max_input_tokens // 2)
        # context の親の数の上限は削除した（#5816。数は top_k だけで決める）。
        self.assertFalse(hasattr(settings, "max_context_records"))
        self.assertFalse(hasattr(answering, "_max_context_records"))

    def test_environment_overrides_each_value(self) -> None:
        settings = get_settings(
            environ={
                "OCI_ENTERPRISE_AI_MAX_INPUT_TOKENS": "96000",
                # 削除したキー。残っていても読まない。
                "RAG_ENGINE_EVIDENCE_BUDGET_CHARS": "72000",
                "RAG_ENGINE_MAX_CONTEXT_RECORDS": "16",
            },
            dotenv_path=None,
        )
        self.assertEqual(settings.evidence_budget_chars, 48000)
        self.assertFalse(hasattr(settings, "max_context_records"))

    def test_grounded_spans_pass_the_budget_to_evidence_selection(self) -> None:
        seen = {}

        def fake_spans(question: str, records: object, **kwargs: object) -> list[dict[str, object]]:
            seen.update(kwargs)
            return []

        with patch.object(answering, "evidence_spans", fake_spans):
            context = AnswerContext(records=[], text="")
            answering._grounded_spans("質問", context, [], None, budget=72000)
            self.assertEqual(seen.get("budget"), 72000)
            seen.clear()
            answering._grounded_spans("質問", context, [], None)
            self.assertNotIn("budget", seen)


class EvidenceBudgetTraceTest(unittest.TestCase):
    """生成に渡した根拠の文字予算を診断に残す (#3776)。設定値・実際に使った値・送った文字数を分ける。"""

    def _trace(self, *, evidence_budget_chars: int | None = None) -> dict[str, Any]:
        from dataclasses import replace

        from rag_engine.dependencies import AnswerDependencies, bind_dependencies
        from rag_engine.generation.answering import synthesize_grounded_answer
        from tests.test_grounded_answer import (
            LIST_TEXT,
            FakeModel,
            audit,
            context,
            draft,
            ids,
            item,
            record,
        )

        def unused(*a: object, **k: object) -> Never:
            raise AssertionError("unexpected I/O")

        ctx = context(record(0, LIST_TEXT, "機能A"))
        eid = ids(ctx)[LIST_TEXT]
        text = "一覧表を選択し、処理を選択します。"
        model = FakeModel([draft(item(eid, text, text))], [audit((0, "supported", "matched", ""))])
        settings = replace(get_settings(environ={}, dotenv_path=None))
        with bind_dependencies(AnswerDependencies(unused, unused, model, unused, unused)):
            response = synthesize_grounded_answer(
                "一覧表の処理は？", ctx, settings, image_prompt_mode="text_only", evidence_budget_chars=evidence_budget_chars
            ).response
        budget = response.generation_trace["evidence_budget"]
        assert isinstance(budget, dict)
        return budget

    def test_configured_budget_and_sent_chars_are_recorded(self) -> None:
        trace = self._trace()
        self.assertEqual(trace["configured_chars"], DEFAULT_BUDGET)
        self.assertEqual(trace["effective_chars"], DEFAULT_BUDGET)
        self.assertEqual(trace["source"], "model_input_limit_half")
        self.assertFalse(trace["effective_exceeds_configured"])
        self.assertGreaterEqual(trace["span_count"], 1)
        # 根拠ブロックは本文に出典情報・書式を足したもの。token の見積もりは文字数を超えない。
        self.assertGreater(trace["evidence_text_chars"], 0)
        self.assertGreater(trace["evidence_block_chars"], trace["evidence_text_chars"])
        self.assertLessEqual(trace["evidence_block_tokens_estimate"], trace["evidence_block_chars"])
        # 数値と区分だけを残す（本文・プロンプトを診断に入れない）。
        self.assertTrue(all(isinstance(value, int | bool | str) for value in trace.values()))

    def test_section_expansion_budget_is_distinguished_from_the_setting(self) -> None:
        trace = self._trace(evidence_budget_chars=60000)
        self.assertEqual((trace["configured_chars"], trace["effective_chars"]), (DEFAULT_BUDGET, DEFAULT_BUDGET))
        self.assertEqual(trace["source"], "model_input_limit_half")
        self.assertEqual(trace["section_read_budget_chars"], 60000)
        self.assertFalse(trace["effective_exceeds_configured"])

    def test_configured_value_from_settings_is_used(self) -> None:
        from dataclasses import replace

        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_input_tokens=144000)
        trace = answering._evidence_budget_trace(settings, None, [])
        self.assertEqual((trace["configured_chars"], trace["effective_chars"], trace["span_count"]), (72000, 72000, 0))
        self.assertEqual(trace["evidence_block_chars"], 0)


def test_rerank_defaults_and_explicit_values() -> None:
    defaults = get_settings(environ={}, dotenv_path=None)
    assert defaults.rerank_min_relevance_score == 0.3
    assert defaults.rerank_min_relevance_fallback_ratio == 0.5
    # rerank の入力の合計上限と融合後の基本候補の上限は削除した（#5443）。
    assert not hasattr(defaults, "rerank_candidate_limit")
    assert not hasattr(defaults, "retrieval_candidate_limit")
    assert get_settings(environ={"RERANK_MIN_RELEVANCE_FALLBACK_RATIO": "0"}, dotenv_path=None).rerank_min_relevance_fallback_ratio == 0.0
    # rerank の後の件数の切りは top_k の 1 回だけで、Top-N の設定は無い（#5165）。
    assert not hasattr(defaults, "rerank_top_n")
    explicit = get_settings(environ={"RERANK_MIN_RELEVANCE_SCORE": "0.4"}, dotenv_path=None)
    assert explicit.rerank_min_relevance_score == 0.4
