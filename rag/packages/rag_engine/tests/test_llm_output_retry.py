"""出力の上限で未完了になった応答の送り直しの記録（#1527）を、OpenAI の client を差し替えて確かめる。

オンラインの未完了は単一の要求で停止し、固定予算と取り込みは旧契約を保つ。
試行ごとのusageと未完了の理由を記録する。
"""

import time
import unittest
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import replace
from logging import LogRecord
from types import SimpleNamespace
from typing import Any, Self
from unittest import mock

import pytest

from rag_engine.adapters import oci
from rag_engine.config import LlmProviderSettings, get_settings
from rag_engine.generation import execution_record
from rag_engine.models.llm import TextOutput
from rag_engine.resources.deadline import Deadline, DeadlineExceeded, bind_deadline
from rag_engine.resources.llm_usage import LlmUsage, bind_llm_usage, llm_usage, record_llm_usage, response_usage, usage_delta, usage_line

PROVIDER = LlmProviderSettings(
    provider_id="stub", region="", project_id="", api_key="", model="stub-model", label="stub", reasoning_effort="", max_output_tokens=65536
)
MEDIUM_PROVIDER = replace(PROVIDER, reasoning_effort="medium")
USAGE = SimpleNamespace(input_tokens=100, output_tokens=50, input_tokens_details=None, output_tokens_details=None)


def test_usage_text_distinguishes_missing_and_zero_with_chat_or_responses_counts() -> None:
    with bind_llm_usage():
        record_llm_usage(response_usage({"usage": None}))
        assert usage_line(usage_delta({})).startswith("入力 未計測・出力 未計測")
        before = usage_delta({})
        record_llm_usage(response_usage({"usage": {"input_tokens": 0, "output_tokens": 0}}))
        assert usage_line(usage_delta(before)).startswith("入力 0 tokens・出力 0 tokens")
        record_llm_usage(
            response_usage(
                {
                    "usage": {
                        "prompt_tokens": 127,
                        "completion_tokens": 19,
                        "prompt_tokens_details": {"cached_tokens": 6},
                        "completion_tokens_details": {"reasoning_tokens": 2},
                    }
                }
            )
        )
        totals = usage_delta({})
        assert (totals["calls"], totals["input_tokens"], totals["output_tokens"]) == (3, 127, 19)
        assert (totals["cached_tokens"], totals["reasoning_tokens"]) == (6, 2)
        assert usage_line(totals).startswith("入力 127 tokens（ほか 1 回は未計測）（cache 6）・出力 19 tokens（ほか 1 回は未計測）")


class _Client:
    """`responses.parse` が順に応答を返し、渡した出力の上限を記録する。"""

    def __init__(self, responses: Sequence[SimpleNamespace | Exception]) -> None:
        self.budgets: list[int]
        self.efforts: list[str]
        self.responses_left, self.budgets, self.efforts = list(responses), [], []
        self.responses = SimpleNamespace(parse=self._parse)

    def with_options(self, **_options: object) -> Self:
        return self

    def _parse(self, *, max_output_tokens: int, reasoning: dict[str, str] | None = None, **kwargs: object) -> SimpleNamespace:
        self.budgets.append(max_output_tokens)
        self.efforts.append((reasoning or {}).get("effort", ""))
        response = self.responses_left.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


def _incomplete(reason: str) -> SimpleNamespace:
    return SimpleNamespace(status="incomplete", incomplete_details=SimpleNamespace(reason=reason), usage=USAGE)


def _completed() -> SimpleNamespace:
    return SimpleNamespace(status="completed", output_text=TextOutput(text="ok").model_dump_json(), usage=USAGE)


