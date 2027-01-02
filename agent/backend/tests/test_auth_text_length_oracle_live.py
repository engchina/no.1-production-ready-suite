"""ユーザーとロールの名前・説明・所属を、日本語でも上限の字数まで保存できる（実 Oracle。#7795）。"""

from __future__ import annotations

import os
from uuid import uuid4

import pytest
from pr_system_settings.auth.domain import UserRecord
from pr_system_settings.auth.migrations import apply_platform_auth_schema
from pr_system_settings.auth.user_import import (
    UserImportPlan,
    parse_user_csv,
    plan_user_import,
)

from app.oracle_connection import connect_platform_oracle
from app.security.store import OracleSecurityStore

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)

_COLUMNS = {
    ("PLATFORM_USERS", "DISPLAY_NAME"): 256,
    ("PLATFORM_USERS", "DEPARTMENT"): 512,
    ("PLATFORM_USERS", "GROUP_NAME"): 512,
    ("PLATFORM_ROLES", "DISPLAY_NAME"): 256,
    ("PLATFORM_ROLES", "DESCRIPTION"): 1000,
}


def test_japanese_text_is_saved_up_to_the_limit_after_widening_old_columns() -> None:
    store = OracleSecurityStore()
    token = uuid4().hex[:8]
    role_id, user_uuid = str(uuid4()), str(uuid4())
    logins = (f"len-{token}", f"csv-{token}")
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        # #7795 より前の形（長さがバイト数）に戻してから、既存の DB と同じように当てる。
        for (table, column), length in _COLUMNS.items():
            cursor.execute(f"ALTER TABLE {table} MODIFY ({column} VARCHAR2({length} BYTE))")
        try:
            cursor.execute(
                "INSERT INTO PLATFORM_ROLES (ROLE_ID, ROLE_CODE, DISPLAY_NAME, DESCRIPTION) "
                "VALUES (:1, :2, '前からのロール', '前からの説明')",
                [role_id, f"LEN_{token.upper()}"],
            )
            connection.commit()
        finally:
            for _ in range(2):  # 2 回目は何も変えない（冪等）。
                apply_platform_auth_schema(connection)
        cursor.execute(
            "SELECT TABLE_NAME, COLUMN_NAME, CHAR_LENGTH, CHAR_USED, NULLABLE "
            "FROM USER_TAB_COLUMNS WHERE TABLE_NAME IN ('PLATFORM_USERS', 'PLATFORM_ROLES')"
        )
        columns = {(row[0], row[1]): row[2:] for row in cursor.fetchall()}
        assert {key: columns[key][:2] for key in _COLUMNS} == {
            key: (length, "C") for key, length in _COLUMNS.items()
        }
        assert columns["PLATFORM_ROLES", "DESCRIPTION"][2] == "N"

    def decide(users: list[UserRecord]) -> UserImportPlan:
        # 共有の DB にいるほかの CSV のユーザーは、無効にしない。
        rows = parse_user_csv(
            f"番号,名前,部,組\n{logins[1]},{'氏' * 256},{'部' * 512},{'組' * 512}\n".encode(),
            ("番号", "名前", "部", "組"),
        )
        return plan_user_import(
            rows,
            [user for user in users if user.login_user_id in logins],
            login_column="番号",
            actor_uuid="",
            can_manage=lambda _user: True,
        )

    try:
        role = store.get_role(role_id)
        assert role is not None
        assert (role.display_name, role.description) == ("前からのロール", "前からの説明")
        role.display_name, role.description = "役" * 256, "説" * 1000
        store.update_role(role, expected_version=role.version)
        store.create_user(
            UserRecord(
                user_uuid=user_uuid,
                login_user_id=logins[0],
                display_name="名" * 256,
                password_hash="x",
                status="DISABLED",
                force_password_change=False,
                failed_login_count=0,
                locked_until=None,
                version=1,
                role_ids=[role_id],
            )
        )
        store.apply_user_import(decide, role_id=role_id)

        saved = store.get_role(role_id)
        assert saved is not None
        assert (saved.display_name, saved.description) == ("役" * 256, "説" * 1000)
        users = {user.login_user_id: user for user in store.list_users()}
        assert users[logins[0]].display_name == "名" * 256
        imported = users[logins[1]]
        assert (imported.display_name, imported.department, imported.group_name) == (
            "氏" * 256,
            "部" * 512,
            "組" * 512,
        )
    finally:
        with connect_platform_oracle() as connection, connection.cursor() as cursor:
            cursor.execute("DELETE FROM PLATFORM_USER_ROLES WHERE ROLE_ID = :1", [role_id])
            cursor.execute(
                "DELETE FROM PLATFORM_USERS WHERE LOGIN_USER_ID IN (:1, :2)", list(logins)
            )
            cursor.execute("DELETE FROM PLATFORM_ROLES WHERE ROLE_ID = :1", [role_id])
            connection.commit()
