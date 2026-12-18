"""実処理の順序、選択肢との名称一致、中断・再実行・並行実行を検証する。"""

import re
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from typing import Any, TypedDict, Unpack
from unittest.mock import patch

import rag_engine.generation.answering as generation
from rag_engine.config import get_settings
from rag_engine.generation.answer_models import (
    QUESTION_DISPLAY_METADATA_SEPARATOR,
    AnswerContext,
    AnswerQuestionResult,
    QuestionTextSearchInfo,
    extract_original_question,
)
from rag_engine.generation.execution_record import _execution_lines, _execution_step, format_question_display
from rag_engine.models.storage import AdbHybridSearchUnavailable
from tests.grounded_stub import echo_model
from tests.test_answer_generation import (
    _answer_context,
    _chunk_run_stub,
    _record,
    _rerank_ready_settings,
    heading,
)


class _RunOptions(TypedDict, total=False):
    generate_answer: bool


class AnswerExecutionTests(unittest.TestCase):
    """外部サービスを置換し、実際の RAG 制御フローを通して記録を確認する。"""

    def setUp(self) -> None:
        self.settings = get_settings()
        self.enterContext(patch.object(generation, "load_latest_or_source_chunk_run", return_value=_chunk_run_stub()))
        self.enterContext(patch.object(generation, "check_adb_hybrid_search_ready"))
        self.context = _answer_context([_record("r1", "docling", 1, 1, "設定画面を開き、実行ボタンを押します。")])
        self.search = self.enterContext(patch.object(generation, "build_adb_hybrid_answer_context", return_value=self.context))
        self.parse = self.enterContext(patch.object(generation, "parse_text_response", side_effect=echo_model))

    def run_answer(self, question: str = "質問", **kwargs: Unpack[_RunOptions]) -> AnswerQuestionResult:
        """実環境に接続せず、通常 RAG を既定として回答を作る。"""
        options: _RunOptions = {}
        options.update(kwargs)
        return generation.answer_question_result(question, "abcdef", ["docling"], self.settings, chunk_top_k=20, **options)

    def assert_order(self, display: str, *sections: str | re.Pattern[str]) -> None:
        """文字列または見出し pattern の出現順を確認する。"""
        offsets = []
        for section in sections:
            if isinstance(section, re.Pattern):
                match = section.search(display)
                self.assertIsNotNone(match, section.pattern)
                assert match is not None
                offsets.append(match.start())
            else:
                offsets.append(display.index(section))
        self.assertEqual(offsets, sorted(offsets))

    def test_boundaries_pair_nested_steps_and_preserve_parent_details(self) -> None:
        display = format_question_display(
            "質問",
            [
                "回答生成フロー 開始",
                "  フローの設定",
                "文書検索（1回目） 開始",
                "  検索条件",
                "Rerank 開始",
                "  対象: 3 件",
                "Rerank 終了",
                "  回答に渡す根拠: 1 件",
                "文書検索（1回目） 終了 @1.2s/0",
                "回答生成フロー 終了 @25.6s/3",
            ],
        )
        self.assertNotIn("今回の処理を実行順に表示します。", display)
        # 見出しは工程ごとに1回、番号付きの節と字下げで階層を示す。正常に終わった工程に終了行は付けない。
        self.assertIn("\n1. 回答生成フロー ［LLM 3 回 / 25.6 秒］\n   フローの設定\n", display)
        self.assertIn("\n   1.1 文書検索（1回目） ［1.2 秒］\n      検索条件\n", display)
        self.assertIn("\n      1.1.1 Rerank\n         対象: 3 件\n", display)  # 計測のない工程は見出しだけ
        self.assertIn("\n      回答に渡す根拠: 1 件", display)
        self.assertTrue(display.endswith("合計: LLM 3 回 / 25.6 秒"))
        self.assertNotIn("━", display)
        self.assertNotIn("【", display)
        self.assertNotIn(" 開始", display)
        self.assertNotIn(" 終了", display)
        self.assertNotIn("@", display)
        self.assert_order(display, "フローの設定", "検索条件", "対象: 3 件", "回答に渡す根拠: 1 件")
        self.assertEqual(extract_original_question(display), "質問")

    def test_boundaries_keep_error_status_and_do_not_parse_detail_text(self) -> None:
        display = format_question_display(
            "質問",
            [
                "質問の言い換え・分解 開始",
                "  検索文: 手続き 開始",
                "質問の言い換え・分解 終了（エラーで中断）",
            ],
        )
        self.assertRegex(display, heading("質問の言い換え・分解"))
        self.assertIn("\n   状態: エラーで中断", display)
        self.assertIn("検索文: 手続き 開始", display)  # 詳細文は工程として解釈しない
        self.assertNotIn("1.1 ", display)
        self.assertNotIn("合計:", display)  # 計測のない記録（server が組み立てる記録など）に合計は出さない
        empty = format_question_display("質問", ["確認 開始", "確認 終了", "検索 開始", "  結果: 1 件", "検索 終了"])
        self.assertNotIn("確認", empty)  # 伝える内容のない工程は表示せず、番号も詰める
        self.assertIn("\n1. 検索\n", empty)
        interrupted = format_question_display("質問", ["検索 開始", "  結果: 1 件"])
        self.assertIn("状態: 中断", interrupted)
        faq = format_question_display(
            "質問",
            [
                "Approved FAQ候補の確認 開始",
                "  候補: 1 件",
                "Approved FAQ候補の確認 終了",
                "候補の選択待ちです。",
            ],
        )
        self.assertRegex(faq, heading("Approved FAQ候補の確認"))
        self.assertTrue(faq.endswith("候補の選択待ちです。"))

    def test_llm_calls_are_counted_per_step_and_reset_per_answer(self) -> None:
        from rag_engine.dependencies import (
            AnswerDependencies,
            bind_dependencies,
            llm_call_count,
            parse_text_response,
        )

        deps = AnswerDependencies(search=None, check_ready=None, parse_text=lambda *a, **k: "ok", parse_images=None, rerank=None)
        lines: list[str] = []
        token = _execution_lines.set(lines)
        try:
            with bind_dependencies(deps), _execution_step("判定") as step:
                parse_text_response("system", "prompt")
                parse_text_response("system", "prompt")
                step.result("2 回呼んだ")
        finally:
            _execution_lines.reset(token)
        self.assertRegex(lines[-1], r"^判定 終了 @\d+\.\d+s/2$")
        self.assertIn("\n1. 判定 ［LLM 2 回］\n", format_question_display("質問", lines))
        # 回答ごとに 0 から数える。前の回答の呼出は次の回答へ持ち越さない。
        self.assertGreaterEqual(llm_call_count.get(), 2)
        self.run_answer()
        self.assertGreaterEqual(llm_call_count.get(), 2)

    def test_structured_steps_keep_only_their_own_details_with_limits(self) -> None:
        """工程の記録（execution_steps）に、その工程だけの詳細を共有の詳細の形で上限まで残す（#2294 / #2341）。

        目的・結果・影響と field() は見出しと値、add() と結果の続きは行。省いた工程（hide）も段は出るので残す。
        """
        from rag_engine.generation.execution_record import (
            STEP_DETAILS_LINE_MAX,
            STEP_DETAILS_MAX_FIELDS,
            STEP_DETAILS_MAX_LINES,
            STEP_DETAILS_OMITTED,
            STEP_DETAILS_VALUE_MAX,
            _execution_lines,
            _structured_steps,
        )

        steps: list[dict[str, Any]] = []
        lines: list[str] = []
        token = _structured_steps.set(steps)
        lines_token = _execution_lines.set(lines)
        try:
            with _execution_step("親", "親の目的") as parent:
                parent.add("親の行")
                parent.field("件数", 3)
                parent.field("空の値", "")
                with _execution_step("子") as child:
                    child.result("子の結果", "子の続き")
                    child.impact("子の影響")
                parent.result("親の結果")
            with _execution_step("省く") as hidden:
                hidden.field("理由", "対象なし")
                hidden.hide()
            with _execution_step("長い") as long:
                long.add("x" * (STEP_DETAILS_LINE_MAX + 10))
                long.field("長い値", "y" * (STEP_DETAILS_VALUE_MAX + 10))
                for index in range(STEP_DETAILS_MAX_LINES + 5):
                    long.add(f"行 {index}")
                for index in range(STEP_DETAILS_MAX_FIELDS + 5):
                    long.field(f"見出し {index}", index + 1)
            with _execution_step("詳細なし"):
                pass
        finally:
            _execution_lines.reset(lines_token)
            _structured_steps.reset(token)
        by_name = {step["name"]: step for step in steps}
        self.assertEqual(
            by_name["親"]["details"],
            {
                "fields": [
                    {"label": "目的", "value": "親の目的"},
                    {"label": "件数", "value": "3"},
                    {"label": "結果", "value": "親の結果"},
                ],
                "lines": ["親の行"],
            },
        )
        self.assertEqual(
            by_name["子"]["details"],
            {"fields": [{"label": "結果", "value": "子の結果"}, {"label": "影響", "value": "子の影響"}], "lines": ["子の続き"]},
        )
        # 実行順の記録の文は従来どおり（見出しと値は「見出し: 値」の行）。
        display = "\n".join(lines)
        self.assertIn("  目的: 親の目的", display)
        self.assertIn("  件数: 3", display)
        self.assertIn("  結果: 子の結果", display)
        self.assertNotIn("理由: 対象なし", display)
        self.assertEqual(by_name["省く"]["details"], {"fields": [{"label": "理由", "value": "対象なし"}]})
        self.assertNotIn("details", by_name["詳細なし"])
        long_details = by_name["長い"]["details"]
        self.assertTrue(long_details["truncated"])
        self.assertEqual(len(long_details["lines"]), STEP_DETAILS_MAX_LINES + 1)
        self.assertEqual(long_details["lines"][0], "x" * STEP_DETAILS_LINE_MAX + "…")
        self.assertEqual(long_details["lines"][-1], STEP_DETAILS_OMITTED)
        self.assertEqual(len(long_details["fields"]), STEP_DETAILS_MAX_FIELDS)
        self.assertEqual(long_details["fields"][0]["value"], "y" * STEP_DETAILS_VALUE_MAX + "…")

    def test_mayor_intent_is_combined_and_understanding_adds_no_query(self) -> None:
        result = self.run_answer("倉庫を移転したので、拠点名を変更する方法を教えてほしい")
        display = result.question_display
        # 質問を 1 つの目的に分類した結果は表示しない（#3498）。
        self.assertNotIn("質問の目的", display)
        self.assertNotIn("回答方針", display)
        # 質問の理解は検索文を作らない（#3496）。検索文は確定の工程に、由来付きで1回だけ出る。
        self.assertNotIn("補助の検索文", display)
        self.assertNotIn("[質問理解]", display)
        for query in result.retrieval_query_plan["vector_queries"][1:]:  # 先頭は原質問（質問の表示にも出る）
            self.assertEqual(display.count(generation._display_query(query)), 1)
        self.assertIn("ベクトル検索の文: [原質問] ", display)

    def test_understanding_stage_is_not_executed(self) -> None:
        question = "名称を変更する方法と、過去の記録への影響を教えてください。"
        result = self.run_answer(question)
        self.assertNotIn("質問の理解", result.question_display)
        self.assertNotIn("答える要求", result.question_display)
        self.assertIn(question, result.question_display)

    def test_definition_targets_are_shown_as_labels_and_do_not_stop_the_answer(self) -> None:
        """定義項目は構造化データなので、表示境界でラベルへ変換しないと記録が中断する (#1001)。"""
        for question, _labels in (
            ("一覧画面の「区分甲」はどのような意味ですか。", ["区分甲"]),
            ("一覧画面の「区分甲」「区分乙」はそれぞれどのような意味ですか。", ["区分甲", "区分乙"]),
        ):
            with self.subTest(question=question):
                display = self.run_answer(question).question_display
                self.assertNotIn("意味を尋ねている項目:", display)
                self.assertIn(question, display)
                self.assertNotIn("request_id", display)
                # 「質問の理解」で中断せず、外部呼出を伴う後続工程まで進む。
                self.assertNotIn("質問の理解", display)
                self.assertIn("文書検索", display)

    def test_keyword_display_includes_later_queries_and_more_than_ten_terms(self) -> None:
        info = QuestionTextSearchInfo(
            tokens=tuple(f"語{i}" for i in range(12)),
            tokenization_traces=({"tokens": ["追加語", "語0"], "truncated": True},),
        )
        display = "\n".join(generation._text_search_details(info))
        self.assertIn("語11", display)
        self.assertIn("追加語", display)
        self.assertEqual(display.count("語0"), 1)
        self.assertIn("一部の候補は不採用", display)

    def test_same_keyword_reference_keeps_stage_boundaries_and_changed_terms(self) -> None:
        lines: list[str] = []
        token = _execution_lines.set(lines)
        try:
            for name, words in (("初回", ("最初の語",)), ("再確認", ("最初の語",)), ("補正後", ("新しい語",))):
                with _execution_step(name) as step:
                    generation._add_text_search_details(step, QuestionTextSearchInfo(tokens=words))
        finally:
            _execution_lines.reset(token)
        display = "\n".join(lines)
        self.assertEqual(display.count("最初の語"), 1)  # 同じ採用語は繰り返さない
        self.assertIn("新しい語", display)
        self.assert_order(display, "初回 終了", "再確認 開始", "再確認 終了", "補正後 開始", "補正後 終了")

    def test_missing_chunks_does_not_claim_strategy_or_flow_ran(self) -> None:
        with patch.object(generation, "load_latest_or_source_chunk_run", return_value=None):
            result = self.run_answer()
        # 検索の前提が無いときだけ、検索せずに中止したことを「文書検索」の工程に残す（#3495）。
        self.assertNotRegex(result.question_display, heading("検索の準備確認"))
        self.assert_order(result.question_display, heading("文書検索"), "状態: 中止")
        self.assertIn("検索対象のチャンクがありません。", result.question_display)
        self.assertIn("chunk run がありません", result.answer_text)
        self.assertNotRegex(result.question_display, heading("質問の言い換え・分解"))
        self.assertNotRegex(result.question_display, heading("回答生成フロー"))
        self.search.assert_not_called()
        self.parse.assert_not_called()

    def test_empty_retrieval_does_not_claim_answer_was_generated(self) -> None:
        self.search.return_value = generation.AnswerContext(records=[], text="")
        result = self.run_answer()
        self.assertIn("状態: 根拠不足で終了", result.question_display)
        self.assertNotIn("回答文の生成（", result.question_display)
        self.parse.assert_not_called()
        # どの段で 0 件になったかを工程の詳細と回答の記録に残す（#2401）。
        self.assertIn("根拠が 0 件になった段: 文書検索（検索の候補が 0 件）", result.question_display)
        zero = result.generation_trace["zero_evidence"]
        self.assertEqual((zero["stage"], zero["candidate_count"]), ("retrieval", 0))

    def test_empty_retrieval_preserves_the_configured_fixed_body_without_generation(self) -> None:
        from rag_parser_core.language import bind_pack, current_pack, resolve

        summary = "合成の固定前置き。\n"
        guidance = "合成の確認案内。"
        effective = resolve(
            current_pack(),
            {"answer_labels": {"insufficient_evidence_summary": summary, "empty_search_guidance": guidance}},
        )
        self.search.return_value = generation.AnswerContext(records=[], text="")
        with bind_pack(effective):
            result = self.run_answer()
        # 保存時の前後空白の除去を反映し、2項目の間に区切りを追加しない。
        self.assertEqual(result.answer_text, "合成の固定前置き。合成の確認案内。")
        self.parse.assert_not_called()

    def test_zero_evidence_records_the_same_retrieval_counts_shape(self) -> None:
        # 候補 0 件でも通常の回答と同じ形で残す（基準で全部消えたときは絞り込む前の数が残る。#4735）。
        self.search.return_value = generation.AnswerContext(records=[], text="", candidate_count=12)
        result = self.run_answer()
        self.assertEqual(
            result.generation_trace["retrieval_counts"],
            {"candidate_count": 12, "found": 0, "passed_to_model": 0, "top_score": None, "threshold": None},
        )
        # 0 件の段の記録はそのまま残す。
        self.assertEqual(result.generation_trace["zero_evidence"]["stage"], "retrieval")

    def run_with_steps(self, **kwargs):
        """回答を作り、工程の開始の順（工程名と入れ子の深さ）と LLM の呼び出しの schema を返す。"""
        from rag_engine.generation.execution_record import bind_step_listener

        steps: list[tuple[int, str]] = []
        depth = [0]

        def listener(name: str, outcome: str, elapsed: float, record: object) -> None:
            if outcome == "started":
                steps.append((depth[0], name))
                depth[0] += 1
            else:
                depth[0] -= 1

        self.parse.reset_mock()
        with bind_step_listener(listener):
            result = self.run_answer(**kwargs)
        schemas = [call.args[3].__name__ for call in self.parse.call_args_list]
        return result, steps, schemas

    def assert_same_evidence_flow(self, answer_flow, grade=None):
        """回答を作らない検索と回答は、回答の生成の手前まで同じ工程・入れ子・LLM の呼び出し・根拠になる（#3506）。"""
        if grade is not None:

            def model(system, prompt, settings, schema, **options):
                return grade if schema is generation.CragRetrievalGradeOutput else echo_model(system, prompt, settings, schema, **options)

            self.parse.side_effect = model
        answered, answer_steps, answer_calls = self.run_with_steps(answer_flow=answer_flow)
        searched, search_steps, search_calls = self.run_with_steps(answer_flow=answer_flow, generate_answer=False)
        cut = next(index for index, (_depth, name) in enumerate(answer_steps) if name == "回答に添付する画像")
        flow = {"回答生成フロー": generation.EVIDENCE_FLOW_STEP}
        self.assertEqual(search_steps, [(depth, flow.get(name, name)) for depth, name in answer_steps[:cut]])
        # 回答の生成（草稿・監査）だけが回答の側に足される。根拠を集める LLM の呼び出しは同じ。
        self.assertEqual(search_calls, answer_calls[: len(search_calls)])
        self.assertNotIn("GroundedDraft", search_calls)
        self.assertNotIn("GroundedDraftWire", search_calls)
        self.assertEqual(searched.answer_text, "")
        self.assertEqual(searched.answer_flow, answered.answer_flow)
        self.assertEqual(
            [item.get("chunk_uid") or item.get("chunk_id") for item in searched.evidence_items],
            [item.get("chunk_uid") or item.get("chunk_id") for item in answered.evidence_items],
        )
        self.assertIn("request_coverage", searched.generation_trace)
        return search_steps, search_calls

    def test_retrieval_without_answer_reports_search_unavailable(self) -> None:
        self.search.side_effect = AdbHybridSearchUnavailable("search unavailable")
        result = self.run_answer(generate_answer=False)
        self.assertIn("search unavailable", result.answer_text)
        self.assertEqual(result.evidence_items, ())
        self.parse.assert_not_called()

    def test_retrieval_without_answer_reports_zero_evidence(self) -> None:
        self.search.return_value = generation.AnswerContext(records=[], text="")
        result = self.run_answer(generate_answer=False)
        self.assertEqual(result.answer_text, "")
        self.assertEqual(result.generation_trace["zero_evidence"]["stage"], "retrieval")
        self.assertEqual(result.generation_trace["retrieval_counts"]["candidate_count"], 0)
        self.assertIn("状態: 根拠不足で終了", result.question_display)
        self.parse.assert_not_called()

    def test_adb_preflight_failure_does_not_run_expansion(self) -> None:
        with patch.object(generation, "check_adb_hybrid_search_ready", side_effect=AdbHybridSearchUnavailable("not ready")):
            result = self.run_answer()
        self.assertNotRegex(result.question_display, heading("検索の準備確認"))
        self.assert_order(result.question_display, heading("文書検索"), "状態: 中止")
        self.assertIn("not ready", result.answer_text)
        self.assertNotRegex(result.question_display, heading("質問の言い換え・分解"))
        self.parse.assert_not_called()
        self.search.assert_not_called()

    def test_rerank_failure_reports_fallback_without_reordering(self) -> None:
        lines: list[str] = []
        token = _execution_lines.set(lines)
        try:
            with patch.object(generation, "rerank_text_with_scores", side_effect=RuntimeError("unavailable")):
                result = generation.rerank_records("質問", self.context.records, _rerank_ready_settings(), enabled=True)
        finally:
            _execution_lines.reset(token)
        self.assertEqual(result, self.context.records)
        self.assertTrue(any(line.startswith("Rerank 終了（失敗・取得順を保持）") for line in lines), lines)

    def test_new_and_legacy_memos_are_removed_on_retry(self) -> None:
        for separator in (
            QUESTION_DISPLAY_METADATA_SEPARATOR,
            "--- 回答生成メモ ---",
        ):
            with self.subTest(separator=separator):
                result = self.run_answer(f"原質問\n\n{separator}\n以前の記録")
                self.assertEqual(result.original_question, "原質問")
                self.assertNotIn("以前の記録", result.question_display)
                self.assertEqual(result.question_display.count(QUESTION_DISPLAY_METADATA_SEPARATOR), 1)

    def test_concurrent_requests_keep_separate_records(self) -> None:
        barrier = Barrier(2)

        def search(*args: object, **kwargs: object) -> AnswerContext:
            barrier.wait(timeout=5)
            return self.context

        self.search.side_effect = search
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(self.run_answer, ["並行質問AAA", "並行質問BBB"]))
        for own, other in ((results[0], results[1]), (results[1], results[0])):
            self.assertIn(own.original_question, own.question_display)
            self.assertNotIn(other.original_question, own.question_display)
            self.assertEqual(len(heading("回答生成フロー").findall(own.question_display)), 1)


if __name__ == "__main__":
    unittest.main()