class OutputRetryRecordTest(unittest.TestCase):
    def setUp(self) -> None:
        patcher = mock.patch.object(time, "sleep")
        patcher.start()
        self.addCleanup(patcher.stop)

    def call(
        self, client: _Client, provider: LlmProviderSettings = PROVIDER, *, retries: int = 1
    ) -> tuple[dict[str, object], list[LogRecord]]:
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000, llm_max_retries=retries)
        steps: list[dict[str, object]] = []
        step_token = execution_record._structured_steps.set(steps)
        usage_token = llm_usage.set(LlmUsage())
        try:
            with (
                mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
                self.assertLogs(oci.__name__, level="INFO") as logs,
                execution_record._execution_step("生成"),
                suppress(oci.IncompleteResponse),
            ):
                oci._openai_parsed([], settings, TextOutput, provider)
        finally:
            llm_usage.reset(usage_token)
            execution_record._structured_steps.reset(step_token)
        usage = steps[0]["llm_usage"]
        assert isinstance(usage, dict)
        return usage, logs.records

    def test_output_limit_is_recorded_without_another_request(self) -> None:
        client = _Client([_incomplete("max_output_tokens"), _completed()])
        usage, records = self.call(client)
        self.assertEqual(client.budgets, [65536])
        self.assertEqual(usage["calls"], 1)
        self.assertEqual(usage["incomplete_responses"], 1)
        self.assertNotIn("output_retries", usage)
        self.assertEqual(usage["incomplete_reasons"], {"max_output_tokens": 1})
        self.assertIn("未完了の応答 1 回", usage_line(usage))
        warned = [r for r in records if getattr(r, "event", "") == "llm_incomplete_response"]
        self.assertEqual([(vars(r)["llm_max_output_tokens"], vars(r)["llm_next_action"]) for r in warned], [(65536, "fail")])

    def test_output_limit_logs_the_shape_of_the_output_without_its_text(self) -> None:
        """#5368: 未完了の出力の形の要約をログに残し、本文はログに出さない。"""
        marker = "SYNTHETICMARKER"
        response = _incomplete("max_output_tokens")
        response.output_text = '{"text":"' + marker * 300
        _usage, records = self.call(_Client([response]))
        warned = [r for r in records if getattr(r, "event", "") == "llm_incomplete_response"]
        self.assertEqual(len(warned), 1)
        shape = vars(warned[0])["llm_output_shape"]
        self.assertEqual(shape["output_chars"], 9 + len(marker) * 300)
        self.assertEqual((shape["tail_repeat_unit_chars"], shape["tail_repeat_count"]), (len(marker), 2000 // len(marker)))
        self.assertTrue(shape["json_in_string"])
        self.assertIn('"json_in_string":true', warned[0].getMessage())
        for record in records:
            self.assertNotIn(marker, record.getMessage())
            self.assertNotIn(marker, repr(vars(record)))

    def test_response_model_is_recorded_apart_from_the_requested_model(self) -> None:
        """要求したモデル（stub-model）と違うモデルを応答が返したら、応答のモデルとして数える（#5699）。"""
        responded = SimpleNamespace(**vars(_completed()), model="other-model")
        usage, records = self.call(_Client([responded]))
        self.assertEqual(usage["response_models"], {"other-model": 1})
        logged = next(r for r in records if getattr(r, "event", "") == "llm_call_usage")
        self.assertEqual((vars(logged)["llm_model"], vars(logged)["llm_response_model"]), ("stub-model", "other-model"))

    def test_missing_response_model_is_not_filled_with_the_requested_model(self) -> None:
        """応答に model が無い呼び出しは空文字で数え、要求したモデルで補わない（#5699）。"""
        usage, _records = self.call(_Client([_completed()]))
        self.assertEqual(usage["response_models"], {"": 1})

    def test_other_incomplete_reasons_are_recorded_without_retry(self) -> None:
        client = _Client([_incomplete("content_filter")])
        usage, _records = self.call(client)
        self.assertEqual(client.budgets, [65536])
        self.assertEqual(usage["incomplete_reasons"], {"content_filter": 1})
        self.assertNotIn("output_retries", usage)

    def test_corrupted_generated_text_retries_without_repairing_characters(self) -> None:
        corrupted = SimpleNamespace(status="completed", output_text=TextOutput(text="説明\ufffd").model_dump_json(), usage=USAGE)
        client = _Client([corrupted, _completed()])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with mock.patch.object(oci, "_openai_client_for_provider", return_value=client):
            result = oci._parse_text_with_retry("system", "prompt", settings, TextOutput, PROVIDER)
        self.assertEqual(result.text, "ok")
        self.assertEqual(len(client.budgets), 2)

    def test_repeated_corruption_fails_with_existing_retry_limit(self) -> None:
        corrupted = SimpleNamespace(status="completed", output_text=TextOutput(text="説明\ufffd").model_dump_json(), usage=USAGE)
        client = _Client([corrupted] * (1 + oci.LLM_CALL_MAX_RETRIES))
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with mock.patch.object(oci, "_openai_client_for_provider", return_value=client), self.assertRaises(oci.InvalidStructuredOutput):
            oci._parse_text_with_retry("system", "prompt", settings, TextOutput, PROVIDER)
        self.assertEqual(len(client.budgets), 1 + oci.LLM_CALL_MAX_RETRIES)

    def test_rejected_corruption_names_the_fields_but_not_the_text(self) -> None:
        # 退けた出力の原文は残らないので、どの欄に置換文字があったかを例外と log に残す（#3849）。本文は残さない。
        corrupted = SimpleNamespace(status="completed", output_text=TextOutput(text="合成の説明�").model_dump_json(), usage=USAGE)
        client = _Client([corrupted] * (1 + oci.LLM_CALL_MAX_RETRIES))
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with (
            mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
            self.assertLogs(oci.__name__, level="WARNING") as logs,
            self.assertRaises(oci.InvalidStructuredOutput) as raised,
        ):
            oci._parse_text_with_retry("system", "prompt", settings, TextOutput, PROVIDER)
        self.assertIn("欄: text", str(raised.exception))
        self.assertNotIn("合成の説明", str(raised.exception))
        rejected = [record for record in logs.records if getattr(record, "event", "") == "llm_output_rejected"]
        self.assertEqual(len(rejected), 1 + oci.LLM_CALL_MAX_RETRIES)
        self.assertEqual(vars(rejected[0])["llm_rejected_paths"], ["text"])
        self.assertEqual(vars(rejected[0])["llm_rejected_reason"], "replacement_character")
        self.assertNotIn("合成の説明", rejected[0].getMessage())

    def test_replacement_char_paths_point_into_nested_lists(self) -> None:
        value = {"request_coverage": [{"evidence_scope": [{"target": "a"}, {"target": "b�"}]}], "items": [{"text": "�"}]}
        self.assertEqual(oci.replacement_char_paths(value), ["request_coverage[0].evidence_scope[1].target", "items[0].text"])
        self.assertEqual(oci.replacement_char_paths({"xs": ["�"] * 20}, limit=2), ["xs[0]", "xs[1]"])

    def test_original_replacement_character_is_preserved(self) -> None:
        corrupted = SimpleNamespace(status="completed", output_text=TextOutput(text="原文\ufffd").model_dump_json(), usage=USAGE)
        client = _Client([corrupted])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with mock.patch.object(oci, "_openai_client_for_provider", return_value=client):
            result = oci._parse_text_with_retry("system", "引用: 原文\ufffd", settings, TextOutput, PROVIDER)
        self.assertEqual(result.text, "原文\ufffd")
        self.assertEqual(len(client.budgets), 1)

    def test_text_call_reaches_the_responses_api(self) -> None:
        """text の呼び出し（`_parse_text_with_retry` → `_parse_openai_text_once`）が Responses API まで届く。"""
        client = _Client([_completed()])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with mock.patch.object(oci, "_openai_client_for_provider", return_value=client), self.assertLogs(oci.__name__, level="INFO"):
            result = oci._parse_text_with_retry("system", "prompt", settings, TextOutput, PROVIDER)
        self.assertEqual((result.text, client.budgets), ("ok", [65536]))

    def test_model_capacity_is_used_without_rounding_to_a_tier(self) -> None:
        client = _Client([_incomplete("max_output_tokens"), _completed()])
        provider = replace(PROVIDER, reasoning_effort="", max_output_tokens=1500)
        settings = get_settings(environ={}, dotenv_path=None)
        with mock.patch.object(oci, "_openai_client_for_provider", return_value=client), self.assertRaises(oci.IncompleteResponse):
            oci._openai_parsed([], settings, TextOutput, provider)
        self.assertEqual(client.budgets, [1500])

    def test_first_budget_is_capped_without_output_retry(self) -> None:
        """最初の上限はモデルの出力の上限で抑え、それ以上に広げられなければ送り直さない（#1719）。

        失敗の文には、理由・送った上限・使った出力（うち推論）の token を出す。
        """
        client = _Client([_incomplete("max_output_tokens"), _completed()])
        provider = replace(PROVIDER, reasoning_effort="", max_output_tokens=1000)
        settings = get_settings(environ={}, dotenv_path=None)
        self.assertEqual(settings.answer_max_tokens, 32768)
        usage_token = llm_usage.set(LlmUsage())
        try:
            with (
                mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
                self.assertLogs(oci.__name__, level="INFO"),
                self.assertRaises(oci.IncompleteResponse) as raised,
            ):
                oci._openai_parsed([], settings, TextOutput, provider)
            current = llm_usage.get()
            assert current is not None
            usage = current.snapshot()
        finally:
            llm_usage.reset(usage_token)
        self.assertEqual(client.budgets, [1000])
        self.assertNotIn("output_retries", usage)
        message = str(raised.exception)
        self.assertEqual(raised.exception.reason, "max_output_tokens")
        for expected in ("stub-model", "理由=max_output_tokens", "出力の上限=1000 tokens", "使った出力=50 tokens（うち推論 0）"):
            self.assertIn(expected, message)
        self.assertNotIn("送り直しても", message)

    def test_output_limit_keeps_reasoning_and_fails_once(self) -> None:
        client = _Client([_incomplete("max_output_tokens"), _completed()])
        usage, records = self.call(client, provider=MEDIUM_PROVIDER, retries=2)
        self.assertEqual(client.budgets, [65536])
        self.assertEqual(client.efforts, ["medium"])
        self.assertNotIn("output_retries", usage)
        self.assertNotIn("effort_retries", usage)
        self.assertEqual(len(client.responses_left), 1)

    def test_reasoning_effort_is_kept_when_capacity_is_insufficient(self) -> None:
        """容量不足では推論量を変えた追加要求を送らない。"""
        client = _Client([_incomplete("max_output_tokens"), _completed()])
        provider = replace(PROVIDER, reasoning_effort="high", max_output_tokens=1000)
        self.call(client, provider=provider)
        self.assertEqual(client.budgets, [1000])
        self.assertEqual(client.efforts, ["high"])

    def test_incomplete_message_names_the_fixes_without_retry(self) -> None:
        """未完了の利用者向けの文（何が起きたかと直し方）と「詳細」の文を分けて送出する。"""
        client = _Client([_incomplete("max_output_tokens")] * 3)
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000, llm_max_retries=2)
        with (
            mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
            self.assertLogs(oci.__name__, level="INFO"),
            self.assertRaises(oci.IncompleteResponse) as raised,
        ):
            oci._openai_parsed([], settings, TextOutput, MEDIUM_PROVIDER)
        error = raised.exception
        self.assertEqual(client.efforts, ["medium"])
        self.assertIn("出力の上限に達し", error.user_message)
        self.assertNotIn("試行", error.user_message)
        self.assertIn("質問を分け", error.user_message)
        # 推論量の変更を勧めず、診断のtoken内訳は詳細へ分ける。
        self.assertNotIn("「推論の量」を下げる", error.user_message)
        self.assertNotIn("tokens（うち推論", error.user_message)
        self.assertIn("出力の上限=65536 tokens", error.detail)
        self.assertIn("推論の量=medium", error.detail)

    def test_low_reasoning_effort_is_not_lowered_further(self) -> None:
        """low は下げない（none は「送らない」で endpoint の既定になり、推論が増えることがある）。"""
        client = _Client([_incomplete("max_output_tokens"), _incomplete("max_output_tokens"), _completed()])
        provider = LlmProviderSettings(
            provider_id="stub", region="", project_id="", api_key="", model="stub-model", label="stub", reasoning_effort="low"
        )
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with (
            mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
            self.assertLogs(oci.__name__, level="INFO"),
            self.assertRaises(oci.IncompleteResponse),
        ):
            oci._openai_parsed([], settings, TextOutput, provider)
        self.assertEqual(client.efforts, ["low"])

    def test_bound_output_cap_limits_the_budget_and_never_widens(self) -> None:
        """役目に合わせた上限（`bind_output_cap`）は最初の上限を抑え、上限を広げて送り直さない。"""
        client = _Client([_incomplete("max_output_tokens"), _incomplete("max_output_tokens"), _completed()])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with (
            mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
            self.assertLogs(oci.__name__, level="INFO"),
            self.assertRaises(oci.IncompleteResponse),
            oci.bind_output_cap(300),
        ):
            oci._openai_parsed([], settings, TextOutput, MEDIUM_PROVIDER)
        # 広げずに推論の量を 1 段下げて 1 回だけ送り直し、それでも未完了なら失敗にする。
        self.assertEqual(client.budgets, [300, 300])
        self.assertEqual(client.efforts, ["medium", "low"])

    def test_output_cap_is_dropped_outside_the_context(self) -> None:
        client = _Client([_completed()])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with oci.bind_output_cap(300):
            pass
        with mock.patch.object(oci, "_openai_client_for_provider", return_value=client), oci.bind_output_cap(0):
            oci._openai_parsed([], settings, TextOutput, PROVIDER)
        self.assertEqual(client.budgets, [65536])

    def test_content_filter_is_not_retried_and_says_so(self) -> None:
        client = _Client([_incomplete("content_filter")])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with (
            mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
            self.assertLogs(oci.__name__, level="INFO"),
            self.assertRaises(oci.IncompleteResponse) as raised,
        ):
            oci._openai_parsed([], settings, TextOutput, MEDIUM_PROVIDER)
        self.assertEqual(client.budgets, [65536])
        self.assertIn("安全の判定", raised.exception.user_message)

    def test_completed_call_keeps_the_usage_shape(self) -> None:
        usage, _records = self.call(_Client([_completed()]))
        self.assertEqual(
            set(usage), {"calls", "input_tokens", "cached_tokens", "output_tokens", "reasoning_tokens", "seconds", "response_models"}
        )


class DeadlineOutputBudgetTest(unittest.TestCase):
    """回答の期限の残りに合わせた出力の上限（#1548）。"""

    def setUp(self) -> None:
        oci._output_rates.clear()
        self.addCleanup(oci._output_rates.clear)

    def test_budget_is_kept_without_deadline_or_measured_rate(self) -> None:
        self.assertEqual(oci.deadline_output_budget(1000, PROVIDER), (1000, False))
        with bind_deadline(Deadline(10.0)):
            # 速さの実測が無ければ抑えない。
            self.assertEqual(oci.deadline_output_budget(1000, PROVIDER), (1000, False))
        oci._note_output_rate(PROVIDER, 4000, 100.0)  # 40 token/秒
        self.assertEqual(oci.deadline_output_budget(1000, PROVIDER), (1000, False))

    def test_budget_is_capped_by_the_fastest_rate_with_margin(self) -> None:
        oci._note_output_rate(PROVIDER, 3000, 100.0)  # 30 token/秒
        oci._note_output_rate(PROVIDER, 4000, 100.0)  # 40 token/秒
        oci._note_output_rate(PROVIDER, 100, 0.5)  # 出力の短い呼び出しは速さに数えない
        with bind_deadline(Deadline(10.0)):
            budget, capped = oci.deadline_output_budget(24576, PROVIDER)
        self.assertTrue(capped)
        # 40 token/秒 × 1.25 × 残り（約 10 秒）。
        self.assertLessEqual(budget, 500)
        self.assertGreater(budget, 490)
        # 別のモデルの速さは使わない。
        with bind_deadline(Deadline(10.0)):
            self.assertEqual(oci.deadline_output_budget(24576, replace(PROVIDER, model="other")), (24576, False))

    def test_capped_incomplete_response_cuts_the_deadline_without_retry(self) -> None:
        oci._note_output_rate(PROVIDER, 4000, 100.0)
        client = _Client([_incomplete("max_output_tokens"), _completed()])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=24576)
        outer = Deadline(600.0)
        child = Deadline(10.0, parent=outer)
        usage_token = llm_usage.set(LlmUsage())
        try:
            with (
                mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
                self.assertLogs(oci.__name__, level="INFO") as logs,
                bind_deadline(child),
                self.assertRaises(DeadlineExceeded),
            ):
                oci._openai_parsed([], settings, TextOutput, PROVIDER)
            current = llm_usage.get()
            assert current is not None
            usage = current.snapshot()
        finally:
            llm_usage.reset(usage_token)
        # 残りの時間で出せる分で抑え、届いたら送り直さない。子の期限を切り、外側は残す（確かめ終わった分で確定する）。
        self.assertEqual(len(client.budgets), 1)
        self.assertLess(client.budgets[0], 24576)
        self.assertTrue(child.cut_short)
        self.assertFalse(outer.expired)
        self.assertEqual(usage["incomplete_reasons"], {"max_output_tokens": 1})
        self.assertNotIn("output_retries", usage)
        self.assertTrue(vars(logs.records[0])["llm_deadline_capped"])

    def test_uncapped_incomplete_response_stops_once(self) -> None:
        client = _Client([_incomplete("max_output_tokens"), _completed()])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        with (
            mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
            self.assertLogs(oci.__name__, level="INFO"),
            bind_deadline(Deadline(600.0)),
            self.assertRaises(oci.IncompleteResponse),
        ):
            oci._openai_parsed([], settings, TextOutput, PROVIDER)
        self.assertEqual(client.budgets, [65536])

    def test_failed_call_is_recorded_with_seconds_and_reason(self) -> None:
        client = _Client([TimeoutError("read timeout")])
        settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
        usage_token = llm_usage.set(LlmUsage())
        try:
            with (
                mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
                self.assertLogs(oci.__name__, level="INFO") as logs,
                self.assertRaises(TimeoutError),
            ):
                oci._openai_parsed([], settings, TextOutput, PROVIDER)
            current = llm_usage.get()
            assert current is not None
            usage = current.snapshot()
        finally:
            llm_usage.reset(usage_token)
        self.assertEqual((usage["calls"], usage["output_tokens"], usage["incomplete_reasons"]), (1, 0, {"TimeoutError": 1}))
        self.assertEqual(usage["unreported_input_calls"], 1)
        logged = logs.records[0]
        self.assertIsNone(vars(logged)["input_tokens"])
        self.assertEqual(
            (vars(logged)["llm_status"], vars(logged)["llm_incomplete_reason"], vars(logged)["llm_max_output_tokens"]),
            ("failed", "TimeoutError", 65536),
        )
        self.assertFalse(hasattr(logged, "llm_deadline_capped"))


