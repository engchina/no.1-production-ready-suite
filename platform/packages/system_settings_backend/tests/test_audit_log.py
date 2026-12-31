"""3 製品共通の監査ログ（#7231）: 何を残し、何を残さないか・書き込みの失敗・CSV・保存期間。"""

from __future__ import annotations

import csv
import io
import logging
import sys
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, Literal

import pytest
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.testclient import TestClient
from pr_backend_core.api import ListSort
from pr_backend_core.mcp import McpServer, McpTool, McpToolError, mcp_http_response
from pr_backend_core.observability.audit_target import set_audit_target
from pr_backend_core.observability.metrics import MetricsMiddleware
from pydantic import BaseModel

from pr_system_settings.audit_log import writer as writer_module
from pr_system_settings.audit_log.events import (
    NOT_RECORDED,
    audit_events,
    download,
    operation,
    unnamed_routes,
)
from pr_system_settings.audit_log.middleware import (
    AuditLogMiddleware,
    current_request_fields,
)
from pr_system_settings.audit_log.records import (
    _COLUMNS,
    AUDIT_LOG_DDL,
    AuditLogEntry,
    AuditLogQuery,
    InMemoryAuditLogStore,
    OracleAuditLogStore,
)
from pr_system_settings.audit_log.router import build_audit_log_router
from pr_system_settings.audit_log.writer import AuditLog
from pr_system_settings.auth.dependencies import (
    authorize_request,
    current_principal,
    request_context,
)
from pr_system_settings.auth.domain import Principal, RoleRecord, UserRecord
from pr_system_settings.auth.errors import SecurityApiError
from pr_system_settings.auth.router import DisplayTimezoneData, build_auth_router
from pr_system_settings.auth.service import AuthService
from pr_system_settings.auth.store import InMemoryAuthStore


def _no_debug_principal() -> Principal:
    raise AssertionError("認証を省く経路は使わない")


PASSWORD = "Synthetic!12345"  # nosec B105 - 合成
MENUS = {"menu.audit_logs": "監査ログ", "menu.items": "品目", "menu.hidden": "権限の無い画面"}
EVENTS = audit_events(
    {
        ("POST", "/items/{item_id}"): operation("品目", "品目を更新"),
        ("POST", "/items/search"): NOT_RECORDED,
        ("POST", "/items/broken"): operation("品目", "品目を壊す"),
        ("POST", "/items/detailed"): operation("品目", "管理 SQL を実行"),
        ("DELETE", "/items/{item_id}"): operation("品目", "品目を削除"),
        ("GET", "/items/{item_id}/file"): download("品目", "ファイルを取得"),
        ("GET", "/items/{item_id}/cut"): operation("品目", "一覧を出力"),
    }
)


class _Service(AuthService):
    product_key = "rag"

    def all_permissions(self) -> set[str]:
        return set(MENUS) | {"items.delete"}

    def _role_permissions(self, roles: Sequence[RoleRecord]) -> set[str]:
        return {"menu.audit_logs", "menu.items"} if roles else set()


def _settings() -> Any:
    return SimpleNamespace(
        app_admin_login_user_id="system_admin",
        app_admin_login_user_password="Configured123A",
        app_auth_absolute_timeout_hours=12,
        app_auth_idle_timeout_minutes=60,
        app_auth_failed_login_limit=3,
        app_auth_lockout_minutes=15,
        app_auth_login_attempt_limit=5,
        app_auth_login_ip_attempt_limit=50,
        app_auth_login_attempt_window_minutes=15,
        app_auth_password_min_length=12,
        app_auth_password_max_length=128,
        app_auth_argon2_time_cost=1,
        app_auth_argon2_memory_kib=8,
        app_auth_argon2_parallelism=1,
        app_auth_cookie_secure=False,
        app_auth_session_cookie_name="session",
        app_auth_csrf_cookie_name="csrf",
        app_service_token_secret="x" * 40,
        app_auth_enabled=True,
        local_debug_enabled=False,
        timezone="Asia/Tokyo",
    )


