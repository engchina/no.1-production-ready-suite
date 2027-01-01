"""LLM の 1 回の呼び出しのやり直しの共通の枠（#4736）を、合成の client で確かめる。

このテストでは設定でやり直しを 5 回に増やし、送信最大 6 回を検査する。
止まった判定は無音だけで、やり直しの種類が違っても、内側と外側のループをまたいでも
同じ枠で数える。待ちは指数 backoff と full jitter とし、`Retry-After` は下限にする。
"""

import random
import time
import unittest
from collections.abc import Sequence
from dataclasses import replace
from types import SimpleNamespace
from typing import Never
from unittest import mock

import pytest
from pr_backend_core import ai_queue
from pydantic import ValidationInfo, model_validator

from rag_engine.adapters import oci
from rag_engine.config import Settings, get_settings
from rag_engine.models.llm import TextOutput
from rag_engine.resources.deadline import Deadline, DeadlineExceeded, bind_deadline
from rag_engine.resources.llm_usage import LlmUsage, llm_usage
from rag_engine.resources.structured_failures import structured_failure_details
from rag_engine.resources.structured_output_retry import FINAL_ATTEMPT_CONTEXT_KEY
from tests.test_llm_stall_resend import PROVIDER, USAGE, _Client, _Clock, _script

FAILED_EVENT = SimpleNamespace(type="response.failed", response=SimpleNamespace(error=SimpleNamespace(message="overloaded")))


def _completed_event(text: str) -> SimpleNamespace:
    return SimpleNamespace(type="response.completed", response=SimpleNamespace(status="completed", output_text=text, usage=USAGE))


def _incomplete_event() -> SimpleNamespace:
    return SimpleNamespace(
        type="response.incomplete",
        response=SimpleNamespace(status="incomplete", incomplete_details=SimpleNamespace(reason="max_output_tokens"), usage=USAGE),
    )


VALID = TextOutput(text="ok").model_dump_json()
INVALID = '{"unexpected": true}'
REPLACEMENT = TextOutput(text="合成の�出力").model_dump_json()


class _Http429(Exception):
    status_code = 429

    def __init__(self, retry_after: str | None) -> None:
        super().__init__("rate limited")
        self.response = SimpleNamespace(headers={"retry-after": retry_after} if retry_after is not None else {})


class _ParseClient:
    """`responses.parse` が順に例外か応答の本文を返す（streaming しない経路）。"""

    def __init__(self, results: Sequence[str | Exception]) -> None:
        self.results = list(results)
        self.calls = 0
        self.responses = SimpleNamespace(parse=self._parse)

    def with_options(self, **_options: object) -> "_ParseClient":
        return self

    def _parse(self, **_kwargs: object) -> SimpleNamespace:
        self.calls += 1
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result
        return SimpleNamespace(status="completed", output_text=result, usage=USAGE)


class _Base(unittest.TestCase):
    def setUp(self) -> None:
        oci._output_rates.clear()
        self.addCleanup(oci._output_rates.clear)
        self.clock = _Clock()
        for target, replacement in (("time.monotonic", self.clock), ("time.sleep", mock.Mock())):
            patcher = mock.patch(target, replacement)
            patcher.start()
            self.addCleanup(patcher.stop)
        jitter = mock.patch.object(random, "random", return_value=0.5)
        jitter.start()
        self.addCleanup(jitter.stop)
        assert isinstance(time.sleep, mock.Mock)
        self.sleep = time.sleep
        token = llm_usage.set(LlmUsage())
        self.addCleanup(llm_usage.reset, token)
        self.stream_settings = replace(
            get_settings(environ={"RAG_ENGINE_LLM_STALL_DETECTION": "1"}, dotenv_path=None),
            answer_max_tokens=1000,
            llm_max_retries=5,
            llm_request_timeout_seconds=600,
        )
        self.plain_settings = replace(self.stream_settings, llm_stall_detection=False)

    def waits(self) -> list[float]:
        total: list[float] = []
        for call in self.sleep.call_args_list:
            total.append(call.args[0])
        return total

    def call(self, client: _ParseClient | _Client, settings: Settings, *, deadline: Deadline | None = None) -> TextOutput:
        with (
            mock.patch.object(oci, "_openai_client_for_provider", return_value=client),
            bind_deadline(deadline if deadline is not None else Deadline(600)),
        ):
            return oci._parse_with_retry(
                lambda: oci._openai_parsed([{"role": "user", "content": "合成の質問"}], settings, TextOutput, PROVIDER),
                "synthetic",
                settings,
            )


