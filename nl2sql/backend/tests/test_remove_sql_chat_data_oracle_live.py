"""migration 033 の文を、一意な名前の一時の表を使って実 Oracle で流す（D-7348・#7354）。

条件の細かい確認は `test_remove_sql_chat_data_migration.py`（SQLite）。ここでは `JSON_VALUE`・
`JSON_TRANSFORM`・相関副問い合わせが実 Oracle でも同じ行を選ぶことだけを確かめる。
"""

from __future__ import annotations

import json
import os
import re
import uuid
from contextlib import suppress
from typing import Any

import pytest
import test_nl2sql_db_admin_chat_history_oracle_live as db_admin_live

from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.settings.system_schema import MIGRATIONS, split_migration_sql

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)

live_settings = db_admin_live.live_settings

_JSON = "PAYLOAD_JSON CLOB CHECK (PAYLOAD_JSON IS JSON) NOT NULL"
_TABLES = {
    "NL2SQL_STATE_DOCUMENTS": f"COLLECTION VARCHAR2(64), ENTITY_ID VARCHAR2(256), {_JSON}",
    "NL2SQL_ONTOLOGY_QUERY_SESSIONS": f"SESSION_ID VARCHAR2(64), {_JSON}",
    "NL2SQL_ONTOLOGY_IDEMPOTENCY": "RESOURCE_ID VARCHAR2(64)",
    "PLATFORM_TRACE_BODIES": "BODY_ID VARCHAR2(32) PRIMARY KEY",
    "PLATFORM_TRACE_BODY_OWNERS": (
        "PRODUCT VARCHAR2(16), OWNER_KIND VARCHAR2(64), OWNER_ID VARCHAR2(256), "
        "BODY_ID VARCHAR2(32) REFERENCES PLATFORM_TRACE_BODIES (BODY_ID) ON DELETE CASCADE"
    ),
    "PLATFORM_CHAT_SHARES": "PRODUCT VARCHAR2(16)",
    "PLATFORM_CHAT_ATTACHMENTS": "PRODUCT VARCHAR2(16)",
    "PLATFORM_CHAT_ATTACHMENT_SETTINGS": "SETTING_KEY VARCHAR2(64)",
    "NL2SQL_APP_ROLE_PERMISSIONS": "PERMISSION_CODE VARCHAR2(128)",
}
_DOCUMENTS: list[tuple[str, str, dict[str, Any]]] = [
    ("jobs", "chat", {"conversation_id": "chat", "origin_run_source": ""}),
    ("jobs", "mcp", {"conversation_id": "", "origin_run_source": "mcp"}),
    ("jobs", "query", {"conversation_id": ""}),
    ("job_cancel_requests", "chat", {}),
    ("job_cancel_requests", "mcp", {}),
    ("chat_results", "chat", {}),
    ("history", "chat", {"session_id": "chat", "feedback_rating": None}),
    ("history", "mcp", {"session_id": "", "run_source": "mcp"}),
    ("history", "query", {"session_id": ""}),
    ("history", "ontology", {"session_id": "query_session_1"}),
    (
        "history",
        "rated",
        {"session_id": "chat", "chat_job_id": "chat", "feedback_rating": "bad", "id": "rated"},
    ),
]
_OWNERS = [
    ("nl2sql", "jobs", "chat", "chat-only"),
    ("nl2sql", "jobs", "chat", "shared"),
    ("nl2sql", "history", "rated", "shared"),
    ("nl2sql", "jobs", "mcp", "mcp"),
    ("nl2sql", "db_admin_turn", "turn", "admin"),
    ("rag", "jobs", "other", "rag"),
]


