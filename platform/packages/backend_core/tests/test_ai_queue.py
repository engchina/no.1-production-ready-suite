"""流量の制限（429）の順番待ち（#7639・D-7639）。"""

from __future__ import annotations

import asyncio
import threading
import time
from types import SimpleNamespace

import pytest

from pr_backend_core import ai_queue as module
from pr_backend_core.ai_queue import AiQueue, queued, queued_async, waits_for_turn
from pr_backend_core.bounded_calls import (
    QUEUE_WAIT_LEFT,
    BoundedCaller,
    BoundedCallFailed,
    SyncBoundedCaller,
)
from pr_backend_core.observability.model_usage import ModelUsageCollector
from pr_backend_core.observability.tracing import observed_span, operation_trace


class RateLimited(Exception):
    status_code = 429

    def __init__(self, retry_after: str | None = None) -> None:
        super().__init__("429")
        self.response = SimpleNamespace(
            status_code=429, headers={"retry-after": retry_after} if retry_after else {}
        )


class Clock:
    """時計と sleep（実時間で待たない）。"""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds

    async def asleep(self, seconds: float) -> None:
        self.now += seconds
        await REAL_SLEEP(0)


REAL_SLEEP = asyncio.sleep


@pytest.fixture
def queue(monkeypatch: pytest.MonkeyPatch) -> tuple[AiQueue, Clock]:
    clock = Clock()
    made = AiQueue(clock=clock, random=lambda: 1.0)
    monkeypatch.setattr(module, "_queues", {"host": made})
    monkeypatch.setattr(time, "sleep", clock.sleep)
    monkeypatch.setattr(asyncio, "sleep", clock.asleep)
    return made, clock


def test_rate_limited_call_waits_then_succeeds(queue: tuple[AiQueue, Clock]) -> None:
    made, clock = queue
    results: list[object] = [RateLimited("20"), RateLimited(), "ok"]

    def send() -> object:
        assert QUEUE_WAIT_LEFT.get() is not None  # SDK に 429 をやり直させない印
        value = results.pop(0)
        if isinstance(value, Exception):
            raise value
        return value

    assert queued("https://host/v1", send) == "ok"
    # Retry-After の 20 秒と、次の backoff（2 回目なので 4 秒）を待つ。
    assert 24 <= clock.now - 1000 < 26
    assert made.limit == 2  # 1 に下げた後、成功で 1 つ戻す
    assert QUEUE_WAIT_LEFT.get() is None


def test_wait_has_an_upper_limit_and_keeps_the_original_error(
    queue: tuple[AiQueue, Clock],
) -> None:
    _, clock = queue
    calls = 0

    def send() -> None:
        nonlocal calls
        calls += 1
        raise RateLimited

    with pytest.raises(RateLimited):
        queued("https://host/v1", send)
    assert module.MAX_WAIT_SECONDS <= clock.now - 1000 < module.MAX_WAIT_SECONDS + 1
    assert calls < 15


def test_refused_calls_are_recorded_as_waiting_not_as_failures(
    queue: tuple[AiQueue, Clock],
) -> None:
    """処理の経過には「順番待ち」を出し、送り直す呼び出しを失敗にしない。上限の後の 429 は失敗。"""

    def send() -> None:
        with observed_span("gen_ai.chat"):
            raise RateLimited

    with operation_trace("run", operation_id="run-1") as summary, pytest.raises(RateLimited):
        queued("https://host/v1", send)
    assert [(span.operation_name, span.status) for span in summary.spans[1:3]] == [
        ("gen_ai.chat", "skipped"),
        ("gen_ai.rate_limit_wait", "done"),
    ]

    # 待ちの上限の後の 1 回も、残りの待ちより長い Retry-After も、送り直さないので失敗。
    def far() -> None:
        with observed_span("gen_ai.chat"):
            raise RateLimited("3600")

    with operation_trace("run", operation_id="run-3") as summary, pytest.raises(RateLimited):
        queued("https://host/v1", far)
    assert [s.status for s in summary.spans if s.operation_name == "gen_ai.chat"] == ["failed"]

    queue[0].max_wait_seconds = 0
    with operation_trace("run", operation_id="run-2") as summary, pytest.raises(RateLimited):
        queued("https://host/v1", send)
    assert [span.status for span in summary.spans if span.operation_name == "gen_ai.chat"] == [
        "failed"
    ]


def test_longer_retry_after_than_the_limit_fails_at_once(queue: tuple[AiQueue, Clock]) -> None:
    _, clock = queue

    def send() -> None:
        raise RateLimited("600")

    with pytest.raises(RateLimited):
        queued("https://host/v1", send)
    assert clock.now == 1000


def test_other_failures_are_not_retried_and_release_the_turn(
    queue: tuple[AiQueue, Clock],
) -> None:
    made, clock = queue
    for error in (ValueError("x"), KeyboardInterrupt()):

        def send(error: BaseException = error) -> None:
            raise error

        with pytest.raises(type(error)):
            queued("https://host/v1", send)
    assert clock.now == 1000
    assert made._in_flight == 0
    assert made.limit is None


