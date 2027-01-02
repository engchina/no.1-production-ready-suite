"""削除した利用者の名前の表と SQL を、実 Oracle で確かめる（#7684。D-7684）。"""

from __future__ import annotations

import os
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from pr_system_settings.audit_log.records import AuditLogEntry, OracleAuditLogStore
from pr_system_settings.auth import migrations
from pr_system_settings.auth.deleted_users import DELETED_USERS_DDL
from pr_system_settings.auth.domain import (
    CONFIGURED_SYSTEM_ADMIN_USER_UUID,
    LOCAL_DEBUG_USER_UUID,
    UserRecord,
)

from app.oracle_connection import connect_platform_oracle
from app.security.service import SecurityService
from app.security.store import OracleSecurityStore
from app.settings import Settings
from app.system_schema import DEFAULT_DDL_LOCK_TIMEOUT_SECONDS

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)


class People:
    """合成の利用者と監査ログ。作った行だけを後で消す。"""

    def __init__(self) -> None:
        self.store = OracleSecurityStore()
        self.service = SecurityService(self.store, Settings(_env_file=None))
        self.token = uuid4().hex[:8]
        self.created: list[str] = []
        self.logs: list[str] = []

    def uuid(self) -> str:
        self.created.append(str(uuid4()))
        return self.created[-1]

    def add(self, name: str, login: str = "person") -> UserRecord:
        return self.store.create_user(
            UserRecord(
                user_uuid=self.uuid(),
                login_user_id=f"{login}-{self.token}",
                display_name=name,
                password_hash="x",
                status="DISABLED",
                force_password_change=False,
                failed_login_count=0,
                locked_until=None,
                version=1,
                role_ids=[],
            )
        )

    def log(self, **values: Any) -> None:
        entry = AuditLogEntry(
            **{
                "category": "operation",
                "action": "operation",
                "product": "agent",
                "operation": "合成の操作",
                "result": "success",
                "http_method": "-",
                "route": "-",
                **values,
            }
        )
        self.logs.append(entry.log_id)
        OracleAuditLogStore(connect_platform_oracle).append([entry])

    def kept(self) -> dict[str, tuple[str, str, datetime]]:
        return {
            uuid: (user.login_user_id, user.display_name, user.deleted_at)
            for uuid, user in self.store.get_deleted_users(self.created).items()
        }


@pytest.fixture
def people() -> Iterator[People]:
    people = People()
    yield people
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        created = [(uuid,) for uuid in people.created]
        cursor.executemany("DELETE FROM PLATFORM_USERS WHERE USER_UUID = :1", created)
        cursor.executemany("DELETE FROM PLATFORM_DELETED_USERS WHERE USER_UUID = :1", created)
        if people.logs:
            cursor.executemany(
                "DELETE FROM PLATFORM_AUDIT_LOGS WHERE LOG_ID = :1",
                [(log_id,) for log_id in people.logs],
            )
        connection.commit()


def test_deleting_keeps_the_name_and_separates_the_next_owner_of_the_login(people: People) -> None:
    old = people.add("前の利用者")
    used_by_old = datetime.now(UTC)
    people.store.delete_user(old.user_uuid, expected_version=1)
    assert people.store.get_user(old.user_uuid) is None
    login, name, deleted_at = people.kept()[old.user_uuid]
    assert (login, name) == (old.login_user_id, "前の利用者")
    assert abs(deleted_at - datetime.now(UTC)) < timedelta(minutes=5)

    new = people.add("次の利用者")
    used_by_new = datetime.now(UTC) + timedelta(seconds=5)
    assert people.service.display_names([old.user_uuid, new.user_uuid]) == {
        old.user_uuid: "前の利用者（削除済み）",
        new.user_uuid: "次の利用者",
    }
    upper = old.login_user_id.upper()
    assert people.service.display_names_by_login([(upper, used_by_old), (upper, used_by_new)]) == {
        (upper, used_by_old): "前の利用者（削除済み）",
        (upper, used_by_new): "次の利用者",
    }


