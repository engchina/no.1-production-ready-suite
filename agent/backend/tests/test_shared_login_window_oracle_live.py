"""製品間で共通のログイン制限を別接続から確かめる。"""

from __future__ import annotations

import os
import secrets
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from pr_system_settings.auth.login_throttle import (
    LoginAttempt,
    LoginThrottle,
    LoginThrottleLimits,
    OracleLoginAttemptStore,
)

from app.oracle_connection import connect_platform_oracle

pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1", reason="隔離した Oracle でのみ実行する"
)


class Window:
    def __init__(self) -> None:
        self.secret = secrets.token_urlsafe(36)
        self.user = uuid4().hex
        self.db = OracleLoginAttemptStore(connect_platform_oracle)
        self.attempts: list[LoginAttempt] = []
        self.forgiven: list[str] = []

    def worker(self) -> LoginThrottle:
        return LoginThrottle(
            shared_store=self.db, key_secret=self.secret, shared_timeout_seconds=15
        )

    def start(
        self,
        *,
        worker: LoginThrottle | None = None,
        user: str | None = None,
        ip: str = "192.0.2.1",
        login: int = 2,
        network: int = 4,
    ) -> LoginAttempt:
        probe = (worker or self.worker()).begin(
            user or self.user, ip, LoginThrottleLimits(login, network, 600)
        )
        self.attempts.append(probe)
        if probe.retry_after_seconds is None and probe.key_hashes:
            assert probe.store is self.db
        return probe

    def age(self, probe: LoginAttempt, seconds: int) -> None:
        with connect_platform_oracle() as conn, conn.cursor() as cur:
            cur.execute(
                "UPDATE PLATFORM_LOGIN_ATTEMPTS SET "
                "ATTEMPTED_AT=SYS_EXTRACT_UTC(SYSTIMESTAMP)-NUMTODSINTERVAL(:n,'SECOND') "
                "WHERE ATTEMPT_ID=:id",
                n=seconds,
                id=probe.attempt_id,
            )
            assert cur.rowcount == len(probe.key_hashes)
            conn.commit()


@pytest.fixture
def window() -> Iterator[Window]:
    w = Window()
    try:
        yield w
    finally:
        with connect_platform_oracle() as conn, conn.cursor() as cur:
            if w.attempts:
                cur.executemany(
                    "DELETE FROM PLATFORM_LOGIN_ATTEMPTS WHERE ATTEMPT_ID=:1",
                    [(a.attempt_id,) for a in w.attempts],
                )
            if w.forgiven:
                cur.executemany(
                    "DELETE FROM PLATFORM_LOGIN_ATTEMPTS WHERE KEY_HASH=:1",
                    [(key,) for key in w.forgiven],
                )
            conn.commit()


def test_other_worker_counts_pending_check(window: Window) -> None:
    first = window.start(login=1)
    assert window.start(login=1).retry_after_seconds
    window.worker().cancel(first)
    assert window.start(login=1).retry_after_seconds is None


def test_account_normalization_across_instances(window: Window) -> None:
    window.start(user="  " + window.user.upper() + " ", login=1)
    assert window.start(login=1).retry_after_seconds


def test_network_limit_aggregates_distinct_accounts(window: Window) -> None:
    window.start(network=1)
    assert window.start(network=1, user=uuid4().hex).retry_after_seconds
    assert window.start(network=1, ip="192.0.2.2").retry_after_seconds is None


def test_account_limit_does_not_consume_other_addresses(window: Window) -> None:
    window.start(login=1, network=0)
    assert window.start(login=1, network=0).retry_after_seconds
    assert window.start(login=1, network=0, ip="192.0.2.2").retry_after_seconds is None


def test_denials_do_not_lengthen_the_window(window: Window) -> None:
    first = window.start(login=1)
    window.age(first, 480)
    for _ in range(2):
        wait = window.start(login=1).retry_after_seconds
        assert wait and 0 < wait <= 120
    rows = window.db.recent(first.key_hashes, 600)
    assert all(
        [row.attempt_id for row in rows[key]] == [first.attempt_id] for key in first.key_hashes
    )


def test_success_clears_account_but_retains_prior_network_failure(window: Window) -> None:
    window.start()
    window.worker().record_success(window.start())
    assert window.start(network=1, user=uuid4().hex).retry_after_seconds
    assert window.start(login=1).retry_after_seconds is None


def test_success_does_not_clear_peer_account(window: Window) -> None:
    window.start()
    window.worker().record_success(window.start(user=uuid4().hex))
    assert window.start(login=1).retry_after_seconds


def test_cancellation_only_releases_owned_reservation(window: Window) -> None:
    old = window.start()
    newer = window.start()
    window.worker().cancel(old)
    window.worker().cancel(old)
    rows = window.db.recent(newer.key_hashes, 600)
    assert [r.attempt_id for r in rows[newer.login_key_hash]] == [newer.attempt_id]


def test_only_expired_slots_are_reused(window: Window) -> None:
    first = window.start()
    window.start()
    window.age(first, 601)
    assert window.start().retry_after_seconds is None
    assert window.start().retry_after_seconds


def test_slowest_limit_controls_retry(window: Window) -> None:
    window.age(window.start(), 480)
    window.start(user=uuid4().hex)
    wait = window.start(login=1, network=1).retry_after_seconds
    assert wait and 120 < wait <= 600


def test_disabled_limits_leave_no_rows(window: Window) -> None:
    free = window.start(login=0, network=0)
    assert not free.key_hashes
    with connect_platform_oracle() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT COUNT(*) FROM PLATFORM_LOGIN_ATTEMPTS WHERE ATTEMPT_ID=:id", id=free.attempt_id
        )
        assert cur.fetchone() == (0,)


def test_parallel_workers_never_admit_more_than_limit(window: Window) -> None:
    initial = window.start()
    assert initial.retry_after_seconds is None
    window.worker().cancel(initial)
    gate = Barrier(4)

    def reserve(_: int) -> LoginAttempt:
        gate.wait(timeout=10)
        return window.start()

    with ThreadPoolExecutor(4) as pool:
        probes = list(pool.map(reserve, range(4)))
    accepted = {p.attempt_id for p in probes if p.retry_after_seconds is None}
    assert len(accepted) <= 2
    rows = window.db.recent(probes[0].key_hashes, 600)
    for key in probes[0].key_hashes:
        assert {r.attempt_id for r in rows[key]} == accepted


def test_new_worker_restores_persisted_limit_after_memory_reset(window: Window) -> None:
    worker = window.worker()
    probe = window.start(worker=worker)
    worker.record_failure(probe)
    worker.reset()
    assert window.start(login=1).retry_after_seconds


def test_admin_release_reaches_other_workers_but_keeps_network_count(window: Window) -> None:
    """管理者の解除は別の製品・worker にも効き、ほかの ID と送信元 IP の回数は戻さない（#7945）。"""
    other = uuid4().hex
    first = window.start(login=1)
    window.start(user=other, login=1)
    window.age(first, 60)
    assert window.start(login=1).retry_after_seconds
    window.worker().forgive([window.user.upper()])
    window.forgiven.append(first.forgiven_key_hash)

    assert window.start(login=1, network=3).retry_after_seconds is None
    # 解除の後の試行は、また数える。
    assert window.start(login=1, network=0).retry_after_seconds
    assert window.start(user=other, login=1, network=0).retry_after_seconds
    assert window.start(user=uuid4().hex, network=3).retry_after_seconds
