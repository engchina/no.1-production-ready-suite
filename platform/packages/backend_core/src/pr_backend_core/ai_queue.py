"""利用者が待つ AI の API の呼び出しを、流量の制限（429）のときに順番に待たせる（#7639・D-7639）。

チャット・検索・SQL 生成の前の確認は、1 人が待つ 1 回の呼び出しで、ほかの人の呼び出しと同じ上限を
分け合う。呼び出しごとにやり直すと、全員が短い間隔で送り直して 429 が続き、失敗で終わる。
この部品は process の中の呼び出しの全体で、次を共有する。

- **待ち**: 429 を受けたら、``Retry-After``（無ければ指数の backoff）の間、どの呼び出しも送らない。
- **同時の数**: 429 で半分（最小 1）に下げ、成功が続いたら 1 つずつ戻す。429 が
  ``RECOVERY_SECONDS`` の間なければ上限を外す（混んでいないときは何も変えない）。
- **順番**: 先に来た呼び出しから送る。429 で送り直す呼び出しも、元の順番のまま待つ。
- **待ちの上限**: 1 回の呼び出しの待ちの合計は ``MAX_WAIT_SECONDS`` まで。超えたら順番を待たずに
  1 回だけ送り、それも 429 なら元の例外のまま終える（利用者への案内は今までと同じ）。

待っている間だけ span ``gen_ai.rate_limit_wait`` を記録する。画面の処理の経過は span の写し
（#3226）なので、「順番待ち」として出る。断られて送り直す呼び出しの span は、失敗ではなく
``skipped`` にする（``observed_span``）。MCP の呼び出しの中なら、進み具合としても知らせる。

呼び出しは ``queued``（同期）か ``queued_async`` に、1 回の送信の関数を渡す。429 のほかの失敗の扱い
（再試行・案内）は呼ぶ側のまま。429 を呼ぶ側や SDK がやり直さないようにする（``waits_for_turn`` で
分ける。openai SDK は応答の header ``x-should-retry: false``）。

一括の処理（取込・品質評価など）は ``bounded_calls`` の実行器が件の単位で待つので、その中の
呼び出しはここでは待たずにそのまま送る（``in_bounded_call``）。

ponytail: 上限は process ごとに数える。process を分けても、それぞれが 429 を見て下げる。製品の間で
順番まで揃える必要が出たら、DB か外の仕組みで共有する。
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import logging
import math
import random as _random
import threading
import time
from collections.abc import Awaitable, Callable, Iterator
from urllib.parse import urlsplit

from .bounded_calls import (
    QUEUE_WAIT_LEFT,
    ClassifiedError,
    ErrorKind,
    classify_error,
    in_bounded_call,
    will_wait_for_turn,
)
from .mcp import report_tool_progress
from .observability.tracing import observed_span

logger = logging.getLogger(__name__)

RATE_LIMIT_WAIT_SPAN = "gen_ai.rate_limit_wait"
WAITING_MESSAGE = "AI の API が混み合っているため、順番を待っています"

# 1 回の呼び出しの待ちの合計の上限（秒）。分ごとの上限が戻るのを数回待てる長さ。
MAX_WAIT_SECONDS = 180.0
# 429 の後の待ち（``Retry-After`` が無いとき）の最初と最大（秒）。
BACKOFF_BASE_SECONDS = 2.0
BACKOFF_MAX_SECONDS = 30.0
# 429 がこの間なければ、同時の数の上限を外す（秒）。
RECOVERY_SECONDS = 120.0
# 待っている間に、順番・期限・取消を確かめる間隔（秒）。
TICK_SECONDS = 0.25


class AiQueue:
    """1 つの送信先（API の host）への呼び出しの順番（process で共有。thread safe）。"""

    def __init__(
        self,
        *,
        max_wait_seconds: float = MAX_WAIT_SECONDS,
        clock: Callable[[], float] = time.monotonic,
        random: Callable[[], float] = _random.random,
    ) -> None:
        self.max_wait_seconds = max_wait_seconds
        self.clock = clock
        self._random = random
        self._lock = threading.Lock()
        self._tickets = itertools.count()
        self._waiting: set[int] = set()
        self._in_flight = 0
        self._limit: int | None = None  # None は上限なし（混んでいない）
        self._pause_until = -math.inf
        self._decrease_guard_until = -math.inf
        self._limited_at = -math.inf
        self._streak = 0
        self._successes = 0

    @property
    def limit(self) -> int | None:
        return self._limit

    def turn(self) -> AiTurn:
        """1 回の呼び出しの順番を作る（送り直しも同じ順番を使う）。"""
        return AiTurn(self, next(self._tickets))

    def _try_enter(self, ticket: int, *, force: bool) -> bool:
        with self._lock:
            now = self.clock()
            if (
                self._limit is not None
                and now - max(self._limited_at, self._pause_until) >= RECOVERY_SECONDS
            ):
                self._limit, self._streak = None, 0
            self._waiting.add(ticket)
            blocked = (
                now < self._pause_until
                or (self._limit is not None and self._in_flight >= self._limit)
                or (self._limit is not None and ticket != min(self._waiting))
            )
            if blocked and not force:
                return False
            self._waiting.discard(ticket)
            self._in_flight += 1
            return True

    def _leave(self, ticket: int) -> None:
        with self._lock:
            self._waiting.discard(ticket)

    def _release(self) -> None:
        with self._lock:
            self._in_flight -= 1

    def _succeeded(self) -> None:
        with self._lock:
            self._in_flight -= 1
            self._streak = 0
            if self._limit is None:
                return
            self._successes += 1
            if self._successes >= self._limit:
                self._limit, self._successes = self._limit + 1, 0

    def _limited(self, info: ClassifiedError) -> None:
        with self._lock:
            now = self.clock()
            in_flight = self._in_flight
            self._in_flight -= 1
            self._limited_at = now
            self._successes = 0
            # 同じ混雑で続けて返る 429（すでに送っていた分）では、もう一度下げない。
            if now >= self._decrease_guard_until:
                current = in_flight if self._limit is None else min(self._limit, in_flight)
                self._limit = math.ceil(current / 2)
                self._streak += 1
            cap = min(BACKOFF_MAX_SECONDS, BACKOFF_BASE_SECONDS * 2.0 ** (self._streak - 1))
            # 半分は必ず待つ（Retry-After: 0 でもすぐ送り直さない）。サーバーの指示は下限。
            delay = max(info.retry_after or 0.0, cap * (0.5 + 0.5 * self._random()))
            self._pause_until = max(self._pause_until, now + min(delay, self.max_wait_seconds))
            self._decrease_guard_until = self._pause_until
            limit = self._limit
        logger.warning(
            "ai_queue_rate_limited",
            extra={"concurrency": limit, "delay_seconds": round(delay, 3)},
        )


class AiTurn:
    """1 回の呼び出しの順番。``wait`` で順番を取り、結果を ``succeeded`` / ``failed`` で返す。"""

    def __init__(self, queue: AiQueue, ticket: int) -> None:
        self._queue = queue
        self._ticket = ticket
        self._waited = 0.0
        self._last = False
        self._held = False

    @property
    def wait_left(self) -> float:
        """残りの待ち（秒）。上限の後の最後の 1 回は負（``QUEUE_WAIT_LEFT``）。"""
        return -1.0 if self._last else self._queue.max_wait_seconds - self._waited

    def _enter(self) -> bool:
        self._last = self._waited >= self._queue.max_wait_seconds
        self._held = self._queue._try_enter(self._ticket, force=self._last)
        return self._held

    @contextlib.contextmanager
    def _waiting(self) -> Iterator[None]:
        report_tool_progress(WAITING_MESSAGE)
        try:
            with observed_span(RATE_LIMIT_WAIT_SPAN):
                yield
        finally:
            self._queue._leave(self._ticket)

    def wait(self, *, check: Callable[[], object] | None = None) -> None:
        """順番が来るまで待つ。``check`` は期限・取消で例外を出す関数（待つ間くり返し呼ぶ）。"""
        if self._enter():
            return
        with self._waiting():
            while True:
                if check is not None:
                    check()
                started = self._queue.clock()
                time.sleep(TICK_SECONDS)
                self._waited += self._queue.clock() - started
                if self._enter():
                    return

    async def wait_async(self) -> None:
        """``wait`` と同じ（event loop を止めない。取消は task の取消で届く）。"""
        if self._enter():
            return
        with self._waiting():
            while True:
                started = self._queue.clock()
                await asyncio.sleep(TICK_SECONDS)
                self._waited += self._queue.clock() - started
                if self._enter():
                    return

    def succeeded(self) -> None:
        if self._held:
            self._held = False
            self._queue._succeeded()

    def failed(self, exc: BaseException) -> bool:
        """失敗を伝える。流量の制限で、まだ待てるなら True（``wait`` からやり直す）。"""
        if not self._held:
            return False
        self._held = False
        info = classify_error(exc) if isinstance(exc, Exception) else None
        if info is None or info.kind is not ErrorKind.RATE_LIMITED:
            self._queue._release()
            return False
        self._queue._limited(info)
        token = QUEUE_WAIT_LEFT.set(self.wait_left)
        try:
            return will_wait_for_turn(exc)
        finally:
            QUEUE_WAIT_LEFT.reset(token)


_queues: dict[str, AiQueue] = {}
_queues_lock = threading.Lock()


def ai_queue(endpoint: str | None) -> AiQueue:
    """送信先の API の順番（host ごとに 1 つ。上限は接続先ごとに別なので混ぜない）。"""
    key = urlsplit(endpoint or "").netloc.rpartition("@")[2].lower()
    with _queues_lock:
        return _queues.setdefault(key, AiQueue(max_wait_seconds=MAX_WAIT_SECONDS))


def waits_for_turn(exc: BaseException) -> bool:
    """この失敗の待ちを ``queued`` が受け持つか（真なら、呼ぶ側の再試行の対象にしない）。"""
    return not in_bounded_call() and classify_error(exc).kind is ErrorKind.RATE_LIMITED


def queued[T](
    endpoint: str | None, send: Callable[[], T], *, check: Callable[[], object] | None = None
) -> T:
    """``send`` を順番に呼ぶ（同期）。``check`` は待っている間に期限・取消を確かめる関数。"""
    if in_bounded_call():
        return send()
    turn = ai_queue(endpoint).turn()
    while True:
        turn.wait(check=check)
        try:
            token = QUEUE_WAIT_LEFT.set(turn.wait_left)
            try:
                result = send()
            finally:
                QUEUE_WAIT_LEFT.reset(token)
        except BaseException as exc:
            if turn.failed(exc):
                continue
            raise
        turn.succeeded()
        return result


async def queued_async[T](
    endpoint: str | None,
    send: Callable[[], Awaitable[T]],
    *,
    on_retry: Callable[[], object] | None = None,
) -> T:
    """``send`` を順番に呼ぶ（event loop の中）。``on_retry`` は送り直す前に呼ぶ関数。"""
    if in_bounded_call():
        return await send()
    turn = ai_queue(endpoint).turn()
    while True:
        await turn.wait_async()
        try:
            token = QUEUE_WAIT_LEFT.set(turn.wait_left)
            try:
                result = await send()
            finally:
                QUEUE_WAIT_LEFT.reset(token)
        except BaseException as exc:
            if turn.failed(exc):
                if on_retry is not None:
                    on_retry()
                continue
            raise
        turn.succeeded()
        return result