if __name__ == "__main__":
    unittest.main()


def _http_response(status: str, text: str, reason: str | None = None) -> dict[str, object]:
    """Responses API の合成の HTTP 応答。"""
    return {
        "id": "r",
        "object": "response",
        "created_at": 0,
        "model": "synthetic",
        "status": status,
        "incomplete_details": {"reason": reason} if reason else None,
        "output": [
            {
                "id": "o",
                "type": "message",
                "role": "assistant",
                "status": status,
                "content": [{"type": "output_text", "text": text, "annotations": []}],
            }
        ],
        "parallel_tool_calls": False,
        "tool_choice": "auto",
        "tools": [],
        "usage": {
            "input_tokens": 1,
            "output_tokens": 3,
            "total_tokens": 4,
            "input_tokens_details": {"cached_tokens": 0},
            "output_tokens_details": {"reasoning_tokens": 0},
        },
    }


def _real_sdk_client(monkeypatch: pytest.MonkeyPatch, responses: list[dict[str, object]]) -> list[dict[str, object]]:
    """実の OpenAI SDK に合成の HTTP 応答を返す（スタブの parse では SDK の本文の検証を確かめられない）。"""
    import json

    import httpx
    from openai import OpenAI

    bodies: list[dict[str, object]] = []
    values = iter(responses)

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json=next(values))

    client = OpenAI(api_key="x", base_url="http://synthetic/v1", http_client=httpx.Client(transport=httpx.MockTransport(handler)))
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda provider, settings: client)
    monkeypatch.setattr(oci, "_openai_client_with_deadline", lambda value, settings: value)
    return bodies