class SharedBudgetTest(_Base):
    def test_inner_and_outer_retries_share_one_budget(self) -> None:
        """失敗 event・不正出力・無音が混ざっても、送信は合計 6 回で止まる。"""
        failures = [
            _script(1, 200.0, final=FAILED_EVENT),
            _script(1, 200.0, final=_completed_event(INVALID)),
            _script(1, 200.0, raise_at=0),
        ]
        client = _Client(self.clock, failures * 2 + [_script(1, 200.0)])
        with self.assertRaises(oci.LlmStreamStalled):
            self.call(client, self.stream_settings)
        self.assertEqual(len(client.streams), 6)
        self.assertEqual(sum(self.waits()), 15.5)

    def test_replacement_character_is_counted(self) -> None:
        """U+FFFD の検査とやり直しは残し、同じ枠で数える。"""
        client = _Client(self.clock, [_script(1, 200.0, final=_completed_event(REPLACEMENT)) for _ in range(7)])
        with self.assertRaises(oci.InvalidStructuredOutput):
            self.call(client, self.stream_settings)
        self.assertEqual(len(client.streams), 6)

    def test_replacement_character_recovers_within_budget(self) -> None:
        client = _Client(self.clock, [_script(1, 200.0, final=_completed_event(REPLACEMENT)), _script(1, 200.0)])
        self.assertEqual(self.call(client, self.stream_settings).text, "ok")
        self.assertEqual(len(client.streams), 2)

    def test_output_limit_stops_after_transport_retry(self) -> None:
        """通信の再試行は残し、その後の出力上限では追加要求を送らない。"""
        client = _Client(
            self.clock,
            [
                _script(1, 200.0, raise_at=0),
                _script(1, 200.0, final=_incomplete_event()),
                _script(1, 200.0, final=_incomplete_event()),
                _script(1, 200.0),
            ],
        )
        with self.assertRaises(oci.IncompleteResponse):
            self.call(client, self.stream_settings)
        self.assertEqual(len(client.streams), 2)

    def test_transport_errors_are_counted(self) -> None:
        client = _ParseClient([TimeoutError("a")] * 6 + [VALID])
        with self.assertRaises(TimeoutError):
            self.call(client, self.plain_settings)
        self.assertEqual(client.calls, 6)


class _RetriedCheck(TextOutput):
    """最後の試行かを検証の context で受け、最後でなければ不合格にする合成の検査（#5391）。"""

    @model_validator(mode="after")
    def record_attempt(self, info: ValidationInfo) -> "_RetriedCheck":
        final = bool((info.context or {}).get(FINAL_ATTEMPT_CONTEXT_KEY))
        FINAL_ATTEMPTS.append(final)
        if not final:
            raise ValueError("合成の検査で不合格")
        return self


FINAL_ATTEMPTS: list[bool] = []


