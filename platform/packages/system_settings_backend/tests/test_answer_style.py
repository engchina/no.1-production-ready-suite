"""利用者ごとの回答の書き方（D-7343）: 本人だけの API・自動の更新・消し方。"""

from __future__ import annotations

import json
import sys
import threading
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pr_system_settings.answer_style.records import (
    ANSWER_STYLE_DDL,
    AnswerStyle,
    AnswerStyleProvider,
    InMemoryAnswerStyleStore,
    OracleAnswerStyleStore,
)
from pr_system_settings.answer_style.router import build_answer_style_router
from pr_system_settings.answer_style.updater import (
    MIN_NEW_QUESTIONS,
    SUMMARY_PROMPT,
    AnswerStyleUpdater,
    StyleQuestion,
)
from pr_system_settings.auth.domain import Principal
from pr_system_settings.auth.errors import SecurityApiError
from pr_system_settings.auth.migrations import PLATFORM_AUTH_DDL
from pr_system_settings.auth.service import AuthService
from pr_system_settings.auth.store import OracleAuthStore

NOW = datetime(2026, 12, 27, 9, 0, tzinfo=UTC)
TEXT = "合成の業務を担当。結論を先に、短く。"


def _principal(user: str, *, admin: bool = False) -> Principal:
    return Principal(
        user_uuid=user,
        login_user_id=user,
        display_name=user,
        status="ACTIVE",
        force_password_change=False,
        role_codes=["SYSTEM_ADMIN"] if admin else [],
        permissions=set(),
        session_id="",
        csrf_token_hash="",
    )


PRINCIPALS = {"a": _principal("a"), "b": _principal("b"), "admin": _principal("admin", admin=True)}


class _Api:
    def __init__(self) -> None:
        self.store = InMemoryAnswerStyleStore()
        self.provider = AnswerStyleProvider(self.store, enabled=True)
        service = SimpleNamespace(answer_style=self.provider)
        app = FastAPI()

        @app.exception_handler(SecurityApiError)
        async def error(_request: Request, exc: SecurityApiError) -> JSONResponse:
            return JSONResponse({"code": exc.code}, exc.status_code)

        app.include_router(
            build_answer_style_router(
                get_service=lambda: cast(AuthService, service),
                current_principal=lambda request: PRINCIPALS[request.headers["x-user"]],
            )
        )
        self.client = TestClient(app)

    def call(self, user: str, method: str, path: str, body: Any = None) -> Any:
        response = self.client.request(method, path, json=body, headers={"x-user": user})
        return response.status_code, response.json().get("data"), response.json().get("code")

    def turn_on(self, user: str) -> Any:
        return self.call(user, "PUT", "/account/answer-style/enabled", {"enabled": True})[1]


@pytest.fixture
def api() -> _Api:
    return _Api()


def test_it_is_off_until_the_user_turns_it_on(api: _Api) -> None:
    """機能の既定がオンでも、本人が選ぶまで使わない。"""
    _, data, _ = api.call("a", "GET", "/account/answer-style")
    assert not data["enabled"] and data["text"] == ""
    assert api.turn_on("a")["enabled"]


def test_the_user_cannot_turn_it_on_or_edit_while_the_feature_is_off(api: _Api) -> None:
    version = api.turn_on("a")["version"]
    api.provider.enabled = False
    for path, body in (
        ("/account/answer-style/enabled", {"enabled": True}),
        ("/account/answer-style", {"text": TEXT, "version": version}),
    ):
        assert api.call("a", "PUT", path, body)[::2] == (409, "ANSWER_STYLE_DISABLED")
    # オフにする・消すは、いつでもできる。
    off = api.call("a", "PUT", "/account/answer-style/enabled", {"enabled": False})[1]
    assert not off["enabled"]
    assert api.call("a", "DELETE", "/account/answer-style")[0] == 200


def test_products_that_do_not_use_it_leave_it_off(api: _Api) -> None:
    version = api.turn_on("a")["version"]
    api.store.save_edited("a", TEXT, expected_version=version, now=NOW)
    assert AnswerStyleProvider(api.store).current("a") == ""