def test_purge_removes_only_names_older_than_the_cutoff(people: People) -> None:
    old, recent = people.add("古い利用者", "old"), people.add("新しい利用者", "recent")
    for user in (old, recent):
        people.store.delete_user(user.user_uuid, expected_version=1)
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        cursor.execute(
            "UPDATE PLATFORM_DELETED_USERS SET DELETED_AT = TIMESTAMP '2000-01-01 00:00:00' "
            "WHERE USER_UUID = :id",
            id=old.user_uuid,
        )
        connection.commit()
    assert people.store.purge_deleted_users(datetime(2000, 1, 2, tzinfo=UTC)) == 1
    assert set(people.kept()) == {recent.user_uuid}


def test_migration_restores_names_from_the_audit_log(
    people: People, monkeypatch: pytest.MonkeyPatch
) -> None:
    """監査ログに名前がある削除済みの人だけを戻す。何度・同時に流しても同じ結果になる。"""
    day = datetime(2026, 12, 1, tzinfo=UTC)
    by_screen, by_schedule, seen_only, failed, unnamed = (people.uuid() for _ in range(5))
    alive = people.add("今いる利用者", "alive")
    login = f"gone-{people.token}"
    deletion = {"operation": "ユーザーを削除"}
    # 削除の前の記録は古い名前なので、削除の記録の名前を使う。名前の中の括弧も保つ。
    people.log(
        user_uuid=by_screen, login_user_id=login, user_name="旧名", occurred_at=day - timedelta(1)
    )
    people.log(
        **deletion, target_id=by_screen, target_name=f"合成（営業）（{login}）", occurred_at=day
    )
    people.log(
        operation="無効化から 30 日後の自動削除",
        target_id=by_schedule,
        target_name=f"自動 削除（auto.{people.token}）",
        occurred_at=day,
    )
    for days, name in ((3, "最後の名前"), (5, "前の名前")):
        people.log(
            user_uuid=seen_only,
            login_user_id=f"seen-{people.token}",
            user_name=name,
            occurred_at=day - timedelta(days),
        )
    # 戻さない: 失敗した削除・名前の形でない対象・今いる人・認証の表に無い固定の利用者。
    people.log(**deletion, target_id=failed, target_name=f"失敗（{login}）", result="failure")
    people.log(**deletion, target_id=unnamed, target_name="")
    people.log(user_uuid=alive.user_uuid, login_user_id=alive.login_user_id, user_name="今の名前")
    for fixed in (CONFIGURED_SYSTEM_ADMIN_USER_UUID, LOCAL_DEBUG_USER_UUID):
        people.log(user_uuid=fixed, login_user_id="fixed", user_name="固定の利用者")

    monkeypatch.setattr(migrations, "PLATFORM_AUTH_DDL", DELETED_USERS_DDL)

    def migrate(_index: int) -> None:
        with connect_platform_oracle() as connection:
            # 製品と同じだけ、ほかの接続の移行が終わるのを待つ（既定の 0 秒では ORA-00054。#7771）。
            with connection.cursor() as cursor:
                cursor.execute(
                    f"ALTER SESSION SET DDL_LOCK_TIMEOUT = {DEFAULT_DDL_LOCK_TIMEOUT_SECONDS}"
                )
            migrations.apply_platform_auth_schema(connection)

    with ThreadPoolExecutor(3) as pool:
        list(pool.map(migrate, range(3)))
    expected = {
        by_screen: (login, "合成（営業）", day),
        by_schedule: (f"auto.{people.token}", "自動 削除", day),
        seen_only: (f"seen-{people.token}", "最後の名前", day - timedelta(3)),
    }
    assert people.kept() == expected
    migrate(0)
    assert people.kept() == expected
    assert not people.store.get_deleted_users(
        [CONFIGURED_SYSTEM_ADMIN_USER_UUID, LOCAL_DEBUG_USER_UUID]
    )