class _Harness:
    def __init__(self) -> None:
        self.settings = _settings()
        self.store = InMemoryAuthStore()
        self.service = _Service(self.store, self.settings)
        role = self.store.create_role(
            RoleRecord(
                role_id="r1",
                role_code="ITEMS",
                display_name="品目の担当",
                description="",
                is_built_in=False,
                archived=False,
                version=1,
            )
        )
        self.store.create_user(
            UserRecord(
                user_uuid="u1",
                login_user_id="employee01",
                display_name="合成 太郎",
                password_hash=self.service._hash_password(PASSWORD),
                status="ACTIVE",
                force_password_change=False,
                failed_login_count=0,
                locked_until=None,
                version=1,
                role_ids=[role.role_id],
            )
        )
        self.client = TestClient(self._app(), raise_server_exceptions=False)

    def _app(self) -> FastAPI:
        async def authorize(request: Request) -> AsyncIterator[None]:
            async def run_sync(function: Callable[..., Any], *args: Any) -> Any:
                return function(*args)

            async with authorize_request(
                request,
                settings=self.settings,
                service=self.service,
                run_sync=run_sync,
                permission_for_route=lambda method, _path: (
                    frozenset({"items.delete"}) if method == "DELETE" else None
                ),
                public_paths={"/auth/login"},
                authenticated_without_permission=set(),
                local_debug_principal=_no_debug_principal,
                enter_actor=lambda _principal: None,
                exit_actor=lambda _token: None,
                service_token_paths={"/mcp"},
                service_token_audience="rag",
                api_key_paths={"/mcp"},
            ):
                yield

        app = FastAPI(dependencies=[Depends(authorize)])

        # RAG と同じ重ね方（BaseHTTPMiddleware の子の task でも利用者・対象が読める）。
        @app.middleware("http")
        async def inner(
            request: Request, call_next: Callable[[Request], Awaitable[Response]]
        ) -> Response:
            return await call_next(request)

        app.add_middleware(MetricsMiddleware, enable_metrics=False)
        app.add_middleware(
            AuditLogMiddleware,
            product="rag",
            events=EVENTS,
            audit_log=lambda: self.service.audit_log,
        )

        @app.exception_handler(SecurityApiError)
        async def security_error(_request: Request, exc: SecurityApiError) -> JSONResponse:
            return JSONResponse({"error_messages": [exc.public_message]}, exc.status_code)

        app.include_router(
            build_auth_router(
                get_service=lambda: self.service,
                get_settings=lambda: self.settings,
                current_principal=lambda request: current_principal(request, Principal),
                request_context=request_context,
                local_debug_principal=_no_debug_principal,
                current_user_model=DisplayTimezoneData,
                current_user_data=lambda _principal, _debug: DisplayTimezoneData(),
                role_model=DisplayTimezoneData,
                role_data=lambda _role: DisplayTimezoneData(),
                api_keys=True,
            ),
            prefix="/api",
        )
        app.include_router(
            build_audit_log_router(
                audit_log=lambda: self.service.audit_log,
                get_settings=lambda: self.settings,
                current_principal=lambda request: current_principal(request, Principal),
                menu_labels=MENUS,
            ),
            prefix="/api",
        )

        @app.post("/api/items/search")
        def search() -> dict[str, bool]:
            return {"ok": True}

        @app.post("/api/items/broken")
        def broken() -> None:
            raise RuntimeError("合成の失敗")

        @app.post("/api/items/detailed")
        def detailed(result: Literal["success", "failure"] = "success", fail: bool = False) -> None:
            self.service.audit_log.record_now(
                _entry(operation="管理 SQL を実行", result=result, **current_request_fields())
            )
            if fail:
                raise HTTPException(409, "合成の失敗")

        @app.post("/api/items/{item_id}")
        def update(item_id: str, name: str = "") -> dict[str, str]:
            # sync の route は thread pool で動く。そこで入れた対象の名前が読めること。
            if name:
                set_audit_target(name=name)
            if item_id == "missing":
                raise HTTPException(404, "ありません。")
            return {"id": item_id}

        @app.get("/api/items/{item_id}/file")
        def file(item_id: str, disposition: str = "inline") -> Response:
            return Response(b"x", headers={"Content-Disposition": f"{disposition}; filename=x"})

        @app.get("/api/unnamed-file/{token}")
        def unnamed_file(token: str) -> Response:
            return Response(b"x", headers={"Content-Disposition": "attachment"})

        @app.get("/api/items/{item_id}/cut")
        def cut(item_id: str) -> Response:
            def body() -> Iterator[bytes]:
                yield b"x"
                raise RuntimeError("途中の失敗")

            return StreamingResponse(body())

        @app.delete("/api/items/{item_id}")
        def delete(item_id: str) -> None: ...

        class Question(BaseModel):
            question: str

        def answer(payload: Question) -> dict[str, str]:
            if payload.question == "fail":
                raise McpToolError("SYNTHETIC", "失敗しました。")
            return {"answer": "本文"}

        @app.post("/api/mcp")
        async def mcp(request: Request) -> Response:
            server = McpServer(
                name="synthetic",
                version="1",
                tools=[
                    McpTool(
                        name="synthetic_query",
                        description="合成",
                        input_model=Question,
                        handler=answer,
                    )
                ],
            )
            return await mcp_http_response(request, server, has_any_permission=lambda _c: True)

        return app

    def login(self, login_user_id: str = "employee01", password: str = PASSWORD) -> int:
        response = self.client.post(
            "/api/auth/login", json={"login_user_id": login_user_id, "password": password}
        )
        if response.status_code == 200:
            self.client.headers["X-CSRF-Token"] = self.client.cookies["csrf"]
        return response.status_code

    @property
    def entries(self) -> list[AuditLogEntry]:
        store = self.service.audit_log.store
        assert isinstance(store, InMemoryAuditLogStore)
        return store.entries


