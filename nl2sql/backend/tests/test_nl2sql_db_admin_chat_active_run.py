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


def _crashed(chat: Any, sent: Any, statement_index: int | None) -> None:
    """実行した process が落ちて、期限の過ぎた印が残った状態にする。"""
    past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    run = DbAdminChatActiveRun(
        batch_id="crashed",
        mode="all" if statement_index is None else "statement",
        statement_index=statement_index,
        started_at=past,
        expires_at=past,
    )
    chat[0]._db_admin_chat_store.update_turn(
        sent.conversation.id,
        sent.turn.turn_id,
        lambda turn: turn.model_copy(update={"active_run": run}),
    )


def _statuses(sent: Any) -> dict[int, str]:
    return {item.index: item.status for item in _turn(sent).statement_executions}


def test_run_of_a_crashed_process_is_unconfirmed_and_not_repeated(
    chat: Any, sent: Any, held: _Held
) -> None:
    _crashed(chat, sent, 1)
    held.release.set()
    turn = _turn(sent)
    assert turn.active_run.status == "unconfirmed" and held.calls == 0
    assert turn.model_dump(mode="json")["active_run"]["status"] == "unconfirmed"
    # 続きの質問の文脈にも、結果が分からないことを渡す。
    assert _db_admin_chat_turn_outcome(turn) == "#1: 結果を確認できない（実行の途中で止まった）"
    _execute(sent, statement_index=1)
    assert held.calls == 1 and _turn(sent).active_run is None
    assert _statuses(sent)[1] != "unconfirmed"


def test_running_another_statement_keeps_the_unconfirmed_one(chat: Any, sent: Any) -> None:
    """案内どおりにほかの文で確かめても、確認できない文の知らせは消えない。"""
    _crashed(chat, sent, 2)
    _execute(sent, statement_index=1)
    assert _turn(sent).active_run is None
    assert _statuses(sent) == {1: "succeeded", 2: "unconfirmed"}
    assert "#2: 結果を確認できない" in _db_admin_chat_turn_outcome(_turn(sent))


def test_unconfirmed_statement_is_kept_when_run_all_stops_before_it(chat: Any, sent: Any) -> None:
    _crashed(chat, sent, 2)
    chat[1].script_fail_at = 1
    _execute(sent, mode="all")
    assert _statuses(sent) == {1: "failed", 2: "unconfirmed"}


@pytest.mark.parametrize("statement_index", [1, None], ids=["statement", "all"])
def test_replacing_sql_keeps_unchanged_unconfirmed_statements(
    chat: Any, sent: Any, statement_index: int | None
) -> None:
    _crashed(chat, sent, statement_index)
    _replace(sent, "DELETE FROM APP.ITEM_STOCK WHERE QTY = 2", 2)
    assert _statuses(sent) == {1: "unconfirmed"}


def test_summary_does_not_restore_sql_replaced_while_running(
    sent: Any, held: _Held, monkeypatch: pytest.MonkeyPatch
) -> None:
    """期限を延ばせない間に SQL が置き換わっても、終わった実行は前の SQL と版へ戻さない。"""
    monkeypatch.setattr(service_module, "_DB_ADMIN_CHAT_RUN_LEASE_SECONDS", 0)
    with held.running(sent, statement_index=1) as future:
        _replace(sent, "DELETE FROM APP.ITEM_STOCK WHERE QTY = 99", 2)
    future.result()
    turn = _turn(sent)
    assert turn.revision == 1 and "QTY = 99" in turn.plan.statements[1].sql
    assert turn.active_run is None and _statuses(sent) == {1: "unconfirmed"}


@pytest.mark.parametrize("kwargs", [{"statement_index": 1}, {"mode": "all"}])
def test_failure_after_the_sql_is_unconfirmed_at_once(
    chat: Any, sent: Any, monkeypatch: pytest.MonkeyPatch, kwargs: dict[str, Any]
) -> None:
    """SQL の後の監査などの想定外の例外でも、「実行中」を残さない。"""

    def fail(*_args: Any, **_kwargs: Any) -> None:
        raise RuntimeError("合成の失敗")

    monkeypatch.setattr(chat[0], "_record_admin_audit", fail)
    with pytest.raises(RuntimeError, match="合成の失敗"):
        _execute(sent, **kwargs)
    assert _turn(sent).active_run.status == "unconfirmed"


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
