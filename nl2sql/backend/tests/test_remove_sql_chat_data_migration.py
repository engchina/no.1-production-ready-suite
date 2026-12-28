"""migration 033: 前の SQL チャットのデータだけを消し、ほかの行を残す（D-7348・#7354）。

実 Oracle の代わりに SQLite で migration の文をそのまま流し、消す行・残す行の条件を確かめる。
Oracle だけの `JSON_VALUE` と `JSON_TRANSFORM` は、同じ意味の関数に置き換える。
"""

from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterator
from typing import Any

import pytest

from app.features.settings.system_schema import MIGRATIONS, split_migration_sql

_CHAT_JOB = "chat-job"
_CONVERSATION = {"conversation_id": _CHAT_JOB}


def _json_value(payload: str, path: str) -> str | None:
    value: Any = json.loads(payload)
    for key in path.removeprefix("$.").split("."):
        value = value.get(key) if isinstance(value, dict) else None
    if isinstance(value, bool):
        return "true" if value else "false"
    # Oracle の空文字は NULL。
    return str(value) if value not in (None, "") else None


def _json_remove(payload: str, *paths: str) -> str:
    removed = {path.removeprefix("$.") for path in paths}
    return json.dumps({k: v for k, v in json.loads(payload).items() if k not in removed})


def _sqlite_statement(statement: str) -> str:
    statement = statement.replace("JSON_TRANSFORM(", "JSON_TRANSFORM_REMOVE(")
    return re.sub(r"\bREMOVE (?=')|\s+RETURNING CLOB", "", statement)


@pytest.fixture
def db() -> Iterator[sqlite3.Connection]:
    connection = sqlite3.connect(":memory:")
    connection.create_function("JSON_VALUE", 2, _json_value)
    connection.create_function("JSON_TRANSFORM_REMOVE", -1, _json_remove)
    connection.executescript("""
        PRAGMA foreign_keys = ON;
        CREATE TABLE NL2SQL_STATE_DOCUMENTS (COLLECTION, ENTITY_ID, PAYLOAD_JSON);
        CREATE TABLE NL2SQL_ONTOLOGY_QUERY_SESSIONS (SESSION_ID, PAYLOAD_JSON);
        CREATE TABLE NL2SQL_ONTOLOGY_IDEMPOTENCY (IDEMPOTENCY_KEY, RESOURCE_ID);
        CREATE TABLE NL2SQL_DB_ADMIN_CHATS (CONVERSATION_ID);
        CREATE TABLE PLATFORM_TRACE_BODIES (BODY_ID PRIMARY KEY);
        CREATE TABLE PLATFORM_TRACE_BODY_OWNERS (
            PRODUCT, OWNER_KIND, OWNER_ID,
            BODY_ID REFERENCES PLATFORM_TRACE_BODIES (BODY_ID) ON DELETE CASCADE
        );
        CREATE TABLE PLATFORM_CHAT_SHARES (PRODUCT, CONVERSATION_ID);
        CREATE TABLE PLATFORM_CHAT_ATTACHMENTS (PRODUCT, ATTACHMENT_ID);
        CREATE TABLE PLATFORM_CHAT_ATTACHMENT_SETTINGS (SETTING_KEY);
        CREATE TABLE NL2SQL_APP_ROLE_PERMISSIONS (ROLE_ID, PERMISSION_CODE);
        INSERT INTO NL2SQL_DB_ADMIN_CHATS VALUES ('admin-chat');
        INSERT INTO PLATFORM_CHAT_SHARES VALUES ('nl2sql', 'c1'), ('rag', 'c2'), ('agent', 'c3');
        INSERT INTO PLATFORM_CHAT_ATTACHMENTS VALUES ('nl2sql', 'a1'), ('agent', 'a2');
        INSERT INTO PLATFORM_CHAT_ATTACHMENT_SETTINGS VALUES
            ('chat_attachments:nl2sql'), ('chat_attachments:agent');
        INSERT INTO NL2SQL_APP_ROLE_PERMISSIONS VALUES
            ('role', 'menu.settings_chat_attachments'), ('role', 'menu.settings_answer_notice');
        """)
    yield connection
    connection.close()


def _add(db: sqlite3.Connection, collection: str, entity_id: str, **payload: Any) -> None:
    db.execute(
        "INSERT INTO NL2SQL_STATE_DOCUMENTS VALUES (?, ?, ?)",
        (collection, entity_id, json.dumps(payload)),
    )


def _ids(db: sqlite3.Connection, collection: str) -> set[str]:
    rows = db.execute(
        "SELECT ENTITY_ID FROM NL2SQL_STATE_DOCUMENTS WHERE COLLECTION = ?", (collection,)
    )
    return {row[0] for row in rows}


def _column(db: sqlite3.Connection, table: str, column: str) -> set[str]:
    return {row[0] for row in db.execute(f"SELECT {column} FROM {table}")}


def _migrate(db: sqlite3.Connection) -> None:
    [migration] = [item for item in MIGRATIONS if item.version == 33]
    for statement in split_migration_sql(migration.path.read_text(encoding="utf-8")):
        db.execute(_sqlite_statement(statement))