@pytest.fixture
def harness() -> _Harness:
    return _Harness()


def test_login_and_logout_are_recorded_with_the_user(harness: _Harness) -> None:
    assert harness.login() == 200
    assert harness.client.post("/api/auth/logout").status_code == 200
    login, logout = harness.entries
    assert (login.category, login.action, login.result) == ("access", "login", "success")
    assert (login.login_user_id, login.user_name) == ("employee01", "合成 太郎")
    assert login.client_ip and login.request_id
    assert (logout.action, logout.login_user_id) == ("logout", "employee01")


def test_failed_login_names_only_existing_users(harness: _Harness) -> None:
    """ID の欄に誤って入れたパスワードを残さない（実在しない ID の入力値は記録しない）。"""
    assert harness.login(password="WrongPassword!1") == 401
    assert harness.login(login_user_id="MySecretPassword1", password="x") == 401
    known, unknown = harness.entries
    assert (known.login_user_id, known.result, known.http_status) == ("employee01", "failure", 401)
    assert (unknown.action, unknown.login_user_id, unknown.result) == ("login", "", "failure")
    assert "MySecretPassword1" not in str(unknown.row())


def test_operation_records_target_and_result(harness: _Harness) -> None:
    harness.login()
    harness.client.post("/api/items/42", params={"name": "合成の品目"})
    harness.client.post("/api/items/missing")
    harness.client.post("/api/items/broken")
    harness.client.post("/api/items/search")
    updated, missing, broken = harness.entries[1:]
    assert (updated.category, updated.screen, updated.operation) == (
        "operation",
        "品目",
        "品目を更新",
    )
    assert (updated.target_id, updated.target_name) == ("42", "合成の品目")
    assert (updated.route, updated.result) == ("/items/{item_id}", "success")
    assert (missing.target_id, missing.result, missing.http_status) == ("missing", "failure", 404)
    assert (broken.result, broken.http_status) == ("failure", 500)


def test_files_are_recorded_only_when_handed_over(harness: _Harness) -> None:
    harness.login()
    harness.entries.clear()
    harness.client.get("/api/items/i1/file")
    assert harness.entries == []  # 画面の表示
    harness.client.get("/api/items/i1/file?disposition=attachment")
    harness.client.get("/api/unnamed-file/secret")  # 表に無い route も残し、token は残さない
    harness.client.get("/api/items/i1/cut")  # 200 を返した後の失敗
    assert [(e.operation, e.target_id, e.result, e.http_status) for e in harness.entries] == [
        ("ファイルを取得", "i1", "success", 200),
        ("ファイルをダウンロード", "", "success", 200),
        ("一覧を出力", "i1", "failure", 200),
    ]