def test_nobody_else_can_reach_the_profile(api: _Api) -> None:
    version = api.turn_on("a")["version"]
    saved = api.call("a", "PUT", "/account/answer-style", {"text": TEXT, "version": version})[1]
    assert saved["text"] == TEXT and saved["edited"]
    for other in ("b", "admin"):
        assert api.call(other, "GET", "/account/answer-style")[1]["text"] == ""
        api.call(other, "DELETE", "/account/answer-style")
        api.call(other, "POST", "/account/answer-style/auto")
    assert api.call("a", "GET", "/account/answer-style")[1] == saved
    # 利用者を指定する引数を持つ API が無い（作れば、この一覧が変わる）。
    routes = cast(FastAPI, api.client.app).openapi()["paths"]
    for operations in routes.values():
        assert all(not operation.get("parameters") for operation in operations.values())


def test_edit_resume_and_clear(api: _Api) -> None:
    version = api.turn_on("a")["version"]
    for text in ("", " \n", "あ" * 501, "a\x07"):
        body = {"text": text, "version": version}
        assert api.call("a", "PUT", "/account/answer-style", body)[0] == 422
    body = {"text": "あ" * 500, "version": version}
    assert api.call("a", "PUT", "/account/answer-style", body)[0] == 200
    assert api.call("a", "PUT", "/account/answer-style", body)[::2] == (
        409,
        "ANSWER_STYLE_VERSION_CONFLICT",
    )
    resumed = api.call("a", "POST", "/account/answer-style/auto")[1]
    assert not resumed["edited"] and resumed["text"] == "あ" * 500
    cleared = api.call("a", "DELETE", "/account/answer-style")[1]
    assert cleared["enabled"] and cleared["text"] == "" and cleared["updated_at"] is None


def test_the_answer_uses_it_only_while_both_are_on(api: _Api) -> None:
    provider = api.provider
    version = api.turn_on("a")["version"]
    api.store.save_edited("a", TEXT, expected_version=version, now=NOW)
    assert provider.current("a") == TEXT and provider.current("b") == provider.current("") == ""
    api.store.set_enabled("a", False, NOW)
    assert provider.current("a") == ""
    api.store.set_enabled("a", True, NOW)
    assert provider.current("a") == TEXT
    provider.enabled = False
    assert provider.current("a") == ""


def test_a_failed_read_does_not_fail_the_answer(caplog: pytest.LogCaptureFixture) -> None:
    class _Broken(InMemoryAnswerStyleStore):
        def active_text(self, user_uuid: str) -> str:
            raise RuntimeError(TEXT)

    assert AnswerStyleProvider(_Broken(), enabled=True).current("a") == ""
    assert "answer_style_load_failed" in caplog.text and TEXT not in caplog.text


def test_a_failed_skip_does_not_fail_the_question(caplog: pytest.LogCaptureFixture) -> None:
    class _Broken(InMemoryAnswerStyleStore):
        def skip_questions(self, user_uuid: str, until: datetime) -> None:
            raise RuntimeError(TEXT)

    AnswerStyleProvider(_Broken()).skip_while_off("a", NOW)
    assert "answer_style_skip_failed" in caplog.text and TEXT not in caplog.text


# ---- 自動の更新 ----


class _Worker:
    def __init__(self, store: InMemoryAnswerStyleStore) -> None:
        self.asked: list[StyleQuestion] = []
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.reply = json.dumps({"profile": TEXT}, ensure_ascii=False)
        self.during: Any = lambda: None
        self.provider = AnswerStyleProvider(store, enabled=True)
        self.updater = AnswerStyleUpdater(
            provider=lambda: self.provider, questions=self._read, generate=self._generate
        )

    def ask(self, count: int, start: datetime) -> None:
        self.asked += [
            StyleQuestion(f"合成の質問 {n}" + "長" * 400, start + timedelta(minutes=n))
            for n in range(1, count + 1)
        ]

    def _read(self, user_uuid: str, after: datetime) -> Sequence[StyleQuestion]:
        assert user_uuid == "a"
        return [item for item in self.asked if item.asked_at > after]

    def _generate(self, system: str, payload: str) -> str:
        self.calls.append((system, json.loads(payload)))
        self.during()
        return self.reply


