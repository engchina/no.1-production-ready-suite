"""前のチャットを消す migration を、一意な名前の一時の表を使って実 Oracle で流す（#7354）。

消す行の条件の細かい確認は `test_chat_retirement.py`（SQLite）。ここでは PL/SQL のブロックが
2 回とも通り、同じ行・制約・索引・表が残ることを確かめる。
"""

import re
from contextlib import closing, suppress
from typing import Any
from uuid import uuid4

import pytest

from app.clients.chat_retired_schema import (
    RETIRED_CHAT_INDEXES,
    release_retired_chat_trace_bodies,
    retire_chat_sql,
)
from tests import _oracle_test_db
from tests.test_chat_retirement import _KEPT, _ROWS, _TABLES

_BODIES = {
    "PLATFORM_TRACE_BODIES": "BODY_ID VARCHAR2(64), STATUS VARCHAR2(32), "
    "FAILURE_CODE VARCHAR2(64), UPDATED_AT TIMESTAMP WITH TIME ZONE",
    "PLATFORM_TRACE_BODY_PARTS": "BODY_ID VARCHAR2(64)",
    "PLATFORM_TRACE_BODY_OWNERS": "PRODUCT VARCHAR2(16), OWNER_KIND VARCHAR2(32), "
    "OWNER_ID VARCHAR2(64), BODY_ID VARCHAR2(64)",
}


class _Renamed:
    """文の中の表・索引・制約の名前を、一時の名前に替えて実行する cursor / connection。"""

    def __init__(self, target: Any, prefix: str) -> None:
        self._target, self._prefix = target, prefix
        names = [
            *_TABLES,
            "RAG_CONVERSATIONS",
            *_BODIES,
            *RETIRED_CHAT_INDEXES,
            "RAG_RUN_HISTORY_SURFACE_CK",
        ]
        self._names = {name.upper(): f"{prefix}_{index}" for index, name in enumerate(names)}
        self._pattern = re.compile(rf"\b({'|'.join(self._names)})\b", re.I)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._target, name)

    def cursor(self) -> "_Renamed":
        return _Renamed(self._target.cursor(), self._prefix)

    def sql(self, statement: str) -> str:
        return self._pattern.sub(lambda match: self._names[match[0].upper()], statement)

    def execute(self, statement: str, *binds: Any, **named: Any) -> Any:
        return self._target.execute(self.sql(statement), *binds, **named)


def check_migration(raw_connection: Any) -> None:
    kept: dict[str, Any] = _KEPT
    expected = {table: sorted(table_rows, key=repr) for table, table_rows in kept.items()}
    connection = _Renamed(raw_connection, f"T{uuid4().hex[:10].upper()}")
    with closing(connection.cursor()) as cursor:

        def rows(sql: str) -> list[tuple[Any, ...]]:
            cursor.execute(sql)
            return sorted((tuple(row) for row in cursor.fetchall()), key=repr)

        try:
            for table, columns in _TABLES.items():
                definition = ", ".join(f"{c} VARCHAR2(128)" for c in columns.split(", "))
                if table == "rag_run_history":
                    definition += (
                        ", conversation_id VARCHAR2(64), CONSTRAINT rag_run_history_surface_ck "
                        "CHECK (surface IN ('chat', 'search', 'wiki', 'graph'))"
                    )
                cursor.execute(f"CREATE TABLE {table} ({definition})")
                for row in _ROWS[table]:
                    binds = ", ".join(f":{i}" for i in range(1, len(row) + 1))
                    cursor.execute(f"INSERT INTO {table} ({columns}) VALUES ({binds})", list(row))
            for table, columns in _BODIES.items():
                cursor.execute(f"CREATE TABLE {table} ({columns})")
            cursor.execute("CREATE TABLE RAG_CONVERSATIONS (conversation_id VARCHAR2(64))")
            cursor.execute(
                "CREATE INDEX rag_run_history_conversation_idx ON rag_run_history (conversation_id)"
            )
            cursor.execute(
                "CREATE INDEX rag_feedback_details_message_idx ON rag_feedback_details (message_id)"
            )
            for kind, owner, body in (
                ("message", "message-1", "chat-only"),
                ("history", "chat-1", "shared"),
                ("history", "search-1", "shared"),
                ("answer_record", "evaluation-1", "evaluation"),
            ):
                cursor.execute(
                    "INSERT INTO PLATFORM_TRACE_BODY_OWNERS VALUES ('rag', :1, :2, :3)",
                    [kind, owner, body],
                )
            for body in ("chat-only", "shared", "evaluation"):
                cursor.execute("INSERT INTO PLATFORM_TRACE_BODY_PARTS VALUES (:1)", [body])
                cursor.execute(
                    "INSERT INTO PLATFORM_TRACE_BODIES (BODY_ID, STATUS) VALUES (:1, 'complete')",
                    [body],
                )

            for _ in range(2):  # 2 回当ててもよい。
                cursor.execute(retire_chat_sql().removesuffix("/").rstrip())
                release_retired_chat_trace_bodies(connection)
                for table, columns in _TABLES.items():
                    if table != "rag_messages":
                        assert rows(f"SELECT {columns} FROM {table}") == expected[table]
                assert rows("SELECT OWNER_ID, BODY_ID FROM PLATFORM_TRACE_BODY_OWNERS") == [
                    ("evaluation-1", "evaluation"),
                    ("search-1", "shared"),
                ]
                assert rows("SELECT BODY_ID FROM PLATFORM_TRACE_BODY_PARTS") == [
                    ("evaluation",),
                    ("shared",),
                ]
                assert not rows(
                    "SELECT table_name FROM user_tables "
                    "WHERE table_name IN ('RAG_MESSAGES', 'RAG_CONVERSATIONS')"
                )
                assert not rows(
                    "SELECT index_name FROM user_indexes WHERE index_name IN "
                    "('RAG_RUN_HISTORY_CONVERSATION_IDX', 'RAG_FEEDBACK_DETAILS_MESSAGE_IDX')"
                )
                with pytest.raises(Exception, match="ORA-02290"):
                    cursor.execute(
                        "INSERT INTO rag_run_history (run_id, surface) VALUES ('new', 'chat')"
                    )
        finally:
            for table in (*_TABLES, *_BODIES, "RAG_CONVERSATIONS"):
                with suppress(Exception):
                    cursor.execute(f"DROP TABLE {table} PURGE")


@pytest.mark.usefixtures("oracle_db")
def test_migration_runs_twice_on_oracle_and_keeps_the_other_rows() -> None:
    with closing(_oracle_test_db._connect()) as connection:
        check_migration(connection)
