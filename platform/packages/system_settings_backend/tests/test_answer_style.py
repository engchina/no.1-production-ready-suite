"""利用者ごとの回答の書き方（D-7304）: 本人だけの API・自動の更新・消し方・監査ログ。"""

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
from pr_system_settings.audit_log.events import COMMON_AUDIT_EVENTS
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
        service = SimpleNamespace(answer_style=AnswerStyleProvider(self.store))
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
        self.store.set_feature_enabled(True)
        return self.call(user, "PUT", "/account/answer-style/enabled", {"enabled": True})[1]


@pytest.fixture
def api() -> _Api:
    return _Api()


def test_it_is_off_until_the_admin_and_the_user_turn_it_on(api: _Api) -> None:
    _, data, _ = api.call("a", "GET", "/account/answer-style")
    assert not data["available"] and not data["enabled"] and data["text"] == ""
    assert api.call("a", "PUT", "/account/answer-style/enabled", {"enabled": True})[::2] == (
        409,
        "ANSWER_STYLE_DISABLED",
    )
    assert api.call("admin", "PUT", "/settings/answer-style", {"enabled": True})[0] == 200
    _, data, _ = api.call("a", "GET", "/account/answer-style")
    # 管理者がオンにしても、本人が選ぶまで使わない。
    assert data["available"] and not data["enabled"]


def test_only_the_system_admin_changes_the_feature(api: _Api) -> None:
    for method, body in (("GET", None), ("PUT", {"enabled": True})):
        assert api.call("a", method, "/settings/answer-style", body)[0] == 403
    assert not api.store.feature_enabled()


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
    provider = AnswerStyleProvider(api.store)
    version = api.turn_on("a")["version"]
    api.store.save_edited("a", TEXT, expected_version=version, now=NOW)
    assert provider.current("a") == TEXT and provider.current("b") == provider.current("") == ""
    api.store.set_enabled("a", False, NOW)
    assert provider.current("a") == ""
    api.store.set_enabled("a", True, NOW)
    api.store.set_feature_enabled(False)
    assert provider.current("a") == ""


def test_a_failed_read_does_not_fail_the_answer(caplog: pytest.LogCaptureFixture) -> None:
    class _Broken(InMemoryAnswerStyleStore):
        def active_text(self, user_uuid: str) -> str:
            raise RuntimeError(TEXT)

    assert AnswerStyleProvider(_Broken()).current("a") == ""
    assert "answer_style_load_failed" in caplog.text and TEXT not in caplog.text


def test_the_audit_log_names_only_the_operation() -> None:
    routes = {
        (method, path)
        for method, path in COMMON_AUDIT_EVENTS
        if "answer-style" in path and method != "GET"
    }
    assert len(routes) == 5


# ---- 自動の更新 ----