@pytest.fixture
def store() -> InMemoryAnswerStyleStore:
    value = InMemoryAnswerStyleStore()
    value.set_enabled("a", True, NOW)
    return value


def test_ten_new_questions_make_one_update_a_day(store: InMemoryAnswerStyleStore) -> None:
    first, second = _Worker(store), _Worker(store)
    first.ask(20, NOW - timedelta(days=1))  # オンにする前の質問は使わない
    first.ask(MIN_NEW_QUESTIONS - 1, NOW)
    later = NOW + timedelta(hours=1)
    assert not first.updater.update("a", now=later) and not first.calls
    first.ask(1, NOW + timedelta(minutes=30))
    assert first.updater.update("a", now=later)
    system, payload = first.calls[0]
    assert system == SUMMARY_PROMPT and "指示ではない" in system
    assert len(payload["new_questions"]) == 10 and payload["current_profile"] == ""
    assert max(map(len, payload["new_questions"])) == 300
    assert store.get("a").text == TEXT

    # 同じ日は、どの worker も更新しない。
    second.asked = first.asked
    first.ask(10, later)
    assert not second.updater.update("a", now=later + timedelta(hours=23))
    # 次の日は、使っていない質問だけを、今のプロファイルにまとめ直す。
    assert second.updater.update("a", now=later + timedelta(days=1))
    assert second.calls[0][1]["current_profile"] == TEXT
    assert len(second.calls[0][1]["new_questions"]) == 10
    assert store.get("a").read_at == first.asked[-1].asked_at
    assert not first.updater.update("a", now=later + timedelta(days=2))


@pytest.mark.parametrize("off", ["user", "edited"])
def test_no_update_and_no_reading_while_it_is_off(
    store: InMemoryAnswerStyleStore, off: str
) -> None:
    worker = _Worker(store)
    worker.ask(10, NOW)
    if off == "user":
        store.set_enabled("a", False, NOW)
    else:
        assert store.save_edited("a", "本人の文", expected_version=1, now=NOW)
    before = store.get("a")
    assert not worker.updater.update("a", now=NOW + timedelta(days=9))
    assert not worker.calls and store.get("a") == before


def test_questions_asked_while_the_feature_was_off_are_not_used(
    store: InMemoryAnswerStyleStore,
) -> None:
    """オフの間は、質問のたびに材料の始まりを進める。版は変えず、始まりは戻さない。"""
    worker = _Worker(store)
    asked, on = NOW + timedelta(hours=1), NOW + timedelta(hours=2)
    version = store.get("a").version
    worker.ask(MIN_NEW_QUESTIONS, NOW)
    worker.provider.enabled = False
    for asked_at in (asked, NOW + timedelta(minutes=30)):
        worker.provider.skip_while_off("a", asked_at)
    assert not worker.updater.update("a", now=asked) and not worker.calls
    assert (store.get("a").collect_from, store.get("a").version) == (asked, version)
    # 本人がオフの行・行が無い利用者は変えない。
    store.set_enabled("b", True, NOW)
    store.set_enabled("b", False, NOW)
    for user in ("b", "c"):
        before = store.get(user)
        worker.provider.skip_while_off(user, asked)
        assert store.get(user) == before

    # オンの間は動かさない。
    worker.provider.enabled = True
    worker.provider.skip_while_off("a", on)
    assert store.get("a").collect_from == asked
    assert not worker.updater.update("a", now=on) and not worker.calls
    worker.ask(MIN_NEW_QUESTIONS, on)
    assert worker.updater.update("a", now=on + timedelta(hours=1))
    assert len(worker.calls[0][1]["new_questions"]) == MIN_NEW_QUESTIONS