class FinalAttemptContextTest(_Base):
    """検証の context の最後の試行は、共通の枠が残っていない試行だけ（#5391）。"""

    def setUp(self) -> None:
        super().setUp()
        FINAL_ATTEMPTS.clear()
        self.addCleanup(FINAL_ATTEMPTS.clear)
        self.settings = replace(self.plain_settings, llm_max_retries=1)

    def parse(self, client: _ParseClient | _Client, *, outer: bool = True) -> _RetriedCheck:
        def call() -> _RetriedCheck:
            return oci._openai_parsed([{"role": "user", "content": "合成の質問"}], self.settings, _RetriedCheck, PROVIDER)

        with mock.patch.object(oci, "_openai_client_for_provider", return_value=client), bind_deadline(Deadline(600)):
            return oci._parse_with_retry(call, "synthetic", self.settings) if outer else call()

    def test_the_last_send_within_the_budget_is_the_final_attempt(self) -> None:
        result = self.parse(_ParseClient([VALID, VALID]))
        self.assertEqual(result.text, "ok")
        self.assertEqual(FINAL_ATTEMPTS, [False, True])

    def test_a_transport_retry_that_used_the_budget_makes_the_next_send_final(self) -> None:
        self.parse(_ParseClient([TimeoutError("a"), VALID]))
        self.assertEqual(FINAL_ATTEMPTS, [True])

    def test_a_call_without_the_shared_retry_is_the_final_attempt(self) -> None:
        self.parse(_ParseClient([VALID]), outer=False)
        self.assertEqual(FINAL_ATTEMPTS, [True])


class RetryWaitTest(_Base):
    def test_transport_retries_use_exponential_full_jitter(self) -> None:
        client = _ParseClient([TimeoutError("a"), ConnectionError("b"), VALID])
        self.assertEqual(self.call(client, self.plain_settings).text, "ok")
        self.assertEqual(sum(self.waits()), 1.5)
        self.assertEqual(client.calls, 3)

    def test_stalled_stream_waits_before_the_resend(self) -> None:
        client = _Client(self.clock, [_script(1, 200.0, raise_at=0), _script(1, 200.0)])
        self.assertEqual(self.call(client, self.stream_settings).text, "ok")
        self.assertEqual(sum(self.waits()), 0.5)

    def test_invalid_output_also_uses_jitter(self) -> None:
        """モデルの出力の不合格も他の再試行と同じ jitter の待ちにする。"""
        client = _Client(self.clock, [_script(1, 200.0, final=_completed_event(INVALID)), _script(1, 200.0)])
        self.assertEqual(self.call(client, self.stream_settings).text, "ok")
        self.assertEqual(sum(self.waits()), 0.5)

    def test_cancel_during_the_wait_stops_the_call(self) -> None:
        """待っている間に取り消されたら、残りを待たず、次の送信もしない。"""
        deadline = Deadline(600)
        self.sleep.side_effect = lambda _seconds: deadline.cancel()
        client = _ParseClient([TimeoutError("a"), VALID])
        with self.assertRaises(DeadlineExceeded):
            self.call(client, self.plain_settings, deadline=deadline)
        self.assertEqual(client.calls, 1)
        self.assertEqual(self.sleep.call_count, 1)

    def test_wait_longer_than_the_deadline_is_not_taken(self) -> None:
        client = _ParseClient([TimeoutError("a"), VALID])
        with self.assertRaises(DeadlineExceeded):
            self.call(client, self.plain_settings, deadline=Deadline(0.4))
        self.assertEqual(client.calls, 1)
        self.assertEqual(self.waits(), [])


