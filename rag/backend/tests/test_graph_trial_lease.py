"""実行中の試行、時間切れ、失効後の再取得をモデルなしで確認する。"""

import asyncio
import threading
from typing import Any
from unittest.mock import Mock

import pytest

from app.api.routes import knowledge_graph_trials as api
from app.clients import graph_limits
from app.clients import graph_trial_store as store
from app.clients.graph_job_store import BuildConflict
from app.schemas.graph_trials import Operation


@pytest.mark.parametrize("operation", ["suggestions", "previews"])
def test_lease_cannot_be_reclaimed(monkeypatch: pytest.MonkeyPatch, operation: Operation) -> None:
    trial = store.Trial("k", "a", "j", "t", Mock())
    trial.sample.estimate.operation = operation
    query = Mock(side_effect=[1, 0, 0])
    monkeypatch.setattr(store, "_execute_count", query)
    release = Mock()
    monkeypatch.setattr(graph_limits, "release", release)
    trial.renew(Mock())
    with pytest.raises(BuildConflict):
        trial.renew(Mock())
    with pytest.raises(BuildConflict):
        trial.finish(Mock(), success=True)
    release.assert_not_called()
    for call in query.call_args_list:
        sql, args = call.args[1:]
        assert "lease_until>SYSTIMESTAMP" in sql
        assert "lease_token=:token" in sql
        assert "state='RUNNING'" in sql
        assert args["actor"] == "a" and args["token"] == "t"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mode", ["ok", "lost", "timeout", "cancel", "error", "expired", "transient"]
)
async def test_trial_owner_waits_for_thread(monkeypatch: pytest.MonkeyPatch, mode: str) -> None:
    db = Mock()
    trial = Mock()
    trial.sample.policy.timeout_seconds = 0.02 if mode == "timeout" else 60
    started = threading.Event()
    transient = threading.Event()
    unblock = threading.Event()
    loop = asyncio.get_running_loop()
    renewed = asyncio.Event()

    result = Mock()

    def run(*args: Any) -> Any:
        started.set()
        if not unblock.wait(timeout=5):
            raise AssertionError
        if mode == "error":
            raise ConnectionError
        return result

    def renew(conn: Any) -> None:
        if mode == "expired":
            raise BuildConflict
        if started.is_set():
            if mode == "transient" and not transient.is_set():
                transient.set()
                raise ConnectionError
            loop.call_soon_threadsafe(renewed.set)
            if mode == "lost":
                raise BuildConflict

    async def tx(op: Any) -> Any:
        return op(Mock())

    trial.renew.side_effect = renew
    db._run_transaction = tx
    invoke = Mock(side_effect=run)
    monkeypatch.setattr(api, "extract", invoke)
    task = asyncio.create_task(api._leased_extract(trial, db, interval=0.002))
    if mode == "expired":
        with pytest.raises(BuildConflict):
            await task
        invoke.assert_not_called()
        return
    try:
        await asyncio.wait_for(renewed.wait(), timeout=2)
        if mode == "cancel":
            task.cancel()
        if mode in ("timeout", "cancel"):
            await asyncio.sleep(0.04)
            assert trial.renew.call_count > 2
        assert not task.done()
        db.open_dedicated_connection.return_value.close.assert_not_called()
    finally:
        unblock.set()
    if mode == "transient":
        assert transient.is_set() and trial.renew.call_count >= 3
    if mode in ("ok", "transient"):
        assert await task is result
    else:
        failure = {
            "timeout": TimeoutError,
            "cancel": asyncio.CancelledError,
            "lost": BuildConflict,
            "error": ConnectionError,
        }[mode]
        with pytest.raises(failure):
            await task
    invoke.assert_called_once()
    db.open_dedicated_connection.return_value.close.assert_called_once()
