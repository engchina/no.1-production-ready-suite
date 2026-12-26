"""監査ログの 1 件・検索の条件・保存先（`PLATFORM_AUDIT_LOGS`。3 製品で共有。#7231）。"""

from __future__ import annotations

import importlib
import threading
from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import asdict, dataclass, field, fields
from datetime import UTC, datetime
from typing import Any, Literal, Protocol
from uuid import uuid4

from ..auth.errors import SecurityApiError

AUDIT_LOG_TABLE = "PLATFORM_AUDIT_LOGS"
AUDIT_LOG_TABLES: tuple[str, ...] = (AUDIT_LOG_TABLE,)

AuditCategory = Literal["access", "operation"]
AuditAction = Literal["login", "logout", "page_view", "denied", "mcp", "operation"]
AuditResult = Literal["success", "failure"]
AuditProduct = Literal["rag", "nl2sql", "agent"]
type ConnectionFactory = Callable[[], AbstractContextManager[Any]]

# OCCURRED_AT は UTC の TIMESTAMP（時間帯を持たない列は索引で範囲を引け、thin mode でも読める）。
# 利用者の ID・氏名と操作の名前は、その時点の値の写し（後で消えても・変わっても記録は変わらない）。
# CATEGORY / ACTION に CHECK を付けない（種類を足すたびに制約を作り直さない。値は code が決める）。
AUDIT_LOG_DDL: tuple[str, ...] = (
    """
    CREATE TABLE PLATFORM_AUDIT_LOGS (
        LOG_ID VARCHAR2(36) NOT NULL,
        OCCURRED_AT TIMESTAMP(6) NOT NULL,
        CATEGORY VARCHAR2(16) NOT NULL,
        ACTION VARCHAR2(32) NOT NULL,
        PRODUCT VARCHAR2(16) NOT NULL,
        SCREEN VARCHAR2(400),
        OPERATION VARCHAR2(400) NOT NULL,
        TARGET_ID VARCHAR2(1000),
        TARGET_NAME VARCHAR2(2000),
        RESULT VARCHAR2(16) NOT NULL,
        HTTP_STATUS NUMBER(3),
        USER_UUID VARCHAR2(128),
        LOGIN_USER_ID VARCHAR2(256),
        USER_NAME VARCHAR2(1000),
        API_KEY_NAME VARCHAR2(400),
        CLIENT_IP VARCHAR2(128),
        HTTP_METHOD VARCHAR2(8) NOT NULL,
        ROUTE VARCHAR2(400) NOT NULL,
        REQUEST_ID VARCHAR2(128),
        CONSTRAINT PK_PLATFORM_AUDIT_LOGS PRIMARY KEY (LOG_ID),
        CONSTRAINT CK_PLATFORM_AUDIT_LOGS_PRODUCT CHECK (PRODUCT IN ('rag', 'nl2sql', 'agent')),
        CONSTRAINT CK_PLATFORM_AUDIT_LOGS_RESULT CHECK (RESULT IN ('success', 'failure'))
    )
    """,
    "CREATE INDEX IX_PLATFORM_AUDIT_LOGS_CATEGORY ON PLATFORM_AUDIT_LOGS (CATEGORY, OCCURRED_AT)",
    "CREATE INDEX IX_PLATFORM_AUDIT_LOGS_OCCURRED ON PLATFORM_AUDIT_LOGS (OCCURRED_AT)",
)

# 列の幅（bytes）。日本語は 1 文字 3 bytes（絵文字などは 4 bytes）なので bytes で切る。
_MAX_BYTES = {
    "screen": 400,
    "operation": 400,
    "target_id": 1000,
    "target_name": 2000,
    "user_uuid": 128,
    "login_user_id": 256,
    "user_name": 1000,
    "api_key_name": 400,
    "client_ip": 128,
    "http_method": 8,
    "route": 400,
    "request_id": 128,
}


def _truncate_bytes(value: str, limit: int) -> str:
    # 対にならない surrogate（JSON の "\\ud800"）も、ここで DB に書ける文字にする。
    return value.encode("utf-8", "replace")[:limit].decode("utf-8", "ignore")


@dataclass(frozen=True, slots=True)
class AuditLogEntry:
    category: AuditCategory
    action: AuditAction
    product: str
    operation: str
    result: AuditResult
    http_method: str
    route: str
    occurred_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    screen: str = ""
    target_id: str = ""
    target_name: str = ""
    http_status: int | None = None
    user_uuid: str = ""
    login_user_id: str = ""
    user_name: str = ""
    api_key_name: str = ""
    client_ip: str = ""
    request_id: str = ""
    log_id: str = field(default_factory=lambda: str(uuid4()))

    def row(self) -> dict[str, Any]:
        """DB の 1 行（列の幅に収め、日時は UTC の時間帯なしにする）。"""
        values = asdict(self)
        for name, limit in _MAX_BYTES.items():
            values[name] = _truncate_bytes(values[name].replace("\x00", ""), limit) or None
        values["occurred_at"] = _utc_naive(self.occurred_at)
        return values


