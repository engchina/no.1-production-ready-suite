"""3 製品共通の質問テンプレート（#7273）: 見え方・共通の管理の権限・CSV / Word の出力。"""

from __future__ import annotations

import csv
import io
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from docx import Document
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from pr_backend_core.api import ListSort
from pr_backend_core.observability.audit_target import AuditTarget, audit_target_var

from pr_system_settings.audit_log.events import COMMON_AUDIT_EVENTS
from pr_system_settings.auth.domain import Principal, UserIdentity
from pr_system_settings.auth.errors import SecurityApiError
from pr_system_settings.auth.migrations import PLATFORM_AUTH_DDL
from pr_system_settings.auth.service import AuthService
from pr_system_settings.question_templates.records import (
    QUESTION_TEMPLATE_DDL,
    InMemoryQuestionTemplateStore,
    OracleQuestionTemplateStore,
    QuestionTemplate,
    QuestionTemplateQuery,
)
from pr_system_settings.question_templates.router import build_question_templates_router

MANAGE = "synthetic.question_templates.manage"
BODY = '=SUM(A1)\n  "引用符", カンマ\tタブ\n\n最後の行 😀👨‍👩‍👧'


def _principal(user: str, *permissions: str, admin: bool = False) -> Principal:
    return Principal(
        user_uuid=user,
        login_user_id=user,
        display_name=user,
        status="ACTIVE",
        force_password_change=False,
        role_codes=["SYSTEM_ADMIN"] if admin else [],
        permissions=set(permissions),
        session_id="",
        csrf_token_hash="",
    )


PRINCIPALS = {
    "a": _principal("a"),
    "b": _principal("b"),
    "manager": _principal("manager", MANAGE),
    "admin": _principal("admin", admin=True),
}


class _Api:
    def __init__(self) -> None:
        self.store = InMemoryQuestionTemplateStore()
        self.audit = AuditTarget()
        service = SimpleNamespace(
            question_templates=self.store,
            display_identities=lambda uuids: {
                uuid: UserIdentity(uuid, uuid, f"利用者 {uuid.upper()}") for uuid in uuids
            },
        )
        app = FastAPI()

        @app.exception_handler(SecurityApiError)
        async def error(_request: Request, exc: SecurityApiError) -> JSONResponse:
            return JSONResponse({"code": exc.code}, exc.status_code)

        @app.middleware("http")
        async def audit(request: Request, call_next: Any) -> Any:
            self.audit = AuditTarget()
            token = audit_target_var.set(self.audit)
            try:
                return await call_next(request)
            finally:
                audit_target_var.reset(token)

        app.include_router(
            build_question_templates_router(
                get_service=lambda: cast(AuthService, service),
                get_settings=lambda: SimpleNamespace(timezone="Asia/Tokyo"),
                current_principal=lambda request: PRINCIPALS[request.headers["x-user"]],
                manage_permission=MANAGE,
            )
        )
        self.client = TestClient(app)

    def call(self, user: str, method: str, path: str = "", **kwargs: Any) -> Any:
        headers = {"x-user": user, **kwargs.pop("headers", {})}
        return self.client.request(method, f"/question-templates{path}", headers=headers, **kwargs)

    def create(self, user: str, name: str, **values: Any) -> dict[str, Any]:
        response = self.call(user, "POST", json=_content(name, **values))
        assert response.status_code == 201, response.text
        return cast(dict[str, Any], response.json()["data"])

    def names(self, user: str, **params: Any) -> list[str]:
        response = self.call(user, "GET", params=params)
        assert response.status_code == 200, response.text
        return [item["name"] for item in response.json()["data"]["items"]]


def _content(name: str, **values: Any) -> dict[str, Any]:
    return {"name": name, "body": "合成の本文", "products": ["rag"], **values}


@pytest.fixture
def api() -> _Api:
    return _Api()


def _rows(response: Any) -> list[list[str]]:
    assert response.content.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"), newline="")))


def _docx_text(response: Any) -> str:
    document = Document(io.BytesIO(response.content))
    cells = [cell.text for table in document.tables for cell in table._cells]
    return "\n".join([*(paragraph.text for paragraph in document.paragraphs), *cells])


def test_personal_templates_of_others_are_never_visible(api: _Api) -> None:
    api.create("manager", "共通 10", kind="shared")
    mine = api.create("a", "個人 A")
    api.create("b", "個人 B")

    assert api.names("a") == ["個人 A", "共通 10"]
    assert api.names("a", keyword="個人 B") == []
    assert api.names("b", kind="personal") == ["個人 B"]
    assert set(api.names("manager")) == {"共通 10"}  # 共通の管理の権限でも、個人の物は見えない

    path = f"/{mine['template_id']}"
    for user in ("b", "manager"):
        assert api.call(user, "GET", path).status_code == 404
        for export_format in ("csv", "docx"):
            params = {"format": export_format}
            assert api.call(user, "GET", f"{path}/export", params=params).status_code == 404
            exported = api.call(user, "GET", "/export", params=params)
            text = _docx_text(exported) if export_format == "docx" else str(_rows(exported))
            assert "共通 10" in text and "個人 A" not in text
        update = {**_content("書き換え"), "version": 1}
        assert api.call(user, "PATCH", path, json=update).status_code == 404
        assert api.call(user, "DELETE", path, headers={"If-Match": '"1"'}).status_code == 404
    assert api.names("a", kind="personal") == ["個人 A"]