def test_a_truncated_response_from_the_real_sdk_stops_without_validation_repair(monkeypatch: pytest.MonkeyPatch) -> None:
    """SDK の未完了を本文の検証失敗と区別し、もう一度モデルを呼ばない。"""
    bodies = _real_sdk_client(monkeypatch, [_http_response("incomplete", '{"text":"途中', "max_output_tokens")])
    settings = get_settings(environ={}, dotenv_path=None)
    with pytest.raises(oci.IncompleteResponse) as raised:
        oci._parse_text_with_retry("system", "prompt", settings, TextOutput, PROVIDER)
    assert raised.value.reason == "max_output_tokens"
    assert [body["max_output_tokens"] for body in bodies] == [65536]
    text = bodies[0]["text"]
    assert isinstance(text, dict)
    assert text["format"]["type"] == "json_schema"


def test_invalid_json_in_a_completed_response_stays_a_validation_error(monkeypatch: pytest.MonkeyPatch) -> None:
    """#4145: 完了した応答の不正な JSON は従来どおり検証の失敗（再実行の対象）。"""
    from pydantic import ValidationError

    _real_sdk_client(monkeypatch, [_http_response("completed", '{"text":"途中')])
    with pytest.raises(ValidationError) as raised:
        oci._openai_parsed(
            [],
            replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000),
            TextOutput,
            replace(PROVIDER, max_output_tokens=65536),
        )
    assert oci.is_invalid_structured_output(raised.value)