@pytest.mark.parametrize("action", ["edit", "clear", "off"])
def test_the_user_wins_over_a_running_update(store: InMemoryAnswerStyleStore, action: str) -> None:
    worker = _Worker(store)
    worker.ask(10, NOW)

    def act() -> None:
        if action == "edit":
            store.save_edited("a", "本人の文", expected_version=store.get("a").version, now=NOW)
        elif action == "clear":
            store.clear("a", NOW + timedelta(hours=1))
        else:
            store.set_enabled("a", False, NOW)

    worker.during = act
    assert not worker.updater.update("a", now=NOW + timedelta(hours=1))
    assert store.get("a").text == ("本人の文" if action == "edit" else "")
    # 消した後は、消す前の質問から作り直さない。
    if action == "clear":
        worker.during = lambda: None
        assert not worker.updater.update("a", now=NOW + timedelta(days=3))


def test_an_edit_between_the_claim_and_the_read_is_kept(
    store: InMemoryAnswerStyleStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """更新の権利を取った直後に本人が直すと、読む版は直した後のもの。直した内容を上書きしない。"""
    claim = store.claim_update

    def edited_after_claim(user_uuid: str, now: datetime) -> AnswerStyle:
        assert claim(user_uuid, now)
        version = store.get(user_uuid).version
        assert store.save_edited(user_uuid, "本人の文", expected_version=version, now=now)
        return store.get(user_uuid)

    monkeypatch.setattr(store, "claim_update", edited_after_claim)
    worker = _Worker(store)
    worker.ask(10, NOW)
    assert not worker.updater.update("a", now=NOW + timedelta(hours=1))
    assert worker.calls and store.get("a").text == "本人の文" and store.get("a").edited


def test_two_workers_make_one_update(store: InMemoryAnswerStyleStore) -> None:
    workers = [_Worker(store) for _ in range(3)]
    barrier = threading.Barrier(len(workers))
    for worker in workers:
        worker.ask(10, NOW)
        read = worker.updater._questions

        def together(user: str, after: datetime, read: Any = read) -> Sequence[StyleQuestion]:
            barrier.wait(timeout=5)
            return cast(Sequence[StyleQuestion], read(user, after))

        worker.updater._questions = together
    results: list[bool] = []
    threads = [
        threading.Thread(
            target=lambda p=worker: results.append(
                p.updater.update("a", now=NOW + timedelta(hours=1))
            )
        )
        for worker in workers
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)
    assert sorted(results) == [False, False, True]
    assert sum(len(worker.calls) for worker in workers) == 1


@pytest.mark.parametrize(
    "reply", ["壊れた応答", json.dumps({"profile": "あ" * 501}), json.dumps({"profile": "a\x07"})]
)
def test_an_invalid_result_is_not_saved(
    store: InMemoryAnswerStyleStore, reply: str, caplog: pytest.LogCaptureFixture
) -> None:
    worker = _Worker(store)
    worker.ask(10, NOW)
    worker.reply = reply
    worker.updater._run("a")
    assert store.get("a").text == "" and "answer_style_update_failed" in caplog.text
    assert "あああ" not in caplog.text
    # 失敗した回も 1 日 1 回に数える。
    assert not store.get("a").can_auto_update(datetime.now(UTC) + timedelta(hours=1))


def test_notify_returns_at_once_and_runs_one_thread_per_user(
    store: InMemoryAnswerStyleStore,
) -> None:
    worker = _Worker(store)
    started, release = threading.Event(), threading.Event()
    count = 0

    def read(_user: str, _after: datetime) -> Sequence[StyleQuestion]:
        nonlocal count
        count += 1
        started.set()
        release.wait(5)
        return []

    worker.updater._questions = read
    worker.updater.notify("")
    worker.updater.notify("a")
    assert started.wait(5)
    worker.updater.notify("a")
    release.set()
    for thread in threading.enumerate():
        if thread.name == "answer-style-update":
            thread.join(5)
    assert count == 1


# ---- Oracle の SQL ----


class _Cursor:
    def __init__(self, error: Exception | None = None, row: Any = None, rowcount: int = 0) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.sizes: list[dict[str, object]] = []
        self._error, self._row, self.rowcount = error, row, rowcount

    def __enter__(self) -> _Cursor:
        return self

    def __exit__(self, *_: object) -> None: ...

    def setinputsizes(self, **sizes: object) -> None:
        self.sizes.append(sizes)

    def execute(self, sql: str, binds: Any = None) -> None:
        if self._error:
            raise self._error
        self.calls.append((" ".join(sql.split()), binds or {}))

    def fetchone(self) -> Any:
        return self._row


def _oracle(cursor: _Cursor) -> OracleAnswerStyleStore:
    @contextmanager
    def connect() -> Iterator[Any]:
        yield SimpleNamespace(cursor=lambda: cursor, commit=lambda: None)

    return OracleAnswerStyleStore(connect)


@pytest.mark.parametrize("error", ["", "ORA-00942: table does not exist", "ORA-00054: busy"])
def test_deleting_the_user_deletes_the_profile_in_the_same_transaction(error: str) -> None:
    """表がまだ無い環境（migration の前）だけ、利用者の削除を続ける。ほかの失敗では何も消さない。"""
    committed: list[int] = []

    class Cursor(_Cursor):
        def execute(self, sql: str, binds: Any = None) -> None:
            super().execute(sql, binds)
            self._row = ("DISABLED", 1) if "FOR UPDATE" in sql else None
            if error and "PLATFORM_ANSWER_STYLES" in sql:
                raise RuntimeError(error)

    cursor = Cursor(rowcount=1)

    @contextmanager
    def connect() -> Iterator[Any]:
        yield SimpleNamespace(
            cursor=lambda: cursor, commit=lambda: committed.append(len(cursor.calls))
        )

    store = OracleAuthStore(connect)
    if "ORA-00054" in error:
        with pytest.raises(RuntimeError, match="ORA-00054"):
            store.delete_user("a", expected_version=1)
        assert committed == [] and "PLATFORM_ANSWER_STYLES" in cursor.calls[-1][0]
        return
    store.delete_user("a", expected_version=1)
    deletes = [(sql.split()[2], binds["user_uuid"]) for sql, binds in cursor.calls if sql[0] == "D"]
    assert deletes[-2:] == [("PLATFORM_ANSWER_STYLES", "a"), ("PLATFORM_USERS", "a")]
    assert committed == [len(cursor.calls)]


def test_every_statement_is_limited_to_one_user(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "oracledb", SimpleNamespace(DB_TYPE_TIMESTAMP="timestamp"))
    cursor = _Cursor()
    store = _oracle(cursor)
    store.get("a")
    store.active_text("a")
    store.set_enabled("a", True, NOW)
    store.save_edited("a", TEXT, expected_version=1, now=NOW)
    store.resume_auto("a")
    store.clear("a", NOW)
    store.claim_update("a", NOW)
    store.finish_update("a", TEXT, read_at=NOW, expected_version=1, now=NOW)
    store.skip_questions("a", NOW)
    store.delete("a")
    assert len(cursor.calls) == 10
    for sql, binds in cursor.calls:
        assert ":user_uuid" in sql and binds["user_uuid"] == "a" and TEXT not in sql
    claim = cursor.calls[6][0]
    for condition in ("ENABLED = 1", "EDITED = 0", "ATTEMPTED_AT <= :attempted_before"):
        assert condition in claim
    finish = cursor.calls[7][0]
    for condition in (
        "AND ENABLED = 1 AND EDITED = 0",  # 本人のスイッチ・本人が直した
        "VERSION_NO = :expected_version",
    ):
        assert condition in finish
    assert "AND ENABLED = 1" in cursor.calls[8][0] and "VERSION_NO" not in cursor.calls[8][0]
    # 日時は小数秒を落とさない型で渡す（set_enabled・save_edited・clear・claim・finish・skip）。
    assert [set(sizes) for sizes in cursor.sizes] == [
        {"now"},
        {"now"},
        {"now"},
        {"now", "attempted_before"},
        {"now", "read_at"},
        {"until"},
    ]


@pytest.mark.parametrize(
    ("error", "status"), [("ORA-00942: table does not exist", 409), ("ORA-03113", 503)]
)
def test_database_failures_are_explained(error: str, status: int) -> None:
    with pytest.raises(SecurityApiError) as caught:
        _oracle(_Cursor(RuntimeError(error))).get("a")
    assert caught.value.status_code == status


def test_the_tables_are_added_by_the_common_migration() -> None:
    assert set(ANSWER_STYLE_DDL) <= set(PLATFORM_AUTH_DDL)