def test_system_admin_can_only_read_and_delete_others(api: _Api) -> None:
    mine = api.create("a", "個人 A")
    assert mine["owner_name"] is None
    shared = api.create("manager", "共通", kind="shared")
    word = api.call("admin", "GET", f"/{shared['template_id']}/export", params={"format": "docx"})
    assert "利用者" not in _docx_text(word)  # 共通には持ち主が無い
    api.call("manager", "DELETE", f"/{shared['template_id']}", headers={"If-Match": '"1"'})
    path = f"/{mine['template_id']}"
    seen = api.call("admin", "GET", path).json()["data"]
    assert (seen["owner_name"], seen["can_edit"], seen["can_delete"]) == ("利用者 A", False, True)
    update = {**_content("書き換え"), "version": 1}
    assert api.call("admin", "PATCH", path, json=update).status_code == 403
    exported = api.call("admin", "GET", "/export", params={"format": "csv"})
    assert _rows(exported)[1][5] == "利用者 A"
    # チャットで選ぶ一覧には、自分の物と共通だけを出す。
    assert api.names("admin") == ["個人 A"]
    assert api.names("admin", usable=True) == []
    assert api.call("admin", "DELETE", path, headers={"If-Match": '"1"'}).status_code == 200
    assert api.names("a") == []


def test_shared_templates_need_the_manage_permission(api: _Api) -> None:
    denied = api.call("a", "POST", json=_content("共通", kind="shared"))
    assert denied.status_code == 403
    shared = api.create("manager", "共通", kind="shared")
    path = f"/{shared['template_id']}"
    seen = api.call("a", "GET", path).json()["data"]
    assert (seen["can_edit"], seen["can_delete"]) == (False, False)
    update = {**_content("共通の改訂"), "version": 1}
    assert api.call("a", "PATCH", path, json=update).status_code == 403
    assert api.call("a", "DELETE", path, headers={"If-Match": '"1"'}).status_code == 403
    assert api.call("a", "GET").json()["data"]["can_manage_shared"] is False

    assert api.call("manager", "PATCH", path, json=update).json()["data"]["version"] == 2
    # 古い版の更新・削除は、後の変更を消さない。
    assert api.call("manager", "PATCH", path, json=update).status_code == 409
    assert api.call("manager", "DELETE", path, headers={"If-Match": '"1"'}).status_code == 409
    assert api.call("manager", "DELETE", path).status_code == 428
    # 種類は作った後に変えられない（個人の物を共通にすり替えられない）。
    assert (
        api.call("manager", "PATCH", path, json={**update, "kind": "personal"}).status_code == 422
    )


def test_filters_paging_and_name_order(api: _Api) -> None:
    for number in (10, 2, 1):
        api.create("a", f"型{number}", description=f"説明 {number}%", products=["nl2sql", "rag"])
    api.create("a", "Agent 用", products=["agent"])
    assert api.names("a", product="nl2sql") == ["型1", "型2", "型10"]
    assert api.names("a", keyword="型 10%") == ["型10"]
    assert api.names("a", product="nl2sql", sort="name", order="desc") == ["型10", "型2", "型1"]
    assert api.names("a", sort="updated_at", order="asc") == ["型10", "型2", "型1", "Agent 用"]
    assert api.call("a", "GET", params={"sort": "body"}).status_code == 422
    page = api.call("a", "GET", params={"limit": 1, "offset": 1, "product": "rag"}).json()["data"]
    assert (page["total"], page["has_next"], page["items"][0]["name"]) == (3, True, "型2")
    assert page["items"][0]["products"] == ["rag", "nl2sql"]


@pytest.mark.parametrize("suffix", ["", "/one"])
def test_exports_keep_the_body(api: _Api, suffix: str) -> None:
    created = api.create("a", "=名前", description="-説明", body=BODY)
    path = f"/{created['template_id']}/export" if suffix else "/export"
    header, row = _rows(api.call("a", "GET", path, params={"format": "csv"}))
    assert header == ["名前", "説明", "本文", "種類", "使う製品", "更新日時"]
    # 表計算ソフトが式として実行しないよう、先頭に ' を足す。ほかの字は変えない。
    assert row[:5] == ["'=名前", "'-説明", "'" + BODY, "個人", "RAG"]

    word = api.call("a", "GET", path, params={"format": "docx"})
    assert 'filename="question-templates.docx"' in word.headers["content-disposition"]
    document = Document(io.BytesIO(word.content))
    assert [table.cell(0, 0).text for table in document.tables] == [BODY]
    assert "=名前" in [paragraph.text for paragraph in document.paragraphs]