def test_streamed_output_stops_once_and_keeps_reasoning(monkeypatch: pytest.MonkeyPatch) -> None:
    from tests.test_llm_stall_resend import _Client as StreamClient
    from tests.test_llm_stall_resend import _Clock, _script

    clock = _Clock()
    monkeypatch.setattr(time, "monotonic", clock)
    monkeypatch.setattr(time, "sleep", lambda _: None)
    incomplete = SimpleNamespace(type="response.incomplete", response=_incomplete("max_output_tokens"))
    client = StreamClient(
        clock,
        [
            _script(1, 200.0, final=incomplete),
            _script(1, 200.0, final=incomplete),
            _script(1, 200.0),
        ],
    )
    requests = []
    create = client.responses.create

    def record(**kwargs: Any) -> object:
        requests.append(kwargs)
        return create(**kwargs)

    client.responses.create = record
    settings = replace(get_settings(environ={}, dotenv_path=None), llm_stall_detection=True)
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda *_: client)
    with bind_deadline(Deadline(600)), pytest.raises(oci.IncompleteResponse):
        oci._openai_parsed([], settings, TextOutput, MEDIUM_PROVIDER)
    assert [r["max_output_tokens"] for r in requests] == [65536]
    assert all(r["reasoning"] == {"effort": "medium"} for r in requests)
    assert all(r["input"] == requests[0]["input"] for r in requests)


