"""利用者ごとの回答の書き方（D-7354）: 本人だけの API・消し方・Oracle の SQL。"""

from __future__ import annotations

import sys
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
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
    api.store.save_text("a", TEXT, expected_version=version, now=NOW)
    assert AnswerStyleProvider(api.store).current("a") == ""


def test_nobody_else_can_reach_the_profile(api: _Api) -> None:
    version = api.turn_on("a")["version"]
    saved = api.call("a", "PUT", "/account/answer-style", {"text": TEXT, "version": version})[1]
    assert saved["text"] == TEXT
    for other in ("b", "admin"):
        assert api.call(other, "GET", "/account/answer-style")[1]["text"] == ""
        api.call(other, "DELETE", "/account/answer-style")
    assert api.call("a", "GET", "/account/answer-style")[1] == saved
    # 利用者を指定する引数を持つ API が無い（作れば、この一覧が変わる）。
    routes = cast(FastAPI, api.client.app).openapi()["paths"]
    for operations in routes.values():
        assert all(not operation.get("parameters") for operation in operations.values())


def test_edit_and_clear(api: _Api) -> None:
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
    cleared = api.call("a", "DELETE", "/account/answer-style")[1]
    assert cleared["enabled"] and cleared["text"] == "" and cleared["updated_at"] is None


def test_the_answer_uses_it_only_while_both_are_on(api: _Api) -> None:
    provider = api.provider
    version = api.turn_on("a")["version"]
    api.store.save_text("a", TEXT, expected_version=version, now=NOW)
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
    store.save_text("a", TEXT, expected_version=1, now=NOW)
    store.clear("a")
    store.delete("a")
    assert len(cursor.calls) == 6
    for sql, binds in cursor.calls:
        assert ":user_uuid" in sql and binds["user_uuid"] == "a" and TEXT not in sql
    assert "VERSION_NO = :expected_version" in cursor.calls[3][0]
    # 日時は小数秒を落とさない型で渡す（set_enabled・save_text）。
    assert [set(sizes) for sizes in cursor.sizes] == [{"now"}, {"now"}]


@pytest.mark.parametrize(
    ("error", "status"), [("ORA-00942: table does not exist", 409), ("ORA-03113", 503)]
)
def test_database_failures_are_explained(error: str, status: int) -> None:
    with pytest.raises(SecurityApiError) as caught:
        _oracle(_Cursor(RuntimeError(error))).get("a")
    assert caught.value.status_code == status


def test_the_tables_are_added_by_the_common_migration() -> None:
    assert set(ANSWER_STYLE_DDL) <= set(PLATFORM_AUTH_DDL)