_COLUMNS: tuple[str, ...] = tuple(item.name for item in fields(AuditLogEntry))
_INSERT_SQL = (
    f"INSERT INTO {AUDIT_LOG_TABLE} ({', '.join(name.upper() for name in _COLUMNS)}) "  # nosec B608
    f"VALUES ({', '.join(':' + name for name in _COLUMNS)})"
)
_PURGE_SQL = f"DELETE FROM {AUDIT_LOG_TABLE} WHERE OCCURRED_AT < :cutoff AND ROWNUM <= :batch"  # nosec B608


@dataclass(frozen=True, slots=True)
class AuditLogQuery:
    """検索の条件。日時は `occurred_from` 以上・`occurred_before` 未満。"""

    category: AuditCategory
    occurred_from: datetime | None = None
    occurred_before: datetime | None = None
    product: AuditProduct | None = None
    action: AuditAction | None = None
    result: AuditResult | None = None
    # 利用者・画面・操作・対象の名前か ID の一部。空白で区切ると、すべての語に合う行だけ。
    keyword: str = ""

    def terms(self) -> list[str]:
        return self.keyword.upper().split()


_SEARCH_COLUMNS = (
    "login_user_id",
    "user_name",
    "screen",
    "operation",
    "target_id",
    "target_name",
)


class AuditLogStore(Protocol):
    def append(self, entries: Sequence[AuditLogEntry]) -> None: ...
    def search(
        self, query: AuditLogQuery, *, limit: int, offset: int
    ) -> tuple[list[AuditLogEntry], int]: ...
    def iterate(self, query: AuditLogQuery) -> Iterator[AuditLogEntry]: ...
    def purge(self, cutoff: datetime) -> int: ...


def _utc_naive(value: datetime) -> datetime:
    aware = value if value.tzinfo else value.replace(tzinfo=UTC)
    return aware.astimezone(UTC).replace(tzinfo=None)


class InMemoryAuditLogStore:
    """DB を使わない構成（テスト・NL2SQL の memory）の保存先。"""

    def __init__(self) -> None:
        self.entries: list[AuditLogEntry] = []
        self._lock = threading.Lock()

    def append(self, entries: Sequence[AuditLogEntry]) -> None:
        with self._lock:
            self.entries.extend(entries)

    def _matches(self, entry: AuditLogEntry, query: AuditLogQuery) -> bool:
        texts = [getattr(entry, name).upper() for name in _SEARCH_COLUMNS]
        return (
            entry.category == query.category
            and (query.occurred_from is None or entry.occurred_at >= query.occurred_from)
            and (query.occurred_before is None or entry.occurred_at < query.occurred_before)
            and query.product in (None, entry.product)
            and query.action in (None, entry.action)
            and query.result in (None, entry.result)
            and all(any(term in text for text in texts) for term in query.terms())
        )

    def iterate(self, query: AuditLogQuery) -> Iterator[AuditLogEntry]:
        with self._lock:
            matched = [entry for entry in self.entries if self._matches(entry, query)]
        return iter(sorted(matched, key=lambda e: (e.occurred_at, e.log_id), reverse=True))

    def search(
        self, query: AuditLogQuery, *, limit: int, offset: int
    ) -> tuple[list[AuditLogEntry], int]:
        matched = list(self.iterate(query))
        return matched[offset : offset + limit], len(matched)

    def purge(self, cutoff: datetime) -> int:
        with self._lock:
            before = len(self.entries)
            self.entries = [entry for entry in self.entries if entry.occurred_at >= cutoff]
            return before - len(self.entries)


def _like(value: str) -> str:
    escaped = value
    for char in ("\\", "%", "_"):
        escaped = escaped.replace(char, "\\" + char)
    return f"%{escaped}%"


def _where(query: AuditLogQuery) -> tuple[str, dict[str, Any]]:
    """WHERE 句と bind（値はすべて bind。SQL の文字列に値を入れない）。"""
    clauses, binds = ["CATEGORY = :category"], {"category": query.category}
    result: dict[str, Any] = dict(binds)
    if query.occurred_from is not None:
        clauses.append("OCCURRED_AT >= :occurred_from")
        result["occurred_from"] = _utc_naive(query.occurred_from)
    if query.occurred_before is not None:
        clauses.append("OCCURRED_AT < :occurred_before")
        result["occurred_before"] = _utc_naive(query.occurred_before)
    for name in ("product", "action", "result"):
        value = getattr(query, name)
        if value is not None:
            # RESULT などの列名と区別するため bind は q_ を付ける。
            clauses.append(f"{name.upper()} = :q_{name}")
            result[f"q_{name}"] = value
    for index, term in enumerate(query.terms()):
        bind = f"q_term{index}"
        matches = " OR ".join(
            f"UPPER({c.upper()}) LIKE :{bind} ESCAPE '\\'" for c in _SEARCH_COLUMNS
        )
        clauses.append(f"({matches})")
        result[bind] = _like(term)
    return " AND ".join(clauses), result