def test_forbidden_is_an_access_denial_once(harness: _Harness) -> None:
    harness.login()
    assert harness.client.delete("/api/items/42").status_code == 403
    (denied,) = harness.entries[1:]
    assert (denied.category, denied.action, denied.result) == ("access", "denied", "failure")
    assert (denied.screen, denied.target_name, denied.target_id) == ("品目", "品目を削除", "42")


def test_anonymous_and_unknown_routes_are_not_recorded(harness: _Harness) -> None:
    assert harness.client.post("/api/items/42").status_code == 401
    assert harness.client.post("/api/none").status_code == 404
    assert harness.entries == []


def test_page_view_uses_the_menu_name_and_checks_permission(harness: _Harness) -> None:
    harness.login()

    def view(permission: str) -> int:
        return harness.client.post(
            "/api/audit-logs/page-views", json={"permission": permission}
        ).status_code

    assert view("menu.items") == 200
    assert view("menu.hidden") == 403
    assert view("menu.unknown") == 422
    viewed, denied, unknown = harness.entries[1:]
    assert (viewed.action, viewed.target_name, viewed.result) == ("page_view", "品目", "success")
    assert (denied.action, denied.target_name) == ("denied", "画面の表示 / 権限の無い画面")
    assert unknown.result == "failure"


def test_user_management_targets_are_named(harness: _Harness) -> None:
    harness.login("system_admin", "Configured123A")
    created = harness.client.post(
        "/api/security/users",
        json={"login_user_id": "employee02", "display_name": "合成 花子", "role_ids": ["r1"]},
    )
    assert created.status_code == 200, created.text
    entry = harness.entries[-1]
    assert (entry.screen, entry.operation) == ("ユーザー管理", "ユーザーを登録")
    assert entry.target_name == "合成 花子（employee02）"
    assert entry.login_user_id == "system_admin"
    assert created.json()["data"]["temporary_password"] not in str(entry.row())


