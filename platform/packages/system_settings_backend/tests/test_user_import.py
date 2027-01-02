"""CSV からのユーザーの取り込みと一時パスワードの一括発行（#7233）。DB は使わない。"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from pydantic import BaseModel
from test_auth import ADMIN_PASSWORD, _admin, _grant, _ProductService, _service

from pr_system_settings.audit_log.events import COMMON_AUDIT_EVENTS
from pr_system_settings.audit_log.middleware import AuditLogMiddleware
from pr_system_settings.audit_log.records import InMemoryAuditLogStore
from pr_system_settings.auth.domain import (
    SYSTEM_ADMIN_ROLE_ID,
    UNISSUED_PASSWORD_HASH,
    Principal,
    RoleRecord,
    UserRecord,
)
from pr_system_settings.auth.errors import LoginFailed, SecurityApiError
from pr_system_settings.auth.router import DisplayTimezoneData, build_auth_router
from pr_system_settings.auth.store import InMemoryAuthStore
from pr_system_settings.auth.user_import import (
    DEFAULT_USER_IMPORT_COLUMNS,
    UserImportKind,
    UserImportRejected,
    parse_user_csv,
    user_import_columns,
)
from pr_system_settings.users_roles import RoleData

COLUMNS = user_import_columns(DEFAULT_USER_IMPORT_COLUMNS)
HEADER = DEFAULT_USER_IMPORT_COLUMNS
ROLE_ID = "role-staff"


def _csv(*rows: str, header: str = HEADER, encoding: str = "utf-8") -> bytes:
    return "\r\n".join((header, *rows)).encode(encoding)


def _people(numbers: range, department: str = "部門 A") -> list[str]:
    return [
        f"S{number:05d},利用者 {number},{department},グループ {number % 7}" for number in numbers
    ]


def _setup() -> tuple[_ProductService, InMemoryAuthStore, Principal]:
    service, store = _service()
    store.roles[ROLE_ID] = RoleRecord(ROLE_ID, "STAFF", "一般", "", False, False, 1)
    return service, store, _admin(service)


def _import(
    service: _ProductService, actor: Principal, content: bytes, confirmation: str = ""
) -> dict[UserImportKind, int]:
    plan = service.preview_user_import(content, role_id=ROLE_ID, actor=actor)
    applied = service.import_users(
        content,
        role_id=ROLE_ID,
        digest=plan.digest(ROLE_ID),
        confirmation=confirmation,
        actor=actor,
    )
    kinds: tuple[UserImportKind, ...] = ("add", "update", "disable", "enable")
    counts = {kind: applied.count(kind) for kind in kinds}
    assert counts == {kind: plan.count(kind) for kind in kinds}
    return counts


def _user(store: InMemoryAuthStore, login_user_id: str) -> UserRecord:
    user = store.get_user_by_login_user_id(login_user_id)
    assert user is not None
    return user


# ---- CSV の読み取り ----


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "cp932"])
def test_reads_the_same_rows_in_every_supported_encoding(encoding: str) -> None:
    rows = parse_user_csv(_csv("S1,髙橋　一郎,部門 A,", ",,,", encoding=encoding), COLUMNS)

    assert [(row.line, row.login_user_id, row.display_name, row.group_name) for row in rows] == [
        (2, "S1", "髙橋　一郎", "")
    ]


def test_reads_columns_by_name_in_any_order() -> None:
    rows = parse_user_csv(
        _csv("x,G,D,N,S1", header="備考,グループ,部,名前,番号"), ("番号", "名前", "部", "グループ")
    )

    assert (
        rows[0].login_user_id,
        rows[0].display_name,
        rows[0].department,
        rows[0].group_name,
    ) == (
        "S1",
        "N",
        "D",
        "G",
    )


@pytest.mark.parametrize(
    ("content", "line", "column", "message"),
    [
        (_csv("S1,A,B", header="職員番号,氏名,所属部門"), 1, "所属グループ", "列がありません"),
        (_csv(header=HEADER), None, "", "ユーザーの行がありません"),
        (b"", 1, "職員番号", "列がありません"),
        (_csv("S1,A,B,C", "S2,,B,C"), 3, "氏名", "値がありません"),
        (_csv("S1,A,B,C", "s1,A,B,C"), 3, "職員番号", "2 行目と同じ"),
        (_csv("番号 1,A,B,C"), 2, "職員番号", "英数字"),
        (_csv("SYSTEM_ADMIN,A,B,C"), 2, "職員番号", "構成管理者専用"),
        (_csv("S1,A,B"), 2, "", "列の数"),
        (_csv(f"S1,{'あ' * 257},B,C"), 2, "氏名", "256 文字以内"),
        (_csv(f"S1,A,{'あ' * 513},C"), 2, "所属部門", "512 文字以内"),
        (_csv(f"S1,A,B,{'あ' * 513}"), 2, "所属グループ", "512 文字以内"),
        (_csv('S1,"A\nB",B,C'), 2, "氏名", "使えない文字"),
        # 閉じていない引用符で、残りの行を 1 つの値として読まない。
        (_csv("S1,A,B,C", 'S2,"A,B,C', "S3,A,B,C"), 3, "", "引用符"),
        (b"\xef\xbb\xbf\x81", None, "", "文字コード"),
    ],
)
def test_reports_the_line_and_the_reason(
    content: bytes, line: int | None, column: str, message: str
) -> None:
    with pytest.raises(UserImportRejected) as raised:
        parse_user_csv(content, COLUMNS)

    problem = raised.value.problems[0]
    assert (problem.line, problem.column) == (line, column)
    assert message in problem.message


@pytest.mark.parametrize("value", ["番号,氏名,部門", "番号,氏名,部門,", "番号,番号,部門,グループ"])
def test_column_setting_needs_four_different_names(value: str) -> None:
    with pytest.raises(ValueError, match="PLATFORM_USER_IMPORT_COLUMNS"):
        user_import_columns(value)


# ---- 反映 ----


def test_imports_1500_people_and_applies_the_next_file_as_previewed() -> None:
    service, store, admin = _setup()
    manual, _ = service.create_user(
        login_user_id="manual",
        display_name="手動",
        role_ids=[ROLE_ID],
        temporary_password=None,
        actor=admin,
    )
    before = {user.user_uuid: user for user in store.list_users()}

    assert _import(service, admin, _csv(*_people(range(1500)))) == {
        "add": 1500,
        "update": 0,
        "disable": 0,
        "enable": 0,
    }
    # 100 人が抜け、50 人が異動し、20 人が増える。
    second = _csv(*_people(range(100, 150), "部門 B"), *_people(range(150, 1520)))
    assert _import(service, admin, second) == {
        "add": 20,
        "update": 50,
        "disable": 100,
        "enable": 0,
    }
    assert (_user(store, "S00000").status, _user(store, "S00100").department) == (
        "DISABLED",
        "部門 B",
    )
    # 抜けた人のうち 30 人が戻る。
    third = _csv(
        *_people(range(30)), *_people(range(100, 150), "部門 B"), *_people(range(150, 1520))
    )
    assert _import(service, admin, third) == {
        "add": 0,
        "update": 0,
        "disable": 0,
        "enable": 30,
    }
    assert _user(store, "S00000").status == "ACTIVE"

    # 手動で登録したユーザーと管理者は変わらない。
    assert {uuid: store.get_user(uuid) for uuid in before} == before
    assert manual.user_uuid in before


def test_nothing_changes_when_one_row_is_wrong() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(20))))
    before = store.list_users()

    with pytest.raises(UserImportRejected):
        service.import_users(
            _csv(*_people(range(5, 30)), "S1,,部門 A,"),
            role_id=ROLE_ID,
            digest="",
            confirmation="ADMIN_EXECUTE",
            actor=admin,
        )

    assert store.list_users() == before


def test_rejects_a_row_that_collides_with_a_manual_user() -> None:
    service, store, admin = _setup()

    with pytest.raises(UserImportRejected) as raised:
        service.preview_user_import(
            _csv("S1,A,B,C", "admin,別人,B,C"), role_id=ROLE_ID, actor=admin
        )

    assert [(item.line, "手動で登録" in item.message) for item in raised.value.problems] == [
        (3, True)
    ]
    assert store.get_user_by_login_user_id("s1") is None


def test_disabling_more_than_ten_percent_needs_the_confirmation_word() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(20))))

    # 2 / 20 = 10% は要らない。
    assert not service.preview_user_import(
        _csv(*_people(range(2, 20))), role_id=ROLE_ID, actor=admin
    ).confirmation_required
    content = _csv(*_people(range(3, 20)))
    # 固定の確認語は ADMIN_EXECUTE だけ（D-7448）。
    for wrong in ("", "無効化"):
        with pytest.raises(SecurityApiError) as raised:
            _import(service, admin, content, confirmation=wrong)
        assert raised.value.code == "SECURITY_USER_IMPORT_CONFIRMATION_REQUIRED"
    assert _user(store, "S00000").status == "ACTIVE"

    assert _import(service, admin, content, confirmation="ADMIN_EXECUTE")["disable"] == 3


def test_a_change_after_the_preview_stops_the_import() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(20))))
    content = _csv(*_people(range(1, 20)))
    digest = service.preview_user_import(content, role_id=ROLE_ID, actor=admin).digest(ROLE_ID)
    user = _user(store, "S00000")
    service.update_user(
        user.user_uuid,
        expected_version=user.version,
        display_name=user.display_name,
        status="DISABLED",
        role_ids=user.role_ids,
        actor=admin,
    )

    with pytest.raises(SecurityApiError) as raised:
        service.import_users(content, role_id=ROLE_ID, digest=digest, confirmation="", actor=admin)

    assert raised.value.code == "SECURITY_USER_IMPORT_CHANGED"


def test_users_disabled_by_an_administrator_stay_disabled() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(20))))
    user = _user(store, "S00000")
    service.update_user(
        user.user_uuid,
        expected_version=user.version,
        display_name=user.display_name,
        status="DISABLED",
        role_ids=user.role_ids,
        actor=admin,
    )

    assert _import(service, admin, _csv(*_people(range(20))))["enable"] == 0
    assert _user(store, "S00000").status == "DISABLED"


def test_the_actor_cannot_disable_themself_or_grant_system_admin() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(20))))
    actor = _user(store, "S00000")
    _grant(store, "rag", ROLE_ID, "menu.security_users")
    principal = Principal(
        actor.user_uuid,
        actor.login_user_id,
        actor.display_name,
        "ACTIVE",
        False,
        ["STAFF"],
        {"menu.security_users"},
        "session",
        "",
        role_ids=[ROLE_ID],
    )

    with pytest.raises(UserImportRejected) as raised:
        service.preview_user_import(_csv(*_people(range(1, 20))), role_id=ROLE_ID, actor=principal)
    assert "あなた" in raised.value.problems[0].message
    with pytest.raises(SecurityApiError):
        service.preview_user_import(
            _csv(*_people(range(20))), role_id=SYSTEM_ADMIN_ROLE_ID, actor=admin
        )


def test_an_actor_cannot_change_users_with_stronger_roles() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(20))))
    strong = "role-strong"
    store.roles[strong] = RoleRecord(strong, "STRONG", "強い", "", False, False, 1)
    _grant(store, "rag", strong, "menu.security_users", "menu.search")
    _grant(store, "rag", ROLE_ID, "menu.security_users")
    store.users[_user(store, "S00000").user_uuid].role_ids = [strong]
    actor = _user(store, "S00001")
    principal = Principal(
        actor.user_uuid,
        actor.login_user_id,
        actor.display_name,
        "ACTIVE",
        False,
        ["STAFF"],
        {"menu.security_users"},
        "session",
        "",
        role_ids=[ROLE_ID],
    )

    with pytest.raises(UserImportRejected) as raised:
        service.preview_user_import(_csv(*_people(range(1, 20))), role_id=ROLE_ID, actor=principal)

    assert "権限がありません" in raised.value.problems[0].message


def test_the_name_of_an_imported_user_is_changed_only_by_the_csv() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(1))))
    user = _user(store, "S00000")

    with pytest.raises(SecurityApiError, match="CSV"):
        service.update_user(
            user.user_uuid,
            expected_version=user.version,
            display_name="別名",
            status="ACTIVE",
            role_ids=user.role_ids,
            actor=admin,
        )


# ---- 一時パスワード ----


def test_an_imported_user_signs_in_only_after_a_password_is_issued() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(3))))
    user = _user(store, "S00000")
    assert not user.password_issued
    for password in (UNISSUED_PASSWORD_HASH, "", "Anything!12345"):
        with pytest.raises(LoginFailed):
            service.login("S00000", password)

    issued = service.issue_passwords([user.user_uuid], actor=admin)
    principal, _, _ = service.login("S00000", issued[0][1])

    assert principal.force_password_change
    assert principal.affiliation == "部門 A / グループ 0"
    assert not _user(store, "S00001").password_issued


def test_passwords_are_not_issued_to_users_who_already_chose_one() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(3))))
    users = [_user(store, f"S0000{number}") for number in range(3)]
    store.set_password(users[0].user_uuid, "own", force_change=False)
    store.users[users[1].user_uuid].status = "DISABLED"

    issued = service.issue_passwords([user.user_uuid for user in users], actor=admin)

    assert [user.login_user_id for user, _ in issued] == ["S00002"]
    assert _user(store, "S00000").password_hash == "own"


def test_unmanageable_users_are_skipped_without_blocking_the_others() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(4))))
    strong = "role-strong"
    store.roles[strong] = RoleRecord(strong, "STRONG", "強い", "", False, False, 1)
    _grant(store, "rag", strong, "menu.security_users", "menu.search")
    _grant(store, "rag", ROLE_ID, "menu.security_users")
    store.users[_user(store, "S00000").user_uuid].role_ids = [strong]
    store.users[_user(store, "S00001").user_uuid].is_bootstrap_admin = True
    actor = _user(store, "S00003")
    principal = Principal(
        actor.user_uuid,
        actor.login_user_id,
        actor.display_name,
        "ACTIVE",
        False,
        ["STAFF"],
        {"menu.security_users"},
        "session",
        "",
        role_ids=[ROLE_ID],
    )
    before = {number: _user(store, f"S0000{number}").password_hash for number in (0, 1)}

    issued = service.issue_passwords(
        [_user(store, f"S0000{number}").user_uuid for number in range(3)], actor=principal
    )

    assert [user.login_user_id for user, _ in issued] == ["S00002"]
    assert {number: _user(store, f"S0000{number}").password_hash for number in before} == before


# ---- 自動の削除 ----


def test_only_users_missing_from_the_csv_for_30_days_are_deleted() -> None:
    service, store, admin = _setup()
    _import(service, admin, _csv(*_people(range(40))))
    _import(service, admin, _csv(*_people(range(3, 40))))
    now = datetime.now(UTC)
    store.users[_user(store, "S00000").user_uuid].import_disabled_at = now - timedelta(days=31)
    store.users[_user(store, "S00001").user_uuid].import_disabled_at = now - timedelta(days=29)
    by_admin = store.users[_user(store, "S00003").user_uuid]
    by_admin.status = "DISABLED"
    before = {user.login_user_id for user in store.list_users()}

    service.delete_expired_import_users()

    assert before - {user.login_user_id for user in store.list_users()} == {"S00000"}
    audit = service.audit_log.store
    assert isinstance(audit, InMemoryAuditLogStore)
    assert [entry.target_name for entry in audit.entries if "自動削除" in entry.operation] == [
        "利用者 0（S00000）"
    ]


# ---- API ----


class _CurrentUser(DisplayTimezoneData):
    login_user_id: str


def _client(service: _ProductService, actor: Principal) -> TestClient:
    app = FastAPI()

    def current(request: Request) -> Principal:
        request.state.principal = actor
        return actor

    def role_data(role: RoleRecord) -> BaseModel:
        return RoleData(
            role_id=role.role_id,
            role_code=role.role_code,
            display_name=role.display_name,
            description="",
            is_built_in=False,
            archived=False,
            version=1,
        )

    settings: Any = service.settings
    app.include_router(
        build_auth_router(
            get_service=lambda: service,
            get_settings=lambda: settings,
            current_principal=current,
            request_context=lambda _request: ("", ""),
            local_debug_principal=lambda: actor,
            current_user_model=_CurrentUser,
            current_user_data=lambda principal, _debug: _CurrentUser(
                login_user_id=principal.login_user_id
            ),
            role_model=RoleData,
            role_data=role_data,
        ),
        prefix="/api",
    )
    app.add_middleware(
        AuditLogMiddleware,
        product="rag",
        events=COMMON_AUDIT_EVENTS,
        audit_log=lambda: service.audit_log,
    )

    @app.exception_handler(SecurityApiError)
    async def handler(_request: Request, exc: SecurityApiError) -> JSONResponse:
        return JSONResponse({"code": exc.code, "detail": exc.public_message}, exc.status_code)

    return TestClient(app)


def test_api_previews_imports_and_issues_passwords_once(caplog: pytest.LogCaptureFixture) -> None:
    service, store, admin = _setup()
    client = _client(service, admin)
    audit = service.audit_log.store
    assert isinstance(audit, InMemoryAuditLogStore)
    settings = client.get("/api/security/users/import").json()["data"]
    assert settings["columns"] == list(COLUMNS)
    files = {"file": ("staff.csv", _csv(*_people(range(3))), "text/csv")}

    preview = client.post(
        "/api/security/users/import/preview", files=files, data={"role_id": ROLE_ID}
    ).json()["data"]
    assert (len(preview["changes"]), preview["problems"]) == (3, [])
    assert not audit.entries  # 確認だけでは何も変えず、記録もしない
    result = client.post(
        "/api/security/users/import",
        files=files,
        data={"role_id": ROLE_ID, "digest": preview["digest"]},
    )
    assert result.json()["data"] == {"added": 3, "updated": 0, "disabled": 0, "enabled": 0}
    assert {entry.operation: entry.target_name for entry in audit.entries}[
        "CSV からユーザーを取り込み"
    ] == "追加 3・更新 0・無効化 0・再有効化 0"
    assert sum(entry.operation == "CSV の取り込みで登録" for entry in audit.entries) == 3

    listed = client.get("/api/security/users").json()["data"]
    imported = [user for user in listed if user["registration_source"] == "CSV"]
    assert {(user["department"], user["password_issued"]) for user in imported} == {
        ("部門 A", False)
    }

    with caplog.at_level(logging.DEBUG):
        response = client.post(
            "/api/security/users/issue-passwords",
            json={"user_uuids": [user["user_uuid"] for user in imported]},
        )
    assert response.headers["cache-control"] == "no-store"
    passwords = [item["temporary_password"] for item in response.json()["data"]["issued"]]
    assert len(set(passwords)) == 3
    # 一時パスワードは、この応答のほかのどこにも残らない。
    recorded = caplog.text + repr(audit.entries) + repr(client.get("/api/security/users").json())
    assert not [password for password in passwords if password in recorded]
    assert ADMIN_PASSWORD not in recorded


def test_api_returns_every_problem_and_refuses_to_apply() -> None:
    service, store, admin = _setup()
    client = _client(service, admin)
    before = store.list_users()
    files = {"file": ("staff.csv", _csv("S1,,B,C", "S2,A"), "text/csv")}

    preview = client.post(
        "/api/security/users/import/preview", files=files, data={"role_id": ROLE_ID}
    ).json()["data"]
    applied = client.post(
        "/api/security/users/import", files=files, data={"role_id": ROLE_ID, "digest": "x"}
    )

    assert [problem["line"] for problem in preview["problems"]] == [2, 3]
    assert (applied.status_code, applied.json()["code"]) == (422, "SECURITY_USER_IMPORT_REJECTED")
    assert store.list_users() == before
