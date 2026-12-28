"""「AI 活用」の共通の権限の表と SQL を、一時の表を使って実 Oracle で確かめる（#7350）。"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any
from uuid import uuid4

import pytest
from pr_system_settings.auth.errors import SecurityMigrationRequired
from pr_system_settings.auth.migrations import PLATFORM_AUTH_DDL
from pr_system_settings.auth.store import (
    PRODUCT_ROLE_PERMISSION_TABLES,
    OracleAuthStore,
)

from app.security.domain import RoleRecord
from app.security.store import OracleSecurityStore
from tests import _oracle_test_db

pytestmark = pytest.mark.usefixtures("oracle_db")

# ロールの表だけを一時の名前に替える（制約の名前の中も替わる。利用者の表は読むだけ）。
_ROLE_TABLES = re.compile(r"(PLATFORM|RAG|NL2SQL_APP|AGENT)_ROLE")
_SHARED = "PLATFORM_ROLE_AI_USE_PERMISSIONS"


class _TemporaryNames:
    def __init__(self, target: Any, prefix: str) -> None:
        self._target, self._prefix = target, prefix

    def __getattr__(self, name: str) -> Any:
        return getattr(self._target, name)

    @contextmanager
    def cursor(self) -> Iterator[_TemporaryNames]:
        with self._target.cursor() as cursor:
            yield _TemporaryNames(cursor, self._prefix)

    def execute(self, sql: str, binds: dict[str, Any] | None = None) -> None:
        self._target.execute(_ROLE_TABLES.sub(rf"{self._prefix}_\1_ROLE", sql), binds or {})


@pytest.fixture
def connect() -> Iterator[Callable[[], Any]]:
    """製品ごとの表だけを一時の名前で作る（共通の表は、テストが後から作る）。"""
    prefix = f"TMP_{uuid4().hex[:8].upper()}"

    @contextmanager
    def _connect() -> Iterator[_TemporaryNames]:
        connection = _oracle_test_db._connect()
        try:
            yield _TemporaryNames(connection, prefix)
        finally:
            connection.close()

    targets = {
        "RAG_ROLE_SEARCH_ANSWER_PROFILES": "SEARCH_ANSWER_PROFILE_ID",
        "RAG_ROLE_KNOWLEDGE_BASES": "KNOWLEDGE_BASE_ID",
        **dict.fromkeys(PRODUCT_ROLE_PERMISSION_TABLES.values(), "PERMISSION_CODE"),
    }
    try:
        with _connect() as connection, connection.cursor() as cursor:
            cursor.execute(_ddl("PLATFORM_ROLES"))
            for table, column in targets.items():
                cursor.execute(
                    f"CREATE TABLE {table} (ROLE_ID VARCHAR2(36), {column} VARCHAR2(128))"
                )
        yield _connect
    finally:
        with _connect() as connection, connection.cursor() as cursor:
            for table in (_SHARED, *targets, "PLATFORM_ROLES"):
                cursor.execute(f"DROP TABLE IF EXISTS {table} PURGE")


def _ddl(table: str) -> str:
    return next(sql for sql in PLATFORM_AUTH_DDL if f"CREATE TABLE {table} (" in sql)


def _rows(connect: Callable[[], Any], table: str, role_id: str) -> set[str]:
    with connect() as connection, connection.cursor() as cursor:
        cursor.execute(f"SELECT PERMISSION_CODE FROM {table} WHERE ROLE_ID = :r", {"r": role_id})
        return {row[0] for row in cursor.fetchall()}


def test_shared_permissions_are_created_saved_read_by_products_and_deleted(
    connect: Callable[[], Any],
) -> None:
    store = OracleSecurityStore()
    store._connection_factory = connect
    role = RoleRecord(
        role_id=str(uuid4()),
        role_code="TMP_7350",
        display_name="合成のロール",
        description="",
        is_built_in=False,
        archived=False,
        version=1,
        permissions={"menu.chat", "menu.query", "menu.upload"},
    )

    # 共通の表が未作成なら、初期化の案内（409）になる例外で止め、途中まで書いたロールも残さない。
    with pytest.raises(SecurityMigrationRequired):
        store.create_role(role)
    with connect() as connection, connection.cursor() as cursor:
        cursor.execute(_ddl(_SHARED))
    assert store.get_role(role.role_id) is None

    created = store.create_role(role)
    assert created.permissions == role.permissions
    assert _rows(connect, _SHARED, role.role_id) == {"menu.chat", "menu.query"}
    assert _rows(connect, "RAG_ROLE_PERMISSIONS", role.role_id) == {"menu.upload"}

    # 製品の表に残る前の付与は読まず、共通の付与はどの製品の SQL でも読める。
    with connect() as connection, connection.cursor() as cursor:
        for product, table in PRODUCT_ROLE_PERMISSION_TABLES.items():
            for code in ("menu.search", "menu.runs", f"{product}.chat.share", f"{product}.own"):
                cursor.execute(
                    f"INSERT INTO {table} VALUES (:r, :c)", {"r": role.role_id, "c": code}
                )
        connection.commit()
        for product, table in PRODUCT_ROLE_PERMISSION_TABLES.items():
            sets = OracleAuthStore._role_permission_sets(
                cursor, f"SELECT ROLE_ID, PERMISSION_CODE FROM {table}", [role.role_id]
            )
            own = {f"{product}.own"} | ({"menu.upload"} if product == "rag" else set())
            assert sets[role.role_id] == {"menu.chat", "menu.query"} | own

    # 保存は共通の表と今の製品の表だけを置き換え、ほかの製品の表は変えない。
    created.permissions = {"menu.history", "menu.upload"}
    updated = store.update_role(created, expected_version=created.version)
    assert updated.permissions == {"menu.history", "menu.upload"}
    assert _rows(connect, _SHARED, role.role_id) == {"menu.history"}
    assert _rows(connect, "RAG_ROLE_PERMISSIONS", role.role_id) == {"menu.upload"}
    assert "agent.own" in _rows(connect, "AGENT_ROLE_PERMISSIONS", role.role_id)

    # ロールを消すと、共通の付与も消える（ON DELETE CASCADE）。
    archived = store.archive_role(role.role_id, expected_version=updated.version)
    store.delete_role(role.role_id, expected_version=archived.version)
    assert _rows(connect, _SHARED, role.role_id) == set()
