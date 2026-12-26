"""実 Oracle で、DB 管理の監査が共通の監査ログに残り、古い表の行が移るか（#2264・#7232）。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、共通の監査ログと
migration 023 の DDL を一意な名前に置き換えた一時の表に作り（system schema の台帳・本物の監査の
表には触れない）、書き込み・移行（031）・DB 管理チャットと管理 SQL の実行を確かめ、finally で消す。
LLM は呼ばない（生成は通さず、実行の経路だけを確かめる）。資格情報は出力しない。
"""

from __future__ import annotations

import contextlib
import os
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import oracledb
import pytest
from dotenv import dotenv_values
from pr_system_settings.audit_log.records import (
    AUDIT_LOG_DDL,
    AuditLogEntry,
    AuditLogQuery,
    OracleAuditLogStore,
)
from pr_system_settings.audit_log.writer import AuditLog

from app.features.nl2sql.admin_audit import admin_audit_entry
from app.features.nl2sql.models import (
    DbAdminChatExecuteData,
    DbAdminChatTurn,
    DbAdminChatTurnExecuteRequest,
    DbAdminExecuteRequest,
)
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.service import Nl2SqlService, SchemaRefreshMutationSync
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.features.settings.system_schema import split_migration_sql
from app.security.request_actor import actor_scope
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1",
    reason="NL2SQL_RUN_ORACLE_INTEGRATION=1 の明示指定が必要です。",
)

_MIGRATIONS = Path(__file__).parents[1] / "migrations"


@pytest.fixture
def live_settings() -> Iterator[Any]:
    """conftest が PLATFORM_ORACLE_USER=APP を強制するため、共通 .env の接続ユーザーへ戻す。"""
    settings = get_settings()
    env_user = str(
        dotenv_values(Path(__file__).resolve().parents[3] / "platform" / ".env").get(
            "PLATFORM_ORACLE_USER"
        )
        or os.environ.get("PLATFORM_ORACLE_USER", "")
    )
    original_user = settings.oracle_user
    if env_user:
        settings.oracle_user = env_user
    try:
        yield settings
    finally:
        settings.oracle_user = original_user


@pytest.fixture
def audit_log(live_settings: Any) -> Iterator[tuple[OracleNl2SqlAdapter, AuditLog]]:
    """共通の監査ログの DDL を一意な名前の一時の表に作った書き手（終わったら消す）。"""

    adapter = OracleNl2SqlAdapter(live_settings)
    suffix = uuid.uuid4().hex[:8].upper()
    with adapter.connection() as conn, conn.cursor() as cursor:
        for statement in AUDIT_LOG_DDL:
            cursor.execute(_renamed(statement, suffix))
    store = OracleAuditLogStore(lambda: _renamed_connection(adapter, suffix))
    try:
        yield adapter, AuditLog(store, retention_days=lambda: 0)
    finally:
        _drop(adapter, f"T7232P{suffix}_LOGS")


def _renamed(sql: str, suffix: str) -> str:
    """共通の監査ログと古い監査の表の名前を、テストだけの名前に替える。"""
    return sql.replace("PLATFORM_AUDIT", f"T7232P{suffix}").replace(
        "NL2SQL_ADMIN_AUDIT", f"T7232A{suffix}"
    )


class _RenamedCursor:
    def __init__(self, cursor: Any, suffix: str) -> None:
        self.cursor, self.suffix = cursor, suffix

    def __getattr__(self, name: str) -> Any:
        return getattr(self.cursor, name)

    def execute(self, sql: str, *args: Any, **options: Any) -> Any:
        return self.cursor.execute(_renamed(sql, self.suffix), *args, **options)

    def executemany(self, sql: str, *args: Any) -> Any:
        return self.cursor.executemany(_renamed(sql, self.suffix), *args)

    def __enter__(self) -> _RenamedCursor:
        return self

    def __exit__(self, *_: Any) -> None:
        self.cursor.close()


@contextmanager
def _renamed_connection(adapter: OracleNl2SqlAdapter, suffix: str) -> Iterator[Any]:
    with adapter.connection() as conn:
        yield SimpleNamespace(
            cursor=lambda: _RenamedCursor(conn.cursor(), suffix),
            commit=conn.commit,
            rollback=conn.rollback,
        )


def _drop(adapter: OracleNl2SqlAdapter, table: str) -> None:
    # 既に消えていれば何もしない。
    with adapter.connection() as conn, conn.cursor() as cursor, contextlib.suppress(Exception):
        cursor.execute(f"DROP TABLE {table} PURGE")  # nosec B608 - test-local name