def _timestamp_sizes(names: Iterable[str]) -> dict[str, Any]:
    # 共有パッケージは oracledb に直接依存しない（型を指すときだけ読む）。
    timestamp = importlib.import_module("oracledb").DB_TYPE_TIMESTAMP
    return {name: timestamp for name in names}


class OracleAuditLogStore:
    """`PLATFORM_AUDIT_LOGS`。`connection_factory` は製品の接続 pool から借りる。"""

    def __init__(self, connection_factory: ConnectionFactory) -> None:
        self._connection_factory = connection_factory

    def append(self, entries: Sequence[AuditLogEntry]) -> None:
        # 書き手（AuditLog）が失敗を扱うので、例外は変えずに返す。
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.setinputsizes(**_timestamp_sizes(("occurred_at",)))
            try:
                cursor.executemany(_INSERT_SQL, [entry.row() for entry in entries])
            except Exception as exc:
                # commit の応答だけを失った後の再送。1 回で commit するので、全行が書けている。
                if "ORA-00001" not in str(exc):
                    raise
                connection.rollback()
                return
            connection.commit()

    @contextmanager
    def _reading(self) -> Iterator[Any]:
        try:
            with self._connection_factory() as connection, connection.cursor() as cursor:
                yield cursor
        except SecurityApiError:
            raise
        except Exception as exc:
            if "ORA-00942" in str(exc).upper():
                raise SecurityApiError(
                    409,
                    "共通のシステムテーブルを初期化してください。",
                    code="SECURITY_SCHEMA_MIGRATION_REQUIRED",
                ) from exc
            raise SecurityApiError(
                503,
                "監査ログを読み取れません。データベースの状態を確認してください。",
                code="AUDIT_LOG_UNAVAILABLE",
                retryable=True,
            ) from exc

    def _select(self, cursor: Any, query: AuditLogQuery, suffix: str, extra: dict[str, int]) -> Any:
        where, binds = _where(query)
        cursor.setinputsizes(
            **_timestamp_sizes(name for name in binds if name.startswith("occurred_"))
        )
        cursor.execute(
            f"SELECT {', '.join(name.upper() for name in _COLUMNS)} "  # nosec B608
            f"FROM {AUDIT_LOG_TABLE} WHERE {where} "
            f"ORDER BY OCCURRED_AT DESC, LOG_ID DESC{suffix}",
            {**binds, **extra},
        )
        return cursor

    @staticmethod
    def _entry(row: Sequence[Any]) -> AuditLogEntry:
        values = dict(zip(_COLUMNS, row, strict=True))
        values["occurred_at"] = values["occurred_at"].replace(tzinfo=UTC)
        for name in _MAX_BYTES:
            values[name] = values[name] or ""
        return AuditLogEntry(**values)

    def search(
        self, query: AuditLogQuery, *, limit: int, offset: int
    ) -> tuple[list[AuditLogEntry], int]:
        where, binds = _where(query)
        with self._reading() as cursor:
            cursor.setinputsizes(
                **_timestamp_sizes(name for name in binds if name.startswith("occurred_"))
            )
            cursor.execute(
                f"SELECT COUNT(*) FROM {AUDIT_LOG_TABLE} WHERE {where}",  # nosec B608
                binds,
            )
            total = int(cursor.fetchone()[0])
            self._select(
                cursor,
                query,
                " OFFSET :page_offset ROWS FETCH NEXT :page_limit ROWS ONLY",
                {"page_offset": offset, "page_limit": limit},
            )
            return [self._entry(row) for row in cursor.fetchall()], total

    def iterate(self, query: AuditLogQuery) -> Iterator[AuditLogEntry]:
        """条件に合う全件（CSV）。まとめて読まず、読み終わるまで接続を 1 本使う。"""
        with self._reading() as cursor:
            cursor.arraysize = 1000
            for row in self._select(cursor, query, "", {}):
                yield self._entry(row)

    def purge(self, cutoff: datetime, *, batch: int = 5000) -> int:
        deleted = 0
        with self._connection_factory() as connection, connection.cursor() as cursor:
            while True:
                cursor.setinputsizes(**_timestamp_sizes(("cutoff",)))
                cursor.execute(_PURGE_SQL, {"cutoff": _utc_naive(cutoff), "batch": batch})
                count = int(cursor.rowcount or 0)
                connection.commit()
                deleted += count
                if count < batch:
                    return deleted