def test_deadline_stops_the_wait(queue: tuple[AiQueue, Clock]) -> None:
    made, clock = queue

    class Expired(Exception):
        pass

    def check() -> None:
        if clock.now >= 1005:
            raise Expired

    def send() -> None:
        raise RateLimited("60")

    with pytest.raises(Expired):
        queued("https://host/v1", send, check=check)
    assert made._waiting == set()  # 抜けた呼び出しが、後ろの順番を塞がない


def test_earlier_calls_go_first_and_concurrency_is_limited(queue: tuple[AiQueue, Clock]) -> None:
    made, _ = queue
    order: list[int] = []
    active = 0
    highest = 0
    limited = {0, 1, 2, 3}

    async def call(index: int) -> None:
        async def send() -> None:
            nonlocal active, highest
            await REAL_SLEEP(0)
            if index in limited:
                limited.discard(index)
                raise RateLimited
            active += 1
            highest = max(highest, active)
            for _ in range(3):
                await REAL_SLEEP(0)
            active -= 1
            order.append(index)

        await queued_async("https://host/v1", send)

    async def run() -> None:
        await asyncio.gather(*(call(index) for index in range(4)))

    asyncio.run(run())
    assert order == [0, 1, 2, 3]
    assert highest <= 2  # 4 本の同時から半分に下げた
    assert made._in_flight == 0


def test_limit_is_lifted_after_a_quiet_period(queue: tuple[AiQueue, Clock]) -> None:
    made, clock = queue
    turn = made.turn()
    turn.wait()
    assert turn.failed(RateLimited())
    assert made.limit == 1
    clock.now += module.BACKOFF_BASE_SECONDS + module.RECOVERY_SECONDS
    made.turn().wait()
    assert made.limit is None


def test_long_wait_does_not_lift_the_limit_before_it_ends(queue: tuple[AiQueue, Clock]) -> None:
    """回復の時計は、待ちが明けてから進む（長い Retry-After の後に全員で一斉に送らない）。"""
    made, clock = queue
    turn = made.turn()
    turn.wait()
    assert turn.failed(RateLimited("150"))
    clock.now += 151
    made.turn().wait()
    assert made.limit == 1


def test_refused_calls_are_not_counted_as_usage(queue: tuple[AiQueue, Clock]) -> None:
    """断られて送り直した呼び出しは、利用量の回数と欠測に数えない。"""
    usage = ModelUsageCollector()
    results: list[int] = [429, 200]

    def send() -> None:
        with observed_span("gen_ai.chat", attributes={"gen_ai.request.model": "m"}) as span:
            if results.pop(0) == 429:
                raise RateLimited
            span.set_attributes({"gen_ai.usage.input_tokens": 3, "gen_ai.usage.output_tokens": 2})

    with operation_trace("run", operation_id="run-1", listener=usage.observe):
        queued("https://host/v1", send)
    found = usage.summary()
    assert found is not None
    assert (found.requests, found.total_tokens, found.measurement) == (1, 5, "complete")


def test_cancelled_wait_leaves_the_queue(queue: tuple[AiQueue, Clock]) -> None:
    made, _ = queue
    blocker = made.turn()
    blocker.wait()
    assert blocker.failed(RateLimited("60"))

    async def run() -> None:
        async def send() -> None:
            raise AssertionError("送らない")

        task = asyncio.create_task(queued_async("https://host/v1", send))
        await REAL_SLEEP(0)
        await REAL_SLEEP(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
    assert made._waiting == set()


def test_bounded_calls_do_not_wait_twice(queue: tuple[AiQueue, Clock]) -> None:
    """一括の処理の中では待たず、429 の待ちは実行器が受け持つ。"""
    made, _ = queue
    seen: list[bool] = []

    def send() -> None:
        raise RateLimited

    def attempt(_: object) -> None:
        seen.append(waits_for_turn(RateLimited()))
        queued("https://host/v1", send)

    async def bounded() -> None:
        caller = BoundedCaller("t")
        with pytest.raises(BoundedCallFailed):
            await caller.call(lambda a: asyncio.to_thread(attempt, a), idempotent=False)

    asyncio.run(bounded())
    with SyncBoundedCaller(BoundedCaller("t")) as bridge, pytest.raises(BoundedCallFailed):
        bridge.call(attempt, idempotent=False)
    assert seen == [False, False]
    assert made.limit is None
    assert waits_for_turn(RateLimited())


def test_each_host_has_its_own_queue(queue: tuple[AiQueue, Clock]) -> None:
    made, _ = queue
    assert module.ai_queue("https://HOST/other") is made
    assert module.ai_queue("https://another/v1") is not made


def test_threads_share_the_limit() -> None:
    """thread から同時に呼んでも、数え方がずれない（実時間）。"""
    made = AiQueue()
    done = threading.Barrier(8)

    def work() -> None:
        done.wait()
        for _ in range(50):
            turn = made.turn()
            turn.wait()
            turn.succeeded()

    threads = [threading.Thread(target=work) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert made._in_flight == 0