def test_migration_removes_only_the_former_chat_on_oracle(live_settings: Any) -> None:
    prefix = f"T{uuid.uuid4().hex[:10].upper()}"
    names = {table: f"{prefix}_{index}" for index, table in enumerate(_TABLES)}
    pattern = re.compile(rf"\b({'|'.join(names)})\b")

    def remap(sql: str) -> str:
        return pattern.sub(lambda match: names[match[0]], sql)

    [migration] = [item for item in MIGRATIONS if item.version == 33]
    adapter = OracleNl2SqlAdapter(settings=live_settings)
    with adapter.connection() as connection, connection.cursor() as cursor:

        def rows(sql: str) -> set[Any]:
            cursor.execute(remap(sql))
            return {row[0] if len(row) == 1 else tuple(row) for row in cursor.fetchall()}

        # 一時の表の列が、本物の表に無い名前になっていないこと。
        for table, columns in _TABLES.items():
            cursor.execute(
                "SELECT COLUMN_NAME FROM USER_TAB_COLUMNS WHERE TABLE_NAME = :1", [table]
            )
            real = {row[0] for row in cursor.fetchall()}
            assert set(re.findall(r"(\w+) (?:VARCHAR2|CLOB)", columns)) <= real, table

        try:
            for table, columns in _TABLES.items():
                cursor.execute(remap(f"CREATE TABLE {table} ({columns})"))
            cursor.executemany(
                remap("INSERT INTO NL2SQL_STATE_DOCUMENTS VALUES (:1, :2, :3)"),
                [(kind, entity, json.dumps(payload)) for kind, entity, payload in _DOCUMENTS],
            )
            for session, chat in (("chat", True), ("query", False)):
                cursor.execute(
                    remap("INSERT INTO NL2SQL_ONTOLOGY_QUERY_SESSIONS VALUES (:1, :2)"),
                    [session, json.dumps({"payload": {"chat": chat}})],
                )
                cursor.execute(
                    remap("INSERT INTO NL2SQL_ONTOLOGY_IDEMPOTENCY VALUES (:1)"), [session]
                )
            cursor.executemany(
                remap("INSERT INTO PLATFORM_TRACE_BODIES VALUES (:1)"),
                [(body,) for body in sorted({owner[3] for owner in _OWNERS} | {"writing"})],
            )
            cursor.executemany(
                remap("INSERT INTO PLATFORM_TRACE_BODY_OWNERS VALUES (:1, :2, :3, :4)"), _OWNERS
            )
            for table in ("PLATFORM_CHAT_SHARES", "PLATFORM_CHAT_ATTACHMENTS"):
                cursor.executemany(
                    remap(f"INSERT INTO {table} VALUES (:1)"), [("nl2sql",), ("agent",)]
                )
            cursor.executemany(
                remap("INSERT INTO PLATFORM_CHAT_ATTACHMENT_SETTINGS VALUES (:1)"),
                [("chat_attachments:nl2sql",), ("chat_attachments:agent",)],
            )
            cursor.executemany(
                remap("INSERT INTO NL2SQL_APP_ROLE_PERMISSIONS VALUES (:1)"),
                [("menu.settings_chat_attachments",), ("menu.settings_answer_notice",)],
            )

            for _ in range(2):  # 2 回当ててもよい。
                for statement in split_migration_sql(migration.path.read_text(encoding="utf-8")):
                    cursor.execute(remap(statement))
                assert rows("SELECT COLLECTION, ENTITY_ID FROM NL2SQL_STATE_DOCUMENTS") == {
                    ("jobs", "mcp"),
                    ("jobs", "query"),
                    ("job_cancel_requests", "mcp"),
                    ("history", "mcp"),
                    ("history", "query"),
                    ("history", "ontology"),
                    ("history", "rated"),
                }
                assert rows(
                    "SELECT JSON_VALUE(PAYLOAD_JSON, '$.feedback_rating'), "
                    "JSON_VALUE(PAYLOAD_JSON, '$.id'), JSON_VALUE(PAYLOAD_JSON, '$.session_id'), "
                    "JSON_VALUE(PAYLOAD_JSON, '$.chat_job_id') FROM NL2SQL_STATE_DOCUMENTS "
                    "WHERE ENTITY_ID = 'rated'"
                ) == {("bad", "rated", None, None)}
                assert rows("SELECT SESSION_ID FROM NL2SQL_ONTOLOGY_QUERY_SESSIONS") == {"query"}
                assert rows("SELECT RESOURCE_ID FROM NL2SQL_ONTOLOGY_IDEMPOTENCY") == {"query"}
                assert rows("SELECT BODY_ID FROM PLATFORM_TRACE_BODIES") == {
                    "shared",
                    "mcp",
                    "admin",
                    "rag",
                    "writing",
                }
                assert rows("SELECT OWNER_ID FROM PLATFORM_TRACE_BODY_OWNERS") == {
                    "rated",
                    "mcp",
                    "turn",
                    "other",
                }
                for table in ("PLATFORM_CHAT_SHARES", "PLATFORM_CHAT_ATTACHMENTS"):
                    assert rows(f"SELECT PRODUCT FROM {table}") == {"agent"}
                assert rows("SELECT SETTING_KEY FROM PLATFORM_CHAT_ATTACHMENT_SETTINGS") == {
                    "chat_attachments:agent"
                }
                assert rows("SELECT PERMISSION_CODE FROM NL2SQL_APP_ROLE_PERMISSIONS") == {
                    "menu.settings_answer_notice"
                }
        finally:
            for table in reversed(names.values()):
                with suppress(Exception):
                    cursor.execute(f"DROP TABLE {table} PURGE")
