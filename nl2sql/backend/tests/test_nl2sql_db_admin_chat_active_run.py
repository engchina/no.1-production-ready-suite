"""DB 管理チャットの同じターンの実行は 1 つだけ（D-7609。memory の保存先と偽の Oracle adapter）。"""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import HTTPException
from test_nl2sql_db_admin_chat import _catalog_service, _FakeAdapter, _FakeEnterpriseAi
from test_nl2sql_db_admin_chat_history import ALICE, _answer, _http, _Names, _send

from app.features.nl2sql import router
from app.features.nl2sql import service as service_module
from app.features.nl2sql.models import (
    DbAdminChatActiveRun,
    DbAdminChatPlanUpdateRequest,
    DbAdminChatTurnExecuteRequest,
)
from app.features.nl2sql.service import _db_admin_chat_turn_outcome


@pytest.fixture
def chat(monkeypatch: pytest.MonkeyPatch) -> Any:
    """サービス・偽の Oracle adapter・偽のモデル。"""
    adapter = _FakeAdapter([{"index": 1, "statement_type": "DELETE", "status": "success"}])
    ai = _FakeEnterpriseAi([])
    service = _catalog_service(adapter, ai)
    monkeypatch.setattr(router, "nl2sql_service", service)
    monkeypatch.setattr(router, "get_security_service", lambda: _Names())
    return service, adapter, ai


def _execute(sent: Any, **kwargs: Any) -> Any:
    return router.db_admin_chat_execute(
        DbAdminChatTurnExecuteRequest(
            conversation_id=sent.conversation.id,
            turn_id=sent.turn.turn_id,
            confirmation="ADMIN_EXECUTE",
            **kwargs,
        ),
        _http(ALICE),
    ).data


def _turn(sent: Any) -> Any:
    data = router.get_db_admin_chat(sent.conversation.id, _http(ALICE)).data
    assert data is not None
    return data.turns[0]


def _replace(sent: Any, sql: str, index: int) -> Any:
    return router.replace_db_admin_chat_turn_sql(
        sent.conversation.id,
        sent.turn.turn_id,
        DbAdminChatPlanUpdateRequest(sql=sql, statement_index=index),
        _http(ALICE),
    ).data


@pytest.fixture
def sent(chat: Any) -> Any:
    """2 つの変更の文を持つターン。"""
    _service, _adapter, ai = chat
    ai.responses.append(
        _answer(
            "DELETE FROM APP.ITEM_STOCK WHERE QTY = 0;\nDELETE FROM APP.ITEM_STOCK WHERE QTY = 1"
        )
    )
    return _send(ALICE, "0 と 1 の行を消す")


class _Held:
    """DB の実行を入口で止める。`running` の中は 1 つ目の実行が動いている。"""

    def __init__(self, adapter: Any, monkeypatch: pytest.MonkeyPatch) -> None:
        self.calls = 0
        self.entered, self.release = threading.Event(), threading.Event()
        self.error: Exception | None = None
        for name in ("execute_admin_script", "execute_admin_statements"):
            monkeypatch.setattr(adapter, name, self._wrap(getattr(adapter, name)))

    def _wrap(self, original: Any) -> Any:
        def call(*args: Any, **kwargs: Any) -> Any:
            self.calls += 1
            self.entered.set()
            assert self.release.wait(10)
            if self.error is not None:
                raise self.error
            return original(*args, **kwargs)

        return call

    @contextmanager
    def running(self, sent: Any, **kwargs: Any) -> Iterator[Future[Any]]:
        with ThreadPoolExecutor(1) as pool:
            future = pool.submit(_execute, sent, **kwargs)
            try:
                assert self.entered.wait(10)
                yield future
            finally:
                self.release.set()


@pytest.fixture
def held(chat: Any, monkeypatch: pytest.MonkeyPatch) -> _Held:
    return _Held(chat[1], monkeypatch)


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ({"statement_index": 1}, {"statement_index": 1}),
        ({"statement_index": 1}, {"statement_index": 2}),
        ({"mode": "all"}, {"mode": "all"}),
        ({"mode": "all"}, {"statement_index": 1}),
    ],
    ids=["same-statement", "other-statement", "all-all", "all-statement"],
)
def test_overlapping_run_is_refused(
    sent: Any, held: _Held, first: dict[str, Any], second: dict[str, Any]
) -> None:
    with held.running(sent, **first) as future:
        with pytest.raises(HTTPException) as refused:
            _execute(sent, **second)
        assert refused.value.status_code == 409 and "実行中です" in refused.value.detail
        run = _turn(sent).active_run
        assert run.status == "running" and run.statement_index == first.get("statement_index")
    assert future.result().batch_id == run.batch_id
    assert held.calls == 1
    # 終わったら印は消え、利用者が選んだ「もう一度実行」はできる。
    assert _turn(sent).active_run is None
    _execute(sent, **second)
    assert held.calls == 2