def _records(log: AuditLog) -> list[AuditLogEntry]:
    """古い順の、全文つきの記録。"""
    entries, _total = log.search(AuditLogQuery(category="operation"), limit=100, offset=0)
    full = [log.get(entry.log_id) for entry in reversed(entries)]
    return [entry for entry in full if entry is not None]


def test_the_full_sql_is_kept_but_only_its_presence_is_listed(
    audit_log: tuple[OracleNl2SqlAdapter, AuditLog],
) -> None:
    _adapter, log = audit_log
    long_sql = "SELECT 1 FROM DUAL\n-- " + "あ" * 40000
    log.record_now(
        admin_audit_entry(
            operation="db_admin_execute",
            target="DUAL",
            outcome="success",
            detail={"statement_types": ["SELECT"], "duration_ms": 12, "affected_rows": None},
            restricted={"sql": long_sql, "reason": ""},
        )
    )
    ([listed], total) = log.search(AuditLogQuery(category="operation"), limit=10, offset=0)
    assert (total, listed.restricted, listed.has_restricted) == (1, {}, True)
    assert listed.detail == {"statement_types": ["SELECT"], "duration_ms": 12}
    [record] = _records(log)
    assert record.restricted == {"sql": long_sql}


def test_every_old_audit_row_is_moved_once_and_the_table_is_dropped(
    audit_log: tuple[OracleNl2SqlAdapter, AuditLog],
) -> None:
    """migration 031: 移行の前後で件数が一致し、もう一度流しても重ならない（#7232）。"""
    adapter, log = audit_log
    suffix = uuid.uuid4().hex[:8].upper()
    old = f"T7232A{suffix}_LOG"
    [move] = split_migration_sql((_MIGRATIONS / "031_move_admin_audit_log.sql").read_text())
    with adapter.connection() as conn, conn.cursor() as cursor:
        cursor.execute("SELECT USER_UUID, DISPLAY_NAME FROM PLATFORM_USERS FETCH FIRST 1 ROWS ONLY")
        user_uuid, display_name = cursor.fetchone() or ("unknown-user", None)
        for statement in split_migration_sql(
            (_MIGRATIONS / "023_admin_audit_log.sql").read_text(encoding="utf-8")
        ):
            cursor.execute(_renamed(statement, suffix))
        cursor.setinputsizes(sql_text=oracledb.DB_TYPE_CLOB)
        cursor.executemany(
            f"INSERT INTO {old} "  # nosec B608 - test-local name
            "(AUDIT_ID, SOURCE, OPERATION, TARGET, ACTOR_USER_UUID, "
            "ACTOR_IS_SYSTEM_ADMIN, OUTCOME, EXECUTED, STATEMENT_TYPES, AFFECTED_ROWS, REASON, "
            "SQL_TEXT, DETAIL_JSON) VALUES (:id, :source, :operation, :target, :actor, 1, "
            ":outcome, 1, :types, 3, :reason, :sql_text, :detail)",
            [
                {
                    "id": f"synthetic-{index}",
                    "source": "db_admin_chat" if index % 2 else "data_preparation",
                    "operation": "db_admin_chat_execute" if index % 2 else "db_admin_upload_csv",
                    "target": "ADMIN_EXECUTE" if index % 2 else "SYNTHETIC_TABLE",
                    "actor": user_uuid if index % 2 else "deleted-user",
                    "outcome": "success" if index % 3 else "partial",
                    "types": "INSERT,SELECT" if index % 2 else None,
                    "reason": '合成の "理由"',
                    "sql_text": "-- '合成'\n" + "あ" * (40000 if index == 1 else 10),
                    "detail": '{"row_count": 3}' if index % 2 else None,
                }
                for index in range(7)
            ],
        )
        conn.commit()
        # 新しい側の名前は fixture のもの、古い側はこのテストのもの。
        new = log.store
        assert isinstance(new, OracleAuditLogStore)
        with new._connection_factory() as renamed, renamed.cursor() as target:
            statement = move.replace("NL2SQL_ADMIN_AUDIT", f"T7232A{suffix}")
            try:
                target.execute(statement)
                records = {record.log_id: record for record in _records(log)}
                assert len(records) == 7
                target.execute(statement)  # 古い表はもう無い。何もしない
                assert len(_records(log)) == 7
            finally:
                _drop(adapter, old)
        cursor.execute("SELECT COUNT(*) FROM USER_TABLES WHERE TABLE_NAME = :name", {"name": old})
        assert cursor.fetchone() == (0,)
    chat, csv = records["synthetic-1"], records["synthetic-0"]
    assert (chat.screen, chat.operation, chat.target_name) == (
        "DB 管理チャット",
        "SQL を実行",
        "",
    )
    assert (chat.user_uuid, chat.user_name) == (user_uuid, display_name or "")
    assert chat.detail["statement_types"] == ["INSERT", "SELECT"]
    assert (chat.detail["affected_rows"], chat.detail["executed"]) == (3, True)
    assert chat.restricted["sql"] == "-- '合成'\n" + "あ" * 40000
    assert chat.restricted["reason"] == '合成の "理由"'
    assert chat.restricted["detail"] == {"row_count": 3}
    assert chat.restricted["actor_is_system_admin"] is True
    assert (csv.operation, csv.target_name, csv.result) == (
        "データを取り込み",
        "SYNTHETIC_TABLE",
        "failure",
    )
    assert csv.detail["outcome"] == "partial"
    assert "statement_types" not in csv.detail