def test_picture_ingestion_retains_its_existing_budget_and_retry_owner(monkeypatch: pytest.MonkeyPatch) -> None:
    from rag_engine.models.llm import PictureDescriptionOutput

    client = _Client([_incomplete("max_output_tokens")] * 2)
    settings = replace(get_settings(environ={}, dotenv_path=None), answer_max_tokens=1000)
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda *_: client)
    monkeypatch.setattr(time, "sleep", lambda _: None)
    with pytest.raises(oci.IncompleteResponse):
        oci._openai_parsed([], settings, PictureDescriptionOutput, MEDIUM_PROVIDER)
    assert client.budgets == [1000, 2000]


@pytest.mark.parametrize("configured, capacity, expected", [(1234, 65536, 1234), (65536, 2345, 2345), (65536, 100000, 65536)])
def test_configured_online_request_respects_registered_capacity(
    monkeypatch: pytest.MonkeyPatch, configured: int, capacity: int, expected: int
) -> None:
    client = _Client([_completed()])
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda *_: client)
    settings = replace(get_settings(environ={}, dotenv_path=None), online_max_output_tokens=configured)
    provider = replace(PROVIDER, max_output_tokens=capacity)
    assert oci._openai_parsed([], settings, TextOutput, provider).text == "ok"
    assert client.budgets == [expected]