def test_removes_only_the_former_chat_jobs_and_unrated_history(db: sqlite3.Connection) -> None:
    _add(db, "jobs", _CHAT_JOB, **_CONVERSATION, origin_run_source="")
    _add(db, "jobs", "chat-follow-up", **_CONVERSATION)
    for kind in ("", "mcp", "evaluation"):
        _add(db, "jobs", f"job-{kind}", conversation_id="", origin_run_source=kind)
        _add(db, "history", f"run-{kind}", session_id="", run_source=kind)
    _add(db, "job_cancel_requests", _CHAT_JOB)
    _add(db, "job_cancel_requests", "job-mcp")
    _add(db, "chat_results", _CHAT_JOB)
    _add(db, "history", "chat-unrated", session_id=_CHAT_JOB, feedback_rating=None)
    _add(db, "history", "chat-rerun", session_id=_CHAT_JOB, chat_job_id=_CHAT_JOB)
    _add(db, "history", "chat-draft", session_id=_CHAT_JOB, generation_only=True)
    _add(db, "history", "ontology", session_id="query_session_1")
    _add(db, "singletons", "settings", conversation_id="other")

    for _ in range(2):  # 2 回当ててもよい。
        _migrate(db)
        assert _ids(db, "jobs") == {"job-", "job-mcp", "job-evaluation"}
        assert _ids(db, "job_cancel_requests") == {"job-mcp"}
        assert _ids(db, "chat_results") == set()
        assert _ids(db, "history") == {"run-", "run-mcp", "run-evaluation", "ontology"}
        assert _ids(db, "singletons") == {"settings"}
        assert _column(db, "NL2SQL_DB_ADMIN_CHATS", "CONVERSATION_ID") == {"admin-chat"}
        assert _column(db, "PLATFORM_CHAT_SHARES", "PRODUCT") == {"rag", "agent"}
        assert _column(db, "PLATFORM_CHAT_ATTACHMENTS", "PRODUCT") == {"agent"}
        assert _column(db, "PLATFORM_CHAT_ATTACHMENT_SETTINGS", "SETTING_KEY") == {
            "chat_attachments:agent"
        }
        assert _column(db, "NL2SQL_APP_ROLE_PERMISSIONS", "PERMISSION_CODE") == {
            "menu.settings_answer_notice"
        }


@pytest.mark.parametrize("rating", ["feedback_rating", "admin_feedback_rating"])
def test_rated_chat_history_stays_without_the_link_to_the_conversation(
    db: sqlite3.Connection, rating: str
) -> None:
    kept = {"id": "rated", rating: "bad", "generation_only": True, "job_id": _CHAT_JOB}
    link = {
        "session_id": _CHAT_JOB,
        "chat_job_id": _CHAT_JOB,
        "conversation_owner_user_uuid": "owner",
    }
    _add(db, "history", "rated", **kept, **link)
    ontology = {"session_id": "query_session_1", rating: "good"}
    _add(db, "history", "ontology", **ontology)

    _migrate(db)
    _migrate(db)

    rows = dict(db.execute("SELECT ENTITY_ID, PAYLOAD_JSON FROM NL2SQL_STATE_DOCUMENTS"))
    assert json.loads(rows["rated"]) == kept
    assert json.loads(rows["ontology"]) == ontology


def test_removes_the_requirement_sessions_of_the_former_chat(db: sqlite3.Connection) -> None:
    for session_id, payload in (
        ("chat", {"chat": True}),
        ("query", {"chat": False}),
        ("new", {}),
    ):
        db.execute(
            "INSERT INTO NL2SQL_ONTOLOGY_QUERY_SESSIONS VALUES (?, ?)",
            (session_id, json.dumps({"payload": payload})),
        )
        db.execute(
            "INSERT INTO NL2SQL_ONTOLOGY_IDEMPOTENCY VALUES (?, ?)", (session_id, session_id)
        )

    _migrate(db)

    assert _column(db, "NL2SQL_ONTOLOGY_QUERY_SESSIONS", "SESSION_ID") == {"query", "new"}
    assert _column(db, "NL2SQL_ONTOLOGY_IDEMPOTENCY", "RESOURCE_ID") == {"query", "new"}


def test_removes_trace_bodies_that_only_removed_records_own(db: sqlite3.Connection) -> None:
    _add(db, "jobs", _CHAT_JOB, **_CONVERSATION)
    _add(db, "jobs", "job", conversation_id="")
    _add(db, "history", "rated", session_id=_CHAT_JOB, feedback_rating="good")
    owners = [
        ("nl2sql", "jobs", _CHAT_JOB, "chat-only"),
        ("nl2sql", "jobs", _CHAT_JOB, "shared-with-rated"),
        ("nl2sql", "history", "rated", "shared-with-rated"),
        ("nl2sql", "jobs", "job", "job-body"),
        ("nl2sql", "db_admin_turn", "turn", "admin-body"),
        ("rag", "jobs", "other-product", "rag-body"),
    ]
    bodies = {owner[3] for owner in owners} | {"writing"}  # 所属が付く前の書き込み中の本文。
    db.executemany("INSERT INTO PLATFORM_TRACE_BODIES VALUES (?)", [(body,) for body in bodies])
    db.executemany("INSERT INTO PLATFORM_TRACE_BODY_OWNERS VALUES (?, ?, ?, ?)", owners)

    _migrate(db)

    assert _column(db, "PLATFORM_TRACE_BODIES", "BODY_ID") == bodies - {"chat-only"}
    assert _column(db, "PLATFORM_TRACE_BODY_OWNERS", "OWNER_ID") == {
        "rated",
        "job",
        "turn",
        "other-product",
    }


def test_migration_asks_for_approval() -> None:
    [migration] = [item for item in MIGRATIONS if item.version == 33]
    assert "評価の付いた実行履歴は残ります" in migration.destructive_note