class _LiveService(Nl2SqlService):
    def __init__(self, adapter: OracleNl2SqlAdapter, log: AuditLog) -> None:
        super().__init__(store=MemoryNl2SqlStore())
        self._oracle_adapter = adapter
        self._live_audit_log = log

    def _admin_audit_log(self) -> AuditLog:
        return self._live_audit_log

    def _use_oracle_runtime(self) -> bool:
        return True


_ACTOR = "t2264-actor"


def _turn(service: _LiveService, sql: str) -> tuple[str, str]:
    """DB 管理チャットのターン（サーバーの分類つき）を memory の会話に置く（生成は通さない）。"""

    conversation_id = str(uuid.uuid4())
    store = service._db_admin_chat_store
    store.create_conversation(conversation_id, owner_user_uuid=_ACTOR, title="質問")
    store.append_turn(
        conversation_id,
        DbAdminChatTurn(
            turn_id=conversation_id,
            question="質問",
            created_at="2026-10-18T00:00:00+00:00",
            generated_at="2026-10-18T00:00:00+00:00",
            plan=service._db_admin_chat_plan(sql),
        ),
    )
    return conversation_id, conversation_id


def _execute(
    service: _LiveService,
    ids: tuple[str, str],
    *,
    index: int | None = 1,
    confirmation: str = "",
) -> DbAdminChatExecuteData:
    return service.execute_db_admin_chat_turn(
        DbAdminChatTurnExecuteRequest(
            conversation_id=ids[0],
            turn_id=ids[1],
            mode="statement" if index is not None else "all",
            statement_index=index,
            confirmation=confirmation,
        ),
        actor=_ACTOR,
        all_users=True,
    )


