"""削除した利用者の名前を残す（#7684。D-7684）。"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest

from pr_system_settings.audit_log.records import AUDIT_LOG_DDL
from pr_system_settings.auth.deleted_users import (
    DELETED_USERS_DDL,
    RESTORE_DELETED_USERS_SQL,
    DeletedUser,
    LoginOwner,
    name_at,
)
from pr_system_settings.auth.domain import UserIdentity, UserRecord
from pr_system_settings.auth.errors import SecurityMigrationRequired
from pr_system_settings.auth.migrations import PLATFORM_AUTH_DDL, PLATFORM_AUTH_DDL_IGNORED_ERRORS
from pr_system_settings.auth.service import AuthService
from pr_system_settings.auth.store import InMemoryAuthStore, OracleAuthStore

NOW = datetime(2027, 1, 2, tzinfo=UTC)


def _user(user_uuid: str, login: str, name: str) -> UserRecord:
    return UserRecord(
        user_uuid=user_uuid,
        login_user_id=login,
        display_name=name,
        password_hash="x",
        status="DISABLED",
        force_password_change=False,
        failed_login_count=0,
        locked_until=None,
        version=1,
    )


def _service(retention_days: int = 400) -> tuple[AuthService, InMemoryAuthStore]:
    store = InMemoryAuthStore()
    settings = SimpleNamespace(audit_log_retention_days=retention_days)
    return AuthService(store, settings), store


def test_deleted_users_keep_their_name_and_are_not_mixed_with_the_next_owner_of_the_login() -> None:
    service, store = _service()
    store.create_user(_user("old", "Shared.Login", "前の利用者"))
    decided_by_old = datetime.now(UTC)
    service._delete_stored_user("old", 1)
    store.create_user(_user("new", "shared.login", "次の利用者"))
    decided_by_new = datetime.now(UTC)

    # UUID で引く項目。名前の無い人は省く。
    assert service.display_names(["old", "new", "unknown", ""]) == {
        "new": "次の利用者",
        "old": "前の利用者（削除済み）",
    }
    # 今いる利用者だけを引く所（共有の相手・削除済みの判定）には出さない。
    assert set(service.display_identities(["old", "new"])) == {"new"}
    # ログイン ID だけを記録した項目は、記録した日時に使っていた人。
    assert service.display_names_by_login(
        [("shared.login", decided_by_old), ("shared.login", decided_by_new)]
    ) == {
        ("shared.login", decided_by_old): "前の利用者（削除済み）",
        ("shared.login", decided_by_new): "次の利用者",
    }


@pytest.mark.parametrize(("retention_days", "kept"), [(400, False), (402, True), (0, True)])
def test_names_are_removed_with_the_audit_log_retention(retention_days: int, kept: bool) -> None:
    service, store = _service(retention_days)
    for user_uuid, days in (("expired", 401), ("recent", 399)):
        deleted_at = datetime.now(UTC) - timedelta(days=days)
        store.deleted_users[user_uuid] = DeletedUser(user_uuid, user_uuid, "利用者", deleted_at)

    service.audit_log._run_daily()

    assert set(service.display_names(["expired", "recent"])) == (
        {"expired", "recent"} if kept else {"recent"}
    )


def test_name_at_picks_the_person_who_used_the_login_then() -> None:
    first = DeletedUser("1", "login", "一人目", NOW)
    second = DeletedUser("2", "login", "", NOW + timedelta(days=10))
    current = LoginOwner(UserIdentity("3", "login", "三人目"), NOW + timedelta(days=20))
    deleted = [second, first]

    def at(days: int) -> str:
        return name_at(NOW + timedelta(days=days), current, deleted)

    assert [at(-1), at(0), at(5), at(25)] == [
        "一人目（削除済み）",
        "一人目（削除済み）",
        "login（削除済み）",
        "三人目",
    ]
    # 監査ログから戻した人の日時は最後の記録なので、次の人の登録より前なら最後に使った人にする。
    assert at(15) == "login（削除済み）"
    assert name_at(None, current, deleted) == "三人目"
    # 前の人の名前が残っていなければ、後から登録した人の名前にしない。
    assert name_at(NOW, current, []) == ""


class _Cursor:
    rowcount = 1

    def __init__(self, error: str = "", on: str = "") -> None:
        self.error, self.on = error, on
        self.calls: list[str] = []

    def __enter__(self) -> _Cursor:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def execute(self, sql: str, _binds: Any = None) -> None:
        self.calls.append(" ".join(sql.split()))
        if self.error and self.on in self.calls[-1]:
            raise RuntimeError(self.error)

    def fetchone(self) -> Any:
        return ("DISABLED", 1) if "FOR UPDATE" in self.calls[-1] else None

    def fetchall(self) -> list[Any]:
        return []


def _oracle(cursor: _Cursor) -> tuple[OracleAuthStore, list[int]]:
    committed: list[int] = []

    @contextmanager
    def connect() -> Iterator[Any]:
        yield SimpleNamespace(
            cursor=lambda: cursor, commit=lambda: committed.append(len(cursor.calls))
        )

    return OracleAuthStore(connect), committed


def test_the_name_is_kept_in_the_same_transaction_as_the_deletion() -> None:
    cursor = _Cursor()
    store, committed = _oracle(cursor)
    store.delete_user("a", expected_version=1)
    assert cursor.calls[-2].startswith("INSERT INTO PLATFORM_DELETED_USERS")
    assert cursor.calls[-1].startswith("DELETE FROM PLATFORM_USERS")
    assert committed == [len(cursor.calls)]


@pytest.mark.parametrize(
    ("error", "expected"),
    [("ORA-00942: table or view does not exist", SecurityMigrationRequired), ("ORA-1", Exception)],
)
def test_the_user_is_not_deleted_when_the_name_cannot_be_kept(
    error: str, expected: type[Exception]
) -> None:
    cursor = _Cursor(error, "INSERT INTO PLATFORM_DELETED_USERS")
    store, committed = _oracle(cursor)
    with pytest.raises(expected):
        store.delete_user("a", expected_version=1)
    assert committed == []
    assert not any(sql.startswith("DELETE FROM PLATFORM_USERS") for sql in cursor.calls)


def test_reading_tells_a_missing_table_from_a_failure() -> None:
    """更新の前（表が無い）は名前なし、読み取りの失敗は例外（削除済みと見せない）。"""
    store, _ = _oracle(_Cursor("ORA-00942: table or view does not exist", "DELETED_USERS"))
    assert store.get_deleted_users(["a"]) == {}
    assert store.login_owners(["a"]) == ({}, [])
    store, _ = _oracle(_Cursor("ORA-03113: end-of-file", "DELETED_USERS"))
    with pytest.raises(RuntimeError, match="ORA-03113"):
        store.get_deleted_users(["a"])


def test_the_migration_restores_names_after_creating_the_tables_it_reads() -> None:
    statements = list(PLATFORM_AUTH_DDL)
    restore = statements.index(RESTORE_DELETED_USERS_SQL)
    assert restore > max(statements.index(sql) for sql in (*AUDIT_LOG_DDL, *DELETED_USERS_DDL[:-1]))
    # 3 製品の migration が同時に流れて、先に入れられた行で止まらない。
    assert "ORA-00001" in PLATFORM_AUTH_DDL_IGNORED_ERRORS