class RateLimitQueueTest(_Base):
    """流量の制限（429）は、やり直しの枠ではなく順番待ち（`ai_queue`。#7639）で待つ。"""

    def setUp(self) -> None:
        super().setUp()
        queue = self.queue = ai_queue.AiQueue(clock=self.clock, random=lambda: 1.0)
        patcher = mock.patch.object(ai_queue, "_queues", {"stub": queue})
        patcher.start()
        self.addCleanup(patcher.stop)

        def advance(seconds: float) -> None:
            self.clock.now += seconds

        self.sleep.side_effect = advance

    def test_waits_without_using_the_retry_budget(self) -> None:
        """やり直しの枠（0 回）より多く 429 が続いても、待って答える。Retry-After は下限。"""
        client = _ParseClient([_Http429("7"), _Http429(None), _Http429("0"), VALID])
        self.assertEqual(self.call(client, replace(self.plain_settings, llm_max_retries=0)).text, "ok")
        # 7 秒（指示）、4 秒と 8 秒（続いた回数の backoff）。
        self.assertAlmostEqual(sum(self.waits()), 19, delta=1)

    def test_gives_up_after_the_limit_without_another_round(self) -> None:
        """待ちの上限まで待っても 429 なら元の失敗にし、やり直しの枠でもう一度待たない。"""
        client = _ParseClient([_Http429(None)] * 30)
        with self.assertRaises(_Http429):
            self.call(client, self.plain_settings)
        self.assertAlmostEqual(sum(self.waits()), self.queue.max_wait_seconds, delta=1)

    def test_cancel_and_deadline_stop_the_wait(self) -> None:
        for deadline, slept in ((Deadline(5), 5.25), (Deadline(600), 1.0)):
            with self.subTest(slept=slept):
                self.sleep.reset_mock()
                started = self.clock.now

                def advance(
                    seconds: float,
                    deadline: Deadline = deadline,
                    started: float = started,
                    cancel: bool = slept == 1.0,
                ) -> None:
                    self.clock.now += seconds
                    if cancel and self.clock.now - started >= 1.0:
                        deadline.cancel()

                self.sleep.side_effect = advance
                client = _ParseClient([_Http429("30"), VALID])
                with self.assertRaises(DeadlineExceeded):
                    self.call(client, self.plain_settings, deadline=deadline)
                self.assertEqual(client.calls, 1 if slept == 5.25 else 0)
                self.assertLessEqual(sum(self.waits()), slept)


class SilenceOnlyStallTest(_Base):
    def test_slow_output_is_not_cut(self) -> None:
        """出力が流れている間は、遅くても打ち切らない（速さの判定は無い）。"""
        client = _Client(self.clock, [_script(3000, 20.0)])
        self.assertEqual(self.call(client, self.stream_settings).text, "ok")
        self.assertEqual(len(client.streams), 1)

    def test_default_silence_limit_is_applied_to_every_send(self) -> None:
        """無音の既定は 120 秒。基準の学習は無く最初の呼び出しから効き、最後の送信でも無音は止まった扱いにする。"""
        client = _Client(self.clock, [_script(1, 200.0, raise_at=0) for _ in range(6)])
        with self.assertRaises(oci.LlmStreamStalled) as raised:
            self.call(client, self.stream_settings)
        self.assertEqual(raised.exception.reason, "stall_idle")
        self.assertEqual(client.read_timeouts, [120.0] * 6)


if __name__ == "__main__":
    unittest.main()


def test_every_stream_retry_is_numbered_and_jittered(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    import logging

    import httpx
    import pytest
    from openai import APIError

    error = APIError(
        "Upstream Responses stream returned an error event", httpx.Request("POST", "https://stub"), body={"message": "synthetic"}
    )
    clock = _Clock()
    client = _Client(clock, [[(None, error)] for _ in range(7)])
    waits: list[float] = []
    monkeypatch.setattr(time, "monotonic", clock)
    monkeypatch.setattr(time, "sleep", waits.append)
    monkeypatch.setattr(random, "random", lambda: 0.5)
    settings = replace(get_settings(environ={}, dotenv_path=None), llm_stall_detection=True)
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda *args, **kwargs: client)
    with bind_deadline(Deadline(600)), caplog.at_level(logging.INFO, logger=oci.__name__), pytest.raises(oci.LlmStreamFailed):
        oci._parse_with_retry(lambda: oci._openai_parsed([], settings, TextOutput, PROVIDER), "synthetic", settings)
    calls = [r for r in caplog.records if getattr(r, "llm_status", None)]
    assert [vars(r)["llm_attempt"] for r in calls] == [0, 1]
    assert len(client.streams) == 2
    assert sum(waits) == 0.5