def test_api_key_mcp_calls_are_recorded_by_tool_without_arguments(harness: _Harness) -> None:
    harness.login()
    issued = harness.client.post(
        "/api/account/api-keys",
        json={"name": "合成のキー", "products": ["rag"], "expires_in_days": 30},
    )
    assert issued.status_code == 200, issued.text
    token = issued.json()["data"]["token"]
    assert token not in str([entry.row() for entry in harness.entries])
    before = len(harness.entries)

    def call(method: str, params: dict[str, Any] | None = None) -> None:
        response = harness.client.post(
            "/api/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert response.status_code == 200, response.text

    call("tools/list")
    call("tools/call", {"name": "synthetic_query", "arguments": {"question": "合成の質問"}})
    call("tools/call", {"name": "synthetic_query", "arguments": {"question": "fail"}})
    call("tools/call", {"name": "secret-in-name", "arguments": {}})
    ok, failed, unknown = harness.entries[before:]
    assert (ok.action, ok.target_name, ok.result) == ("mcp", "synthetic_query", "success")
    assert (ok.api_key_name, ok.login_user_id) == ("合成のキー", "employee01")
    assert failed.result == unknown.result == "failure"
    recorded = str([entry.row() for entry in harness.entries])
    assert "合成の質問" not in recorded and "secret-in-name" not in recorded


def test_record_failure_never_changes_the_response(
    harness: _Harness, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness.login()

    def broken(_entry: AuditLogEntry) -> None:
        raise RuntimeError("合成の失敗")

    monkeypatch.setattr(harness.service.audit_log, "record", broken)
    with caplog.at_level(logging.ERROR):
        assert harness.client.post("/api/items/42").json() == {"id": "42"}
    assert "audit_log_record_failed" in caplog.text


def _entry(**values: Any) -> AuditLogEntry:
    base: dict[str, Any] = {
        "category": "operation",
        "action": "operation",
        "product": "rag",
        "operation": "品目を更新",
        "result": "success",
        "http_method": "POST",
        "route": "/items/{item_id}",
    }
    return AuditLogEntry(**{**base, **values})


def test_search_filters_and_pages_in_the_system_timezone(harness: _Harness) -> None:
    store = harness.service.audit_log.store
    harness.login()
    # 東京の 12 月 2 日 00:00 は UTC の 12 月 1 日 15:00。
    store.append(
        [
            _entry(occurred_at=datetime(2026, 12, 1, 14, 59, tzinfo=UTC), target_name="前日"),
            _entry(occurred_at=datetime(2026, 12, 1, 15, 0, tzinfo=UTC), target_name="当日"),
            _entry(
                occurred_at=datetime(2026, 12, 2, 14, 59, tzinfo=UTC),
                target_name="当日の NL2SQL",
                product="nl2sql",
                result="failure",
                login_user_id="employee09",
            ),
        ]
    )

    def names(**params: Any) -> list[str]:
        response = harness.client.get("/api/audit-logs", params={"category": "operation", **params})
        assert response.status_code == 200, response.text
        return [item["target_name"] for item in response.json()["data"]["items"]]

    day = {"date_from": "2026-12-02", "date_to": "2026-12-02"}
    assert names(**day) == ["当日の NL2SQL", "当日"]
    assert names(**day, product="nl2sql") == names(result="failure") == ["当日の NL2SQL"]
    assert names(keyword="EMPLOYEE09") == ["当日の NL2SQL"]
    assert names(keyword="前日") == ["前日"]
    # 空白で区切ると、すべての語に合う行だけ（項目は語ごとに違ってよい）。
    assert names(keyword="当日 employee09") == ["当日の NL2SQL"]
    assert names(keyword="前日 employee09") == []
    page = harness.client.get(
        "/api/audit-logs", params={"category": "operation", "limit": 1, "offset": 1}
    ).json()["data"]
    assert (page["total"], page["has_next"], len(page["items"])) == (3, True, 1)
    assert page["items"][0]["occurred_at"] == "2026-12-01T15:00:00Z"
    assert names(sort="occurred_at", order="asc") == ["前日", "当日", "当日の NL2SQL"]
    assert (
        harness.client.get(
            "/api/audit-logs", params={"category": "operation", "sort": "user_name"}
        ).status_code
        == 422
    )
    reverse = {"category": "access", "date_from": "2026-12-03", "date_to": "2026-12-02"}
    assert harness.client.get("/api/audit-logs", params=reverse).status_code == 422


def test_csv_has_every_row_and_no_formula(harness: _Harness) -> None:
    harness.login()
    harness.service.audit_log.store.append(
        [_entry(target_name="=HYPERLINK(1)", product="agent"), *(_entry() for _ in range(1200))]
    )
    # 表計算ソフトは先頭が 0 の番号を数値にして 0 を落とすので、文字のままにする（#7233）。
    harness.service.audit_log.store.append([_entry(target_name="000123")])
    response = harness.client.get("/api/audit-logs/export.csv", params={"category": "operation"})
    assert response.status_code == 200
    assert response.content.startswith(b"\xef\xbb\xbf")
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    assert len(rows) == 1202
    assert {row["対象"] for row in rows} == {"", "'=HYPERLINK(1)", '="000123"'}
    assert {row["製品"] for row in rows} == {"RAG", "Agent"}
    # 出力したことも残る。
    assert harness.entries[-1].operation == "CSV をダウンロード"


def test_restricted_text_is_only_for_the_system_admin(harness: _Harness) -> None:
    """SQL の全文などは、一覧・CSV に出さず、詳細でも system_admin だけに返す（#7232）。"""
    secret = "SELECT 合成の列 FROM SYNTHETIC_TABLE"
    entry = _entry(
        action="admin_sql",
        detail={"statement_types": ["SELECT"], "affected_rows": 3, "duration_ms": 12},
        restricted={"sql": secret},
    )
    harness.service.audit_log.store.append([entry])
    path = f"/api/audit-logs/{entry.log_id}"
    harness.login()
    listed = harness.client.get("/api/audit-logs", params={"category": "operation"})
    exported = harness.client.get("/api/audit-logs/export.csv", params={"category": "operation"})
    shown = harness.client.get(path)
    assert secret not in listed.text + exported.text + shown.text
    (item,) = listed.json()["data"]["items"]
    assert (item["detail"]["affected_rows"], item["has_restricted"]) == (3, True)
    (row,) = csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff")))
    assert (row["SQL の種類"], row["影響行数"], row["所要時間（ミリ秒）"]) == ("SELECT", "3", "12")
    data = shown.json()["data"]
    assert (data["restricted"], data["has_restricted"]) == (None, True)
    assert harness.client.get("/api/audit-logs/unknown").status_code == 404
    harness.login("system_admin", "Configured123A")
    assert harness.client.get(path).json()["data"]["restricted"] == {"sql": secret}


def test_a_detailed_row_replaces_the_request_row(harness: _Harness) -> None:
    harness.login()
    before = len(harness.entries)
    assert harness.client.post("/api/items/detailed").status_code == 200
    (entry,) = harness.entries[before:]
    assert (entry.operation, entry.login_user_id, entry.route) == (
        "管理 SQL を実行",
        "employee01",
        "/items/detailed",
    )
    # 詳しい行は成功でも、その後に要求が失敗したら、失敗の行も残す。
    before = len(harness.entries)
    assert harness.client.post("/api/items/detailed?fail=true").status_code == 409
    assert [item.result for item in harness.entries[before:]] == ["success", "failure"]
    # 詳しい行が失敗を持っていれば、応答が成功でも失敗でも 1 行だけ。
    before = len(harness.entries)
    for fail in ("true", "false"):
        harness.client.post(f"/api/items/detailed?result=failure&fail={fail}")
    assert [item.result for item in harness.entries[before:]] == ["failure", "failure"]


def test_a_detailed_row_that_cannot_be_written_is_an_error() -> None:
    log = AuditLog(_FlakyStore(RuntimeError("ORA-01653"), failures=1), retention_days=lambda: 0)
    with pytest.raises(RuntimeError):
        log.record_now(_entry())


def test_unnamed_routes_reports_missing_and_stale_rows() -> None:
    paths: dict[str, dict[str, object]] = {
        "/api/new": {"post": {}, "get": {}},
        "/api/named": {"delete": {}},
    }
    events = {("DELETE", "/named"): NOT_RECORDED, ("PUT", "/gone"): operation("画面", "操作")}
    assert unnamed_routes(paths, events) == (["POST /new"], ["PUT /gone"])


# ---- 書き手 ----


class _FlakyStore:
    """`failures` 回だけ失敗する保存先。"""

    def __init__(self, error: Exception, failures: int) -> None:
        self.error, self.failures = error, failures
        self.rows: list[AuditLogEntry] = []
        self.purged: list[datetime] = []

    def append(self, entries: Sequence[AuditLogEntry]) -> None:
        if self.failures:
            self.failures -= 1
            raise self.error
        self.rows.extend(entries)

    def purge(self, cutoff: datetime) -> int:
        self.purged.append(cutoff)
        return 1

    def search(
        self, query: AuditLogQuery, *, limit: int, offset: int, sort: ListSort | None = None
    ) -> Any:
        raise NotImplementedError

    def iterate(self, query: AuditLogQuery) -> Iterator[AuditLogEntry]:
        raise NotImplementedError

    def get(self, log_id: str) -> AuditLogEntry | None:
        raise NotImplementedError


def _wait(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 5
    while not condition():
        assert time.monotonic() < deadline
        time.sleep(0.01)


def test_writer_retries_connection_errors_and_purges_once_a_day(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(writer_module, "RETRY_INTERVAL_SECONDS", 0.01)
    store = _FlakyStore(RuntimeError("DPY-6005: cannot connect"), failures=2)
    log = AuditLog(store, retention_days=lambda: 400)
    log.record(_entry())
    _wait(lambda: bool(store.purged))
    log.record(_entry())
    log.close()
    assert len(store.rows) == 2
    assert len(store.purged) == 1
    assert abs(datetime.now(UTC) - store.purged[0] - timedelta(days=400)) < timedelta(minutes=1)


def test_writer_reports_lost_rows_without_their_content(caplog: pytest.LogCaptureFixture) -> None:
    store = _FlakyStore(RuntimeError("ORA-12899: value too large"), failures=99)
    log = AuditLog(store, retention_days=lambda: 0)
    with caplog.at_level(logging.ERROR):
        log.record(_entry(target_name="合成の対象"))
        log.close()
    (record,) = [item for item in caplog.records if item.message == "audit_log_lost"]
    assert (record.__dict__["rows"], record.__dict__["reason"]) == (1, "write_failed")
    assert "合成の対象" not in str(record.__dict__)
    assert store.purged == []


def test_one_bad_row_does_not_lose_the_rest_of_the_batch() -> None:
    class Store(_FlakyStore):
        def append(self, entries: Sequence[AuditLogEntry]) -> None:
            if any(entry.target_name == "bad" for entry in entries):
                raise RuntimeError("ORA-12899: value too large")
            self.rows.extend(entries)

    store = Store(RuntimeError(), failures=0)
    log = AuditLog(store, retention_days=lambda: 0)
    log._write([_entry(target_name=name) for name in ("a", "bad", "b")])
    assert [entry.target_name for entry in store.rows] == ["a", "b"]


def test_rows_of_one_operation_are_kept_even_beyond_the_queue_size() -> None:
    sizes: list[int] = []

    class Store(_FlakyStore):
        def append(self, entries: Sequence[AuditLogEntry]) -> None:
            sizes.append(len(entries))
            super().append(entries)

    store = Store(RuntimeError(), failures=0)
    log = AuditLog(store, retention_days=lambda: 0)
    count = writer_module.QUEUE_SIZE + 1
    log.record(*[_entry()] * count)
    log.record(_entry(target_name="次の操作"))
    log.close()
    assert len(store.rows) == count + 1
    assert store.rows[-1].target_name == "次の操作"
    assert max(sizes) <= writer_module.BATCH_SIZE


def test_row_fits_the_columns_in_bytes() -> None:
    assert _entry(target_name="\ud800x").row()["target_name"] == "?x"
    row = _entry(user_name="漢" * 1000, target_name="a\x00b", screen="").row()
    assert len(row["user_name"].encode()) <= 1000
    assert (row["target_name"], row["screen"]) == ("ab", None)
    assert row["occurred_at"].tzinfo is None


def test_ai_runs_are_sorted_by_duration(harness: _Harness) -> None:
    harness.login()
    harness.service.audit_log.store.append(
        [
            _entry(category="ai", target_name=name, detail=detail)
            for name, detail in (
                ("遅い", {"duration_ms": 9000}),
                ("記録なし", {}),
                ("速い", {"duration_ms": 80}),
            )
        ]
    )

    def names(order: str) -> list[str]:
        response = harness.client.get(
            "/api/audit-logs", params={"category": "ai", "sort": "duration", "order": order}
        )
        assert response.status_code == 200, response.text
        return [item["target_name"] for item in response.json()["data"]["items"]]

    assert names("asc") == ["速い", "遅い", "記録なし"]
    assert names("desc") == ["遅い", "速い", "記録なし"]


def test_oracle_store_binds_every_condition(monkeypatch: pytest.MonkeyPatch) -> None:
    # この package の環境には oracledb が無い（製品が持つ）。型の名前だけを差し込む。
    monkeypatch.setitem(
        sys.modules, "oracledb", SimpleNamespace(DB_TYPE_TIMESTAMP=object(), DB_TYPE_CLOB=object())
    )
    statements: list[tuple[str, dict[str, Any]]] = []

    class Cursor:
        arraysize = 0

        def __enter__(self) -> Cursor:
            return self

        def __exit__(self, *_: object) -> None: ...
        def setinputsizes(self, **_: object) -> None: ...
        def execute(self, sql: str, binds: dict[str, Any], **_: object) -> None:
            statements.append((sql, binds))

        def fetchone(self) -> tuple[int]:
            return (0,)

        def fetchall(self) -> list[Any]:
            return []

    @contextmanager
    def connection() -> Iterator[Any]:
        yield SimpleNamespace(cursor=Cursor)

    OracleAuditLogStore(connection).search(
        AuditLogQuery(
            category="access",
            occurred_from=datetime(2026, 12, 1, tzinfo=UTC),
            product="rag",
            action="login",
            result="failure",
            keyword="50%_a ' OR 1=1",
        ),
        limit=20,
        offset=40,
        sort=ListSort("duration", True),
    )
    for sql, binds in statements:
        assert "1=1" not in sql and "50" not in sql
        assert binds["q_term0"] == "50%_a"
        assert {name for name in binds if f":{name}" in sql} == set(binds)
    assert "RETURNING NUMBER) DESC NULLS LAST, OCCURRED_AT DESC, LOG_ID DESC" in statements[-1][0]


def test_oracle_detail_reads_text_and_native_json() -> None:
    """`IS JSON` の列は、文字列でも dict でも同じ値になる。"""
    entry = replace(_entry(), detail={"affected_rows": 3}, restricted={"sql": "SELECT 1 FROM DUAL"})
    row = entry.row()
    columns = [name.lower() for name in _COLUMNS]
    base = tuple(row[name] for name in columns)
    failure: list[Exception] = []
    rows: list[tuple[Any, ...] | None] = []

    class Cursor:
        def __enter__(self) -> Cursor:
            return self

        def __exit__(self, *_: object) -> None: ...
        def execute(self, sql: str, binds: dict[str, Any], *, fetch_lobs: bool) -> None:
            assert binds == {"log_id": entry.log_id} and fetch_lobs is False
            assert sql.index("DETAIL_JSON") < sql.rindex("RESTRICTED_JSON")
            if failure:
                raise failure[0]

        def fetchone(self) -> tuple[Any, ...] | None:
            return rows.pop(0)

    @contextmanager
    def connection() -> Iterator[Any]:
        yield SimpleNamespace(cursor=Cursor)

    store = OracleAuditLogStore(connection)
    rows += [
        (*base, row["detail_json"], 1, row["restricted_json"]),
        (*base, {"affected_rows": 3}, 1, {"sql": "SELECT 1 FROM DUAL"}),
        (*base, None, 0, None),
        None,
    ]
    for _ in range(2):
        loaded = store.get(entry.log_id)
        assert loaded is not None
        assert (loaded.detail, loaded.restricted, loaded.has_restricted) == (
            entry.detail,
            entry.restricted,
            True,
        )
    empty = store.get(entry.log_id)
    assert empty is not None and (empty.detail, empty.restricted) == ({}, {})
    assert store.get(entry.log_id) is None

    # 後から足した列がまだ無い DB では、システムテーブルの更新を案内する。
    failure.append(RuntimeError("ORA-00904: invalid identifier"))
    with pytest.raises(SecurityApiError) as caught:
        store.get(entry.log_id)
    assert (caught.value.status_code, caught.value.code) == (
        409,
        "SECURITY_SCHEMA_MIGRATION_REQUIRED",
    )


def test_ddl_only_adds_objects() -> None:
    # 3 製品が起動・配備のたびに流すので、列の追加までにする（消す・変える文を入れない）。
    assert all(
        statement.split()[0] == "CREATE"
        or statement.startswith("ALTER TABLE PLATFORM_AUDIT_LOGS ADD (")
        for statement in AUDIT_LOG_DDL
    )


def test_a_resent_batch_is_already_written(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(
        sys.modules, "oracledb", SimpleNamespace(DB_TYPE_TIMESTAMP=object(), DB_TYPE_CLOB=object())
    )
    calls: list[str] = []

    class Cursor:
        def __enter__(self) -> Cursor:
            return self

        def __exit__(self, *_: object) -> None: ...
        def setinputsizes(self, **_: object) -> None: ...
        def executemany(self, _sql: str, _rows: list[Any]) -> None:
            raise RuntimeError("ORA-00001: unique constraint violated")

    @contextmanager
    def connection() -> Iterator[Any]:
        yield SimpleNamespace(
            cursor=Cursor,
            commit=lambda: calls.append("commit"),
            rollback=lambda: calls.append("rollback"),
        )

    OracleAuditLogStore(connection).append([_entry()])
    assert calls == ["rollback"]
