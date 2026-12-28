"""RAG の古いチャットを消す migration の、消す行と残す行のテスト（#7354）。

削除の文はどれも標準の SQL なので、migration の文をそのまま取り出して SQLite の表に当てる。
承認の要否と表の退役は `test_system_schema_manager.py` が確かめる。
"""

import re
import sqlite3
from typing import Any

import pytest
from pr_backend_core.observability import trace_bodies as platform_trace_bodies

from app.clients.chat_retired_schema import (
    RETIRE_CHAT_MIGRATION,
    RETIRED_CHAT_TABLES,
    release_retired_chat_trace_bodies,
    retire_chat_sql,
)
from app.main import app
from app.rag.oracle_schema import oracle_schema_migration_sections, oracle_schema_sql

_TABLES = {
    "rag_messages": "message_id, trace_id",
    "rag_answer_records": "trace_id, surface",
    "rag_run_history": "run_id, surface",
    "rag_feedback_details": "feedback_id, message_id",
    "rag_role_permissions": "permission_code",
    "PLATFORM_TRACE_SPANS": "PRODUCT, OPERATION_ID",
    "PLATFORM_CHAT_ATTACHMENTS": "PRODUCT",
    "PLATFORM_CHAT_ATTACHMENT_SETTINGS": "SETTING_KEY",
    "PLATFORM_CHAT_SHARES": "PRODUCT",
}
_ROWS: dict[str, list[tuple[object, ...]]] = {
    "rag_messages": [("message-1", "chat-1"), ("message-2", None)],
    "rag_answer_records": [
        ("chat-1", "chat"),
        # 会話は消えて、実行履歴だけが残っていた回答。
        ("chat-history", "chat"),
        # 品質評価の返答の往復（会話にも実行履歴にも無い）。
        ("evaluation-1", "chat"),
        ("search-1", "search"),
        ("mcp-1", "search"),
    ],
    "rag_run_history": [
        ("chat-1", "chat"),
        ("chat-history", "chat"),
        ("search-1", "search"),
        ("wiki-1", "wiki"),
        ("graph-1", "graph"),
    ],
    "rag_feedback_details": [("feedback-chat", "message-1"), ("feedback-search", None)],
    "rag_role_permissions": [("menu.settings_chat_attachments",), ("menu.chat",)],
    "PLATFORM_TRACE_SPANS": [
        ("rag", "message-1"),
        ("rag", "search-1"),
        ("nl2sql", "message-1"),
    ],
    "PLATFORM_CHAT_ATTACHMENTS": [("rag",), ("agent",)],
    "PLATFORM_CHAT_ATTACHMENT_SETTINGS": [("chat_attachments:rag",), ("chat_attachments:agent",)],
    "PLATFORM_CHAT_SHARES": [("rag",), ("agent",)],
}
_KEPT = {
    "rag_messages": _ROWS["rag_messages"],
    "rag_answer_records": [("evaluation-1", "chat"), ("search-1", "search"), ("mcp-1", "search")],
    "rag_run_history": [("search-1", "search"), ("wiki-1", "wiki"), ("graph-1", "graph")],
    # 評価の行は登録済み Q&A の元なので残し、会話へのつながりだけを外す。
    "rag_feedback_details": [("feedback-chat", None), ("feedback-search", None)],
    "rag_role_permissions": [("menu.chat",)],
    "PLATFORM_TRACE_SPANS": [("rag", "search-1"), ("nl2sql", "message-1")],
    "PLATFORM_CHAT_ATTACHMENTS": [("agent",)],
    "PLATFORM_CHAT_ATTACHMENT_SETTINGS": [("chat_attachments:agent",)],
    "PLATFORM_CHAT_SHARES": [("agent",)],
}