def test_chat_and_admin_sql_executions_are_audited_in_the_same_table(
    audit_log: tuple[OracleNl2SqlAdapter, AuditLog],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter, store = audit_log
    service = _LiveService(adapter, store)
    monkeypatch.setattr(
        service,
        "_submit_schema_refresh_after_admin_mutation",
        lambda **_kwargs: SchemaRefreshMutationSync(job_id="t2264-refresh"),
    )
    table = f"T2264_{uuid.uuid4().hex[:8].upper()}"
    try:
        with actor_scope(_ACTOR, is_system_admin=True):
            # DB 管理チャットの SELECT は確認語なしで実行し、監査に残す。
            select = _execute(service, _turn(service, "SELECT 1 AS N FROM DUAL"))
            assert select.executed is True
            [outcome] = select.statements
            assert outcome.result is not None
            assert outcome.result.execution_context == "admin_control_plane"
            # SELECT 以外は確認語が無ければ実行しない（監査にも残さない）。
            create = _turn(service, f"CREATE TABLE {table} (ID NUMBER)")
            pending = _execute(service, create)
            assert pending.executed is False
            assert {item.status for item in pending.statements} == {"confirmation_required"}
            created = _execute(service, create, confirmation="ADMIN_EXECUTE")
            assert created.committed is True
            # 方針で止める文は実行せず、止めたことを残す。
            blocked = _execute(
                service,
                _turn(service, "ALTER SYSTEM SET OPEN_CURSORS = 300"),
                confirmation="ADMIN_EXECUTE",
            )
            assert blocked.executed is False
            # 管理 SQL を実行も同じ表に残す（管理 SQL の DROP は ADMIN_EXECUTE）。
            dropped = service._execute_db_admin_sql(
                DbAdminExecuteRequest(sql=f"DROP TABLE {table} PURGE", confirmation="ADMIN_EXECUTE")
            )
            assert dropped.committed is True

        records = _records(store)
        assert [(item.restricted["source"], item.detail["outcome"]) for item in records] == [
            ("db_admin_chat", "success"),
            ("db_admin_chat", "success"),
            ("db_admin_chat", "blocked"),
            ("admin_sql", "success"),
        ]
        assert all(item.user_uuid == _ACTOR for item in records)
        assert records[0].detail["statement_types"] == ["SELECT"]
        assert records[0].detail["confirmation_given"] is False
        assert records[1].detail["confirmation_given"] is True
        assert records[1].detail["committed"] is True
        assert records[1].restricted["sql"] == f"CREATE TABLE {table} (ID NUMBER)"
        assert records[2].detail["executed"] is False
        assert records[3].restricted["operation"] == "db_admin_execute"
    finally:
        # 既に消えていれば何もしない。
        with (
            adapter.connection() as conn,
            conn.cursor() as cursor,
            contextlib.suppress(Exception),
        ):
            cursor.execute(f"DROP TABLE {table} PURGE")  # nosec B608 - test-local name


def _count(adapter: OracleNl2SqlAdapter, table: str) -> int:
    with adapter.connection() as conn, conn.cursor() as cursor:
        cursor.execute(f"SELECT COUNT(*) FROM {table}")  # nosec B608 - test-local name
        row = cursor.fetchone()
    return int(row[0]) if row else 0


def test_run_all_uses_one_transaction_and_stops_at_the_first_error(
    audit_log: tuple[OracleNl2SqlAdapter, AuditLog],
) -> None:
    """「すべて実行」（#2333）: 1 つの接続で上から順に実行し、SELECT は commit 前の変更も読む。

    最初のエラーで止め、DML を rollback する。監査は実行した文ごとに 1 行（同じ batch_id）。
    """

    adapter, store = audit_log
    service = _LiveService(adapter, store)
    table = f"T2333_{uuid.uuid4().hex[:8].upper()}"
    with adapter.connection() as conn, conn.cursor() as cursor:
        cursor.execute(f"CREATE TABLE {table} (ID NUMBER)")  # nosec B608 - test-local name
    try:
        with actor_scope(_ACTOR, is_system_admin=True):
            # SELECT だけなら確認語なしで、文ごとの結果を返す。
            selects = _execute(
                service,
                _turn(service, "SELECT 1 AS A FROM DUAL;\nSELECT 2 AS B FROM DUAL;"),
                index=None,
            )
            assert [item.status for item in selects.statements] == ["succeeded", "succeeded"]
            assert [
                item.result.select_result.rows
                for item in selects.statements
                if item.result and item.result.select_result
            ] == [[{"A": 1}], [{"B": 2}]]
            assert selects.committed is False

            script = _turn(
                service,
                f"INSERT INTO {table} (ID) VALUES (1);\n"
                f"SELECT COUNT(*) AS N FROM {table};\n"
                "SELECT 3 AS C FROM DUAL;",
            )
            pending = _execute(service, script, index=None)
            assert pending.statements[0].status == "confirmation_required"
            done = _execute(service, script, index=None, confirmation="ADMIN_EXECUTE")
            assert [item.status for item in done.statements] == ["succeeded"] * 3
            counted = done.statements[1].result
            # 同じトランザクションの中なので、commit 前の INSERT が見える。
            assert counted is not None and counted.select_result is not None
            assert counted.select_result.rows == [{"N": 1}]
            assert done.committed is True
            assert _count(adapter, table) == 1

            failing = _turn(
                service,
                f"INSERT INTO {table} (ID) VALUES (2);\n"
                f"INSERT INTO {table} (ID) VALUES ('x');\n"
                f"SELECT COUNT(*) AS N FROM {table};",
            )
            stopped = _execute(service, failing, index=None, confirmation="ADMIN_EXECUTE")
            assert [item.status for item in stopped.statements] == [
                "succeeded",
                "failed",
                "not_run",
            ]
            assert stopped.stopped_at == 2
            assert stopped.rolled_back is True and stopped.committed is False
            failed = stopped.statements[1].result
            assert failed is not None and "ORA-01722" in failed.statements[0].error_message
            # 1 文目の INSERT は rollback された。
            assert _count(adapter, table) == 1

        by_batch: dict[str, list[AuditLogEntry]] = {}
        for record in _records(store):
            by_batch.setdefault(str(record.restricted["detail"].get("batch_id")), []).append(record)
        assert sorted(len(items) for items in by_batch.values()) == [2, 2, 3]
        assert sorted(item.detail["outcome"] for item in by_batch[stopped.batch_id]) == [
            "failure",
            "success",
        ]
        assert all(
            item.restricted["detail"]["batch_mode"] == "all"
            for items in by_batch.values()
            for item in items
        )
    finally:
        with (
            adapter.connection() as conn,
            conn.cursor() as cursor,
            contextlib.suppress(Exception),
        ):
            cursor.execute(f"DROP TABLE {table} PURGE")  # nosec B608 - test-local name