def test_word_and_csv_without_rows(api: _Api) -> None:
    assert len(_rows(api.call("a", "GET", "/export", params={"format": "csv"}))) == 1
    word = api.call("a", "GET", "/export", params={"format": "docx"})
    assert "該当するテンプレートはありません" in _docx_text(word)
    assert api.call("a", "GET", "/export", params={"format": "md"}).status_code == 422


@pytest.mark.parametrize(
    "values",
    [
        {"name": "  "},
        {"name": "改行\n入り"},
        {"body": " \n"},
        {"body": "制御\x07文字"},
        {"body": "あ" * 4001},
        {"products": []},
        {"products": ["other"]},
    ],
)
def test_invalid_content_is_rejected(api: _Api, values: dict[str, Any]) -> None:
    assert api.call("a", "POST", json={**_content("名前"), **values}).status_code == 422


def test_line_breaks_are_normalized(api: _Api) -> None:
    assert api.create("a", "改行", body="1\r\n2\r3")["body"] == "1\n2\n3"


def test_audit_target_never_has_personal_names_or_bodies(api: _Api) -> None:
    mine = api.create("a", "秘密の名前", body="秘密の本文")
    assert (api.audit.target_id, api.audit.target_name) == (
        mine["template_id"],
        "個人のテンプレート",
    )
    api.call("a", "GET", f"/{mine['template_id']}/export", params={"format": "csv"})
    assert api.audit.target_name == "個人のテンプレート"
    api.call("a", "GET", "/export", params={"format": "docx"})
    assert api.audit.target_name == "Word・1 件"
    api.create("manager", "共通の名前", kind="shared")
    assert api.audit.target_name == "共通の名前"


def test_every_write_and_export_is_audited(api: _Api) -> None:
    routes = {
        (method.upper(), path)
        for path, methods in cast(FastAPI, api.client.app).openapi()["paths"].items()
        for method in methods
        if method != "get" or path.endswith("/export")
    }
    assert len(routes) == 5
    assert routes <= COMMON_AUDIT_EVENTS.keys()


class _Cursor:
    rowcount = 0

    def __init__(self, error: str = "") -> None:
        self.error = error
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def __enter__(self) -> _Cursor:
        return self

    def __exit__(self, *_args: object) -> None: ...

    def setinputsizes(self, **_sizes: Any) -> None: ...

    def execute(self, sql: str, binds: dict[str, Any], **_options: Any) -> None:
        if self.error:
            raise RuntimeError(self.error)
        self.calls.append((sql, binds))

    def fetchone(self) -> tuple[int]:
        return (1,)

    def fetchall(self) -> list[tuple[Any, ...]]:
        return [("t1", None, "名前", None, BODY, "nl2sql,rag", 3, datetime(2026, 12, 1))]


def _oracle(cursor: _Cursor) -> OracleQuestionTemplateStore:
    @contextmanager
    def connect() -> Iterator[Any]:
        yield SimpleNamespace(cursor=lambda: cursor, commit=lambda: None)

    return OracleQuestionTemplateStore(connect)


def test_oracle_search_limits_the_owner_and_binds_values() -> None:
    cursor = _Cursor()
    query = QuestionTemplateQuery(
        owner_user_uuid="a", kind="personal", product="rag", keyword="50%' a_b"
    )
    rows, total = _oracle(cursor).search(
        query, limit=10, offset=20, sort=ListSort("updated_at", True)
    )
    assert total == 1
    assert (rows[0].kind, rows[0].products, rows[0].body) == ("shared", ("rag", "nl2sql"), BODY)
    sql, binds = cursor.calls[-1]
    assert "(OWNER_USER_UUID IS NULL OR OWNER_USER_UUID = :owner_user_uuid)" in sql
    assert "OWNER_USER_UUID IS NOT NULL" in sql
    assert "50" not in sql
    assert "ORDER BY UPDATED_AT DESC NULLS LAST, " in sql
    assert binds == {
        "owner_user_uuid": "a",
        "product": "rag",
        "term0": "50%'",
        "term1": "a_b",
        "page_offset": 20,
        "page_limit": 10,
    }


@pytest.mark.parametrize(
    ("error", "status"), [("ORA-00942: table or view does not exist", 409), ("DPY-6005", 503)]
)
def test_oracle_errors_ask_for_the_migration_or_a_retry(error: str, status: int) -> None:
    with pytest.raises(SecurityApiError) as caught:
        _oracle(_Cursor(error)).get("t1")
    assert caught.value.status_code == status


def test_oracle_update_and_delete_check_the_version(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "oracledb", SimpleNamespace(DB_TYPE_CLOB="clob"))
    cursor = _Cursor()
    template = QuestionTemplate("t1", None, "名前", "", "本文", ("rag",))
    assert not _oracle(cursor).update(template, expected_version=3)
    assert not _oracle(cursor).delete("t1", expected_version=3)
    for sql, binds in cursor.calls:
        assert "VERSION_NO = :expected_version" in sql and binds["expected_version"] == 3


def test_the_table_is_added_by_the_common_migration() -> None:
    assert set(QUESTION_TEMPLATE_DDL) <= set(PLATFORM_AUTH_DDL)