def _data_statements(sql: str) -> list[tuple[str, tuple[str, ...]]]:
    """migration が行を変える文（書いた順）と bind。"""
    return [
        (
            re.sub(r"DELETE FROM (\w+) (\w) WHERE", r"DELETE FROM \1 AS \2 WHERE", quoted or plain),
            (value,) if value else (),
        )
        for quoted, plain, value in re.findall(
            r"EXECUTE IMMEDIATE\s+(?:q'~((?:DELETE|UPDATE).*?)~'|'((?:DELETE|UPDATE)[^']*)')"
            r"(?:\s+USING '([^']*)')?;",
            sql,
            re.S,
        )
    ]


def test_migration_deletes_only_chat_rows_and_can_run_twice() -> None:
    sql = retire_chat_sql()
    statements = _data_statements(sql)
    # 取り出し漏れが無い（消す・変える文の数が同じ）。
    assert len(statements) == len(re.findall(r"\b(?:DELETE FROM|UPDATE) ", sql)) == 9
    # 行の変更をすべて確定してから、制約・索引・表を変える。
    assert sql.rindex("DELETE FROM") < sql.index("COMMIT;") < sql.index("ALTER TABLE")
    assert sql.index("COMMIT;") < sql.index("DROP TABLE")

    database = sqlite3.connect(":memory:")
    for table, columns in _TABLES.items():
        database.execute(f"CREATE TABLE {table} ({columns})")
        for row in _ROWS[table]:
            database.execute(
                f"INSERT INTO {table} VALUES ({', '.join('?' * len(row))})",
                row,
            )
    for _ in range(2):
        for statement, binds in statements:
            database.execute(statement, binds)
        assert {
            table: database.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
            for table in _TABLES
        } == _KEPT


def test_migration_is_destructive_and_new_databases_have_no_chat_tables() -> None:
    section = next(
        item for item in oracle_schema_migration_sections() if item.name == RETIRE_CHAT_MIGRATION
    )
    assert section.destructive
    for table in RETIRED_CHAT_TABLES:
        assert table in section.destructive_note
        assert f"CREATE TABLE {table.lower()} " not in oracle_schema_sql()
        # 表が無い DB でも、2 回目でも止まらない。
        assert f"IF has_table('{table}') THEN" in section.sql


def test_chat_routes_are_absent() -> None:
    paths = app.openapi()["paths"]
    assert not [
        path for path in paths if path.startswith(("/api/chat/", "/api/shared-chats", "/api/chat-"))
    ]
    assert "/api/history/runs" not in paths
    # 詳細・処理の経過と MCP は残る。
    assert {
        "/api/history/runs/{run_id}",
        "/api/history/runs/{run_id}/trace",
        "/api/mcp",
    } <= set(paths)


def test_trace_bodies_only_the_chat_used_are_released(monkeypatch: pytest.MonkeyPatch) -> None:
    """会話の所属は全部、実行履歴と回答の記録の所属は正本の無いものだけを解放する。"""
    rows = {"message": ["message-1"], "history": ["chat-1"], "answer_record": ["chat-1"]}
    queries: list[str] = []
    released: list[Any] = []

    class Cursor:
        found: list[tuple[str]] = []

        def execute(self, statement: str, binds: dict[str, str] | None = None) -> None:
            queries.append(statement)
            self.found = [(owner,) for owner in rows[binds["kind"] if binds else "message"]]

        def fetchall(self) -> list[tuple[str]]:
            return self.found

        def close(self) -> None:
            pass

    class Connection:
        def cursor(self) -> Cursor:
            return Cursor()

    def release(_cursor: object, owners: list[Any]) -> None:
        released.extend((owner.product, owner.kind, owner.record_id) for owner in owners)

    from app.rag import trace_bodies

    monkeypatch.setattr(platform_trace_bodies, "release_body_owners", release)
    monkeypatch.setattr(trace_bodies, "release_body_owners", release)

    release_retired_chat_trace_bodies(Connection())

    assert released == [
        ("rag", "message", "message-1"),
        ("rag", "history", "chat-1"),
        ("rag", "answer_record", "chat-1"),
    ]
    assert "OWNER_KIND = 'message'" in queries[0]
    assert all("NOT EXISTS" in query for query in queries[1:])