def test_both_summaries_remain_when_statements_run_in_turn(sent: Any) -> None:
    _execute(sent, statement_index=1)
    _execute(sent, statement_index=2)
    assert [item.index for item in _turn(sent).statement_executions] == [1, 2]


def test_sql_is_not_replaced_while_running(sent: Any, held: _Held) -> None:
    with held.running(sent, statement_index=1):
        with pytest.raises(HTTPException) as refused:
            _replace(sent, "DELETE FROM APP.ITEM_STOCK WHERE QTY = 99", 2)
        assert refused.value.status_code == 409
    _replace(sent, "DELETE FROM APP.ITEM_STOCK WHERE QTY = 99", 2)
    turn = _turn(sent)
    assert turn.revision == 1 and "QTY = 99" in turn.plan.statements[1].sql
    # 変わらない文 1 の要約は残る。
    assert [item.index for item in turn.statement_executions] == [1]


@pytest.mark.parametrize("operation", ["execute", "replace"])
def test_sql_changed_after_reading_is_refused(
    chat: Any,
    sent: Any,
    held: _Held,
    monkeypatch: pytest.MonkeyPatch,
    operation: str,
) -> None:
    """読んだ後に別の画面が SQL を直したら、古い SQL を実行せず、直した SQL も戻さない。"""
    store = chat[0]._db_admin_chat_store
    original = store.get_turn
    done: list[bool] = []

    def get_turn(*args: Any) -> Any:
        turn = original(*args)
        if not done:
            done.append(True)
            _replace(sent, "DELETE FROM APP.ITEM_STOCK WHERE QTY = 99", 2)
        return turn

    monkeypatch.setattr(store, "get_turn", get_turn)
    with pytest.raises(HTTPException) as refused:
        if operation == "execute":
            _execute(sent, statement_index=2)
        else:
            _replace(sent, "DELETE FROM APP.ITEM_STOCK WHERE QTY = 5", 1)
    assert refused.value.status_code == 409 and held.calls == 0
    turn = _turn(sent)
    assert turn.revision == 1 and "QTY = 99" in turn.plan.statements[1].sql


def test_heartbeat_keeps_a_long_run(
    sent: Any, held: _Held, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service_module, "_DB_ADMIN_CHAT_RUN_LEASE_SECONDS", 0.5)
    monkeypatch.setattr(service_module, "_DB_ADMIN_CHAT_RUN_HEARTBEAT_SECONDS", 0.05)
    with held.running(sent, statement_index=1):
        first = _turn(sent).active_run
        time.sleep(1)  # 延ばさなければ期限が過ぎている
        latest = _turn(sent).active_run
        assert latest.status == "running" and latest.expires_at > first.expires_at


def test_run_of_a_crashed_process_is_unconfirmed_and_not_repeated(
    chat: Any,
    sent: Any,
    held: _Held,
) -> None:
    service = chat[0]
    past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    run = DbAdminChatActiveRun(
        batch_id="crashed", mode="statement", statement_index=1, started_at=past, expires_at=past
    )
    service._db_admin_chat_store.update_turn(
        sent.conversation.id,
        sent.turn.turn_id,
        lambda turn: turn.model_copy(update={"active_run": run}),
    )
    held.release.set()
    turn = _turn(sent)
    assert turn.active_run.status == "unconfirmed" and held.calls == 0
    assert turn.model_dump(mode="json")["active_run"]["status"] == "unconfirmed"
    # 続きの質問の文脈にも、結果が分からないことを渡す。
    assert _db_admin_chat_turn_outcome(turn).startswith("#1: 結果を確認できない")
    # ほかの文の SQL を直しても、確認できない実行の印は残る。
    assert _replace(sent, "DELETE FROM APP.ITEM_STOCK WHERE QTY = 2", 2).active_run is not None
    _execute(sent, statement_index=1)
    assert held.calls == 1 and _turn(sent).active_run is None


@pytest.mark.parametrize("kwargs", [{"statement_index": 1}, {"mode": "all"}])
def test_unexpected_failure_is_unconfirmed_at_once(
    sent: Any, held: _Held, kwargs: dict[str, Any]
) -> None:
    held.error = RuntimeError("合成の失敗")
    with held.running(sent, **kwargs) as future:
        pass
    with pytest.raises(RuntimeError, match="合成の失敗"):
        future.result()
    assert _turn(sent).active_run.status == "unconfirmed"


def test_waiting_for_confirmation_does_not_mark_the_turn(sent: Any, held: _Held) -> None:
    data = router.db_admin_chat_execute(
        DbAdminChatTurnExecuteRequest(
            conversation_id=sent.conversation.id, turn_id=sent.turn.turn_id, statement_index=1
        ),
        _http(ALICE),
    ).data
    assert data is not None and data.statements[0].status == "confirmation_required"
    assert _turn(sent).active_run is None and held.calls == 0