def test_online_output_uses_context_room_and_never_sends_when_exhausted(monkeypatch: pytest.MonkeyPatch) -> None:
    import json

    from rag_engine.generation.input_budget import GenerationInputBudgetExceeded
    from rag_engine.generation.section_expansion import estimate_tokens

    messages = [{"role": "user", "content": "合成の本文"}]
    client = _Client([_completed()])
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda *_: client)
    settings = get_settings(environ={}, dotenv_path=None)
    wire = oci._response_wire_request(
        {
            "model": PROVIDER.model,
            "input": messages,
            "text_format": TextOutput,
            "max_output_tokens": 65536,
            "temperature": oci.LLM_TEMPERATURE,
        }
    )
    measured = estimate_tokens(json.dumps(wire, ensure_ascii=False))
    # 構造化した指示・schema が入る小さいモデルで、入力後の残りだけを出力に使う。
    settings = replace(settings, answer_max_input_tokens=4_000)
    available_output = settings.answer_max_input_tokens - measured
    assert oci._openai_parsed(messages, settings, TextOutput, PROVIDER).text == "ok"
    assert client.budgets == [available_output]
    token = llm_usage.set(LlmUsage())
    try:
        with pytest.raises(GenerationInputBudgetExceeded):
            oci._parse_text_with_retry("system", "合成の本文" * 100, replace(settings, answer_max_input_tokens=1), TextOutput, PROVIDER)
        current = llm_usage.get()
        assert current is not None
        assert current.snapshot().get("calls", 0) == 0
    finally:
        llm_usage.reset(token)
    assert client.budgets == [available_output]


def test_exhausted_deadline_never_forces_one_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(oci, "remaining_seconds", lambda: 0.0)
    with pytest.raises(DeadlineExceeded):
        oci.deadline_output_budget(65536, PROVIDER)