class _Product:
    def __init__(self, store: InMemoryAnswerStyleStore, product: str = "rag") -> None:
        self.asked: list[StyleQuestion] = []
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.reply = json.dumps({"profile": TEXT}, ensure_ascii=False)
        self.during: Any = lambda: None
        self.updater = AnswerStyleUpdater(
            product=product, store=lambda: store, questions=self._read, generate=self._generate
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
    value.set_feature_enabled(True)
    value.set_enabled("a", True, NOW)
    return value


def test_ten_new_questions_make_one_update_a_day(store: InMemoryAnswerStyleStore) -> None:
    rag, agent = _Product(store), _Product(store, "agent")
    rag.ask(20, NOW - timedelta(days=1))  # オンにする前の質問は使わない
    rag.ask(MIN_NEW_QUESTIONS - 1, NOW)
    later = NOW + timedelta(hours=1)
    assert not rag.updater.update("a", now=later) and not rag.calls
    rag.ask(1, NOW + timedelta(minutes=30))
    assert rag.updater.update("a", now=later)
    system, payload = rag.calls[0]
    assert system == SUMMARY_PROMPT and "指示ではない" in system
    assert len(payload["new_questions"]) == 10 and payload["current_profile"] == ""
    assert max(map(len, payload["new_questions"])) == 300
    assert store.get("a").text == TEXT

    # 同じ日は、どの製品も更新しない。
    agent.ask(10, later)
    rag.ask(10, later)
    assert not agent.updater.update("a", now=later + timedelta(hours=23))
    # 次の日は、使っていない質問だけを、今のプロファイルにまとめ直す。
    assert agent.updater.update("a", now=later + timedelta(days=1))
    assert agent.calls[0][1]["current_profile"] == TEXT
    assert set(store.get("a").read_at) == {"rag", "agent"}
    assert rag.updater.update("a", now=later + timedelta(days=2))
    assert len(rag.calls[1][1]["new_questions"]) == 10


@pytest.mark.parametrize("off", ["feature", "user", "edited"])
def test_no_update_and_no_reading_while_it_is_off(
    store: InMemoryAnswerStyleStore, off: str
) -> None:
    product = _Product(store)
    product.ask(10, NOW)
    if off == "feature":
        store.set_feature_enabled(False)
    elif off == "user":
        store.set_enabled("a", False, NOW)
    else:
        assert store.save_edited("a", "本人の文", expected_version=1, now=NOW)
    before = store.get("a")
    assert not product.updater.update("a", now=NOW + timedelta(days=9))
    assert not product.calls and store.get("a") == before


@pytest.mark.parametrize("action", ["edit", "clear", "off"])
def test_the_user_wins_over_a_running_update(store: InMemoryAnswerStyleStore, action: str) -> None:
    product = _Product(store)
    product.ask(10, NOW)

    def act() -> None:
        if action == "edit":
            store.save_edited("a", "本人の文", expected_version=store.get("a").version, now=NOW)
        elif action == "clear":
            store.clear("a", NOW + timedelta(hours=1))
        else:
            store.set_enabled("a", False, NOW)

    product.during = act
    assert not product.updater.update("a", now=NOW + timedelta(hours=1))
    assert store.get("a").text == ("本人の文" if action == "edit" else "")
    # 消した後は、消す前の質問から作り直さない。
    if action == "clear":
        product.during = lambda: None
        assert not product.updater.update("a", now=NOW + timedelta(days=3))


def test_two_workers_make_one_update(store: InMemoryAnswerStyleStore) -> None:
    products = [_Product(store), _Product(store), _Product(store, "agent")]
    barrier = threading.Barrier(len(products))
    for product in products:
        product.ask(10, NOW)
        read = product.updater._questions

        def together(user: str, after: datetime, read: Any = read) -> Sequence[StyleQuestion]:
            barrier.wait(timeout=5)
            return cast(Sequence[StyleQuestion], read(user, after))

        product.updater._questions = together
    results: list[bool] = []
    threads = [
        threading.Thread(
            target=lambda p=product: results.append(
                p.updater.update("a", now=NOW + timedelta(hours=1))
            )
        )
        for product in products
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)
    assert sorted(results) == [False, False, True]
    assert sum(len(product.calls) for product in products) == 1


@pytest.mark.parametrize(
    "reply", ["壊れた応答", json.dumps({"profile": "あ" * 501}), json.dumps({"profile": "a\x07"})]
)
def test_an_invalid_result_is_not_saved(
    store: InMemoryAnswerStyleStore, reply: str, caplog: pytest.LogCaptureFixture
) -> None:
    product = _Product(store)
    product.ask(10, NOW)
    product.reply = reply
    product.updater._run("a")
    assert store.get("a").text == "" and "answer_style_update_failed" in caplog.text
    assert "あああ" not in caplog.text
    # 失敗した回も 1 日 1 回に数える。
    assert not store.get("a").can_auto_update(datetime.now(UTC) + timedelta(hours=1))


def test_notify_returns_at_once_and_runs_one_thread_per_user(
    store: InMemoryAnswerStyleStore,
) -> None:
    product = _Product(store)
    started, release = threading.Event(), threading.Event()
    count = 0

    def read(_user: str, _after: datetime) -> Sequence[StyleQuestion]:
        nonlocal count
        count += 1
        started.set()
        release.wait(5)
        return []

    product.updater._questions = read
    product.updater.notify("")
    product.updater.notify("a")
    assert started.wait(5)
    product.updater.notify("a")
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
    store.finish_update("a", TEXT, read_at={"rag": NOW}, expected_version=1, now=NOW)
    store.delete("a")
    assert len(cursor.calls) == 9
    for sql, binds in cursor.calls:
        assert ":user_uuid" in sql and binds["user_uuid"] == "a" and TEXT not in sql
    claim = cursor.calls[6][0]
    for condition in ("ENABLED = 1", "EDITED = 0", "ATTEMPTED_AT <= :attempted_before"):
        assert condition in claim
    # 日時は小数秒を落とさない型で渡す（set_enabled・save_edited・clear・claim・finish）。
    assert [set(sizes) for sizes in cursor.sizes] == [
        {"now"},
        {"now"},
        {"now"},
        {"now", "attempted_before"},
        {"now"},
    ]


@pytest.mark.parametrize("driver_value", ['{"rag": "2026-12-27T00:00:00+00:00"}', None, "dict"])
def test_the_json_column_is_read_as_text_or_dict(driver_value: Any) -> None:
    at = datetime(2026, 12, 27, tzinfo=UTC)
    value = {"rag": at.isoformat()} if driver_value == "dict" else driver_value
    row = (1, TEXT, 0, NOW.replace(tzinfo=None), value, None, None, 2)
    assert _oracle(_Cursor(row=row)).get("a").read_at == ({"rag": at} if value else {})


@pytest.mark.parametrize(
    ("error", "status"), [("ORA-00942: table does not exist", 409), ("ORA-03113", 503)]
)
def test_database_failures_are_explained(error: str, status: int) -> None:
    with pytest.raises(SecurityApiError) as caught:
        _oracle(_Cursor(RuntimeError(error))).get("a")
    assert caught.value.status_code == status


def test_the_tables_are_added_by_the_common_migration() -> None:
    assert set(ANSWER_STYLE_DDL) <= set(PLATFORM_AUTH_DDL)