def test_embedding_transport_also_uses_jitter_and_retry_after(monkeypatch: pytest.MonkeyPatch) -> None:
    import pytest

    delays: list[float] = []
    monkeypatch.setattr(time, "sleep", delays.append)
    monkeypatch.setattr(random, "random", lambda: 0.5)
    attempts = 0

    def operation() -> Never:
        nonlocal attempts
        attempts += 1
        raise _Http429("3")

    with pytest.raises(_Http429):
        oci._retry_transport(operation, retries=5, initial_wait_seconds=1, max_wait_seconds=16)
    assert attempts == 6
    assert sum(delays) == 30.5


def test_permanent_sdk_stream_error_is_not_resent(monkeypatch: pytest.MonkeyPatch) -> None:
    import httpx
    import pytest
    from openai import APIError

    clock = _Clock()
    error = APIError("synthetic invalid request", httpx.Request("POST", "https://stub"), body={"error": {"code": "invalid_argument"}})
    client = _Client(clock, [[(None, error)], _script(1, 200.0)])
    monkeypatch.setattr(time, "monotonic", clock)
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda *args, **kwargs: client)
    settings = replace(get_settings(environ={}, dotenv_path=None), llm_stall_detection=True)
    with bind_deadline(Deadline(600)), pytest.raises(oci.LlmStreamFailed):
        oci._parse_with_retry(lambda: oci._openai_parsed([], settings, TextOutput, PROVIDER), "synthetic", settings)
    assert len(client.streams) == 1


def test_retry_count_is_configurable_and_defaults_to_one(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(oci, "_wait_before_retry", lambda *_args, **_kwargs: None)
    assert get_settings(environ={}, dotenv_path=None).llm_max_retries == 1
    for retries in (0, 1, 3):
        settings = get_settings(environ={"RAG_ENGINE_LLM_MAX_RETRIES": str(retries)}, dotenv_path=None)
        calls: list[None] = []

        def failing(calls: list[None] = calls) -> Never:
            calls.append(None)
            raise TimeoutError("合成の一時障害")

        with pytest.raises(TimeoutError):
            oci._parse_with_retry(failing, "synthetic", settings)
        assert len(calls) == retries + 1


@pytest.mark.parametrize("shape", ["response.failed", "error"])
@pytest.mark.parametrize(
    ("code", "kind", "sends"),
    [
        # 流量の制限は順番待ち（#7639）が待つので、やり直しの枠では送り直さない。
        ("rate_limit_exceeded", "rate_limited", 1),
        ("server_error", "server_error", 2),
        ("insufficient_quota", "quota_exhausted", 1),
        ("invalid_prompt", "bad_request", 1),
        # code の無い event は種類を推測しない（従来どおり送り直す）。
        (None, "unknown", 2),
    ],
)
def test_the_code_of_a_failed_event_decides_the_kind_and_the_resend(
    monkeypatch: pytest.MonkeyPatch, shape: str, code: str | None, kind: str, sends: int
) -> None:
    """失敗の event の構造化した code を、SDK の例外と同じ分類に渡す（#4855）。"""
    error = SimpleNamespace(code=code, message="synthetic")
    event = (
        SimpleNamespace(type="error", code=code, message="synthetic", param=None)
        if shape == "error"
        else SimpleNamespace(type="response.failed", response=SimpleNamespace(error=error))
    )
    clock = _Clock()
    client = _Client(clock, [_script(1, 200.0, final=event) for _ in range(3)])
    monkeypatch.setattr(time, "monotonic", clock)
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)
    monkeypatch.setattr(oci, "_openai_client_for_provider", lambda *args, **kwargs: client)
    settings = replace(get_settings(environ={}, dotenv_path=None), llm_stall_detection=True)
    with bind_deadline(Deadline(600)), pytest.raises(oci.LlmStreamFailed) as raised:
        oci._parse_with_retry(lambda: oci._openai_parsed([], settings, TextOutput, PROVIDER), "synthetic", settings)
    assert len(client.streams) == sends
    details = structured_failure_details(raised.value)
    assert details["provider_error_kind"] == kind
    assert "provider_http_status" not in details
