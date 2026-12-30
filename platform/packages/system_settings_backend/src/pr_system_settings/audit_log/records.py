"""監査ログの 1 件・検索の条件・保存先（`PLATFORM_AUDIT_LOGS`。3 製品で共有。#7231）。"""

from __future__ import annotations

import importlib
import json
import threading
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, field, fields, replace
from datetime import UTC, datetime
from typing import Any, Literal, Protocol
from uuid import uuid4

from pr_backend_core.api import ListSort, sort_order_by_sql, sort_rows
from pr_backend_core.text_match import contains_match, match_contains_sql, match_terms

from ..auth.errors import SecurityApiError

AUDIT_LOG_TABLE = "PLATFORM_AUDIT_LOGS"
AUDIT_LOG_TABLES: tuple[str, ...] = (AUDIT_LOG_TABLE,)

# `ai` は AI の実行（Agent のツールの実行。#7232）。
AuditCategory = Literal["access", "operation", "ai"]
AuditAction = Literal[
    "login", "logout", "page_view", "denied", "mcp", "operation", "admin_sql", "tool_call"
]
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
    # 詳しい行の項目（#7232）。DETAIL_JSON は閲覧者に見せる。RESTRICTED_JSON（SQL の全文・理由・
    # エラーの本文）は業務データの値を含むことがあるので、system_admin だけが読める。
    "ALTER TABLE PLATFORM_AUDIT_LOGS ADD (DETAIL_JSON CLOB "
    "CONSTRAINT CK_PLATFORM_AUDIT_LOGS_DETAIL CHECK (DETAIL_JSON IS JSON))",
    "ALTER TABLE PLATFORM_AUDIT_LOGS ADD (RESTRICTED_JSON CLOB "
    "CONSTRAINT CK_PLATFORM_AUDIT_LOGS_RESTRICTED CHECK (RESTRICTED_JSON IS JSON))",
    # その時点の所属（部門とグループ。#7233）。
    "ALTER TABLE PLATFORM_AUDIT_LOGS ADD (USER_AFFILIATION VARCHAR2(1100))",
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
    "user_affiliation": 1100,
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
    user_affiliation: str = ""
    api_key_name: str = ""
    client_ip: str = ""
    request_id: str = ""
    detail: Mapping[str, Any] = field(default_factory=dict)
    restricted: Mapping[str, Any] = field(default_factory=dict)
    # 一覧で読んだ行は `restricted` を持たないので、有るかだけを残す。
    has_restricted: bool = False
    log_id: str = field(default_factory=lambda: str(uuid4()))

    def row(self) -> dict[str, Any]:
        """DB の 1 行（列の幅に収め、日時は UTC の時間帯なしにする）。"""
        values = {name: getattr(self, name) for name in _COLUMNS}
        for name in _JSON_COLUMNS:
            content = getattr(self, name)
            values[f"{name}_json"] = (
                json.dumps(content, ensure_ascii=False, default=str) if content else None
            )
        for name, limit in _MAX_BYTES.items():
            values[name] = _truncate_bytes(values[name].replace("\x00", ""), limit) or None
        values["occurred_at"] = _utc_naive(self.occurred_at)
        return values


_JSON_COLUMNS: tuple[str, ...] = ("detail", "restricted")
_COLUMNS: tuple[str, ...] = tuple(
    item.name
    for item in fields(AuditLogEntry)
    if item.name not in (*_JSON_COLUMNS, "has_restricted")
)
_INSERT_COLUMNS = (*_COLUMNS, *(f"{name}_json" for name in _JSON_COLUMNS))
_INSERT_SQL = (
    f"INSERT INTO {AUDIT_LOG_TABLE} "  # nosec B608
    f"({', '.join(name.upper() for name in _INSERT_COLUMNS)}) "
    f"VALUES ({', '.join(':' + name for name in _INSERT_COLUMNS)})"
)
_SELECT_LIST = (
    f"{', '.join(name.upper() for name in _COLUMNS)}, DETAIL_JSON, "
    "CASE WHEN RESTRICTED_JSON IS NULL THEN 0 ELSE 1 END"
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
        return match_terms(self.keyword)


_SEARCH_COLUMNS = (
    "login_user_id",
    "user_name",
    "user_affiliation",
    "screen",
    "operation",
    "target_id",
    "target_name",
)


class AuditLogStore(Protocol):
    def append(self, entries: Sequence[AuditLogEntry]) -> None: ...
    def search(
        self, query: AuditLogQuery, *, limit: int, offset: int, sort: ListSort | None = None
    ) -> tuple[list[AuditLogEntry], int]: ...
    def iterate(self, query: AuditLogQuery) -> Iterator[AuditLogEntry]: ...
    def get(self, log_id: str) -> AuditLogEntry | None: ...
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
        texts = [getattr(entry, name) for name in _SEARCH_COLUMNS]
        return (
            entry.category == query.category
            and (query.occurred_from is None or entry.occurred_at >= query.occurred_from)
            and (query.occurred_before is None or entry.occurred_at < query.occurred_before)
            and query.product in (None, entry.product)
            and query.action in (None, entry.action)
            and query.result in (None, entry.result)
            and all(contains_match(term, *texts) for term in query.terms())
        )

    def iterate(self, query: AuditLogQuery) -> Iterator[AuditLogEntry]:
        with self._lock:
            matched = [entry for entry in self.entries if self._matches(entry, query)]
        matched.sort(key=lambda e: (e.occurred_at, e.log_id), reverse=True)
        # DB と同じく、一覧では中身を渡さず、有るかだけを返す。
        return (
            replace(entry, restricted={}, has_restricted=bool(entry.restricted))
            for entry in matched
        )

    def search(
        self, query: AuditLogQuery, *, limit: int, offset: int, sort: ListSort | None = None
    ) -> tuple[list[AuditLogEntry], int]:
        matched = sort_rows(
            self.iterate(query),
            sort,
            {
                "occurred_at": lambda entry: entry.occurred_at,
                "duration": lambda entry: entry.detail.get("duration_ms"),
            },
        )
        return matched[offset : offset + limit], len(matched)

    def get(self, log_id: str) -> AuditLogEntry | None:
        with self._lock:
            return next((entry for entry in self.entries if entry.log_id == log_id), None)

    def purge(self, cutoff: datetime) -> int:
        with self._lock:
            before = len(self.entries)
            self.entries = [entry for entry in self.entries if entry.occurred_at >= cutoff]
            return before - len(self.entries)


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
        matches = " OR ".join(match_contains_sql(c.upper(), bind) for c in _SEARCH_COLUMNS)
        clauses.append(f"({matches})")
        result[bind] = term
    return " AND ".join(clauses), result


def _timestamp_sizes(names: Iterable[str]) -> dict[str, Any]:
    # 共有パッケージは oracledb に直接依存しない（型を指すときだけ読む）。
    timestamp = importlib.import_module("oracledb").DB_TYPE_TIMESTAMP
    return {name: timestamp for name in names}


def _clob_sizes() -> dict[str, Any]:
    # SQL の全文は 32KB を超えることがあるので CLOB で渡す。
    clob = importlib.import_module("oracledb").DB_TYPE_CLOB
    return {f"{name}_json": clob for name in _JSON_COLUMNS}


def _json_object(value: Any) -> dict[str, Any]:
    # `IS JSON` の列は、driver が dict にして返すことがある。
    loaded = json.loads(value) if isinstance(value, (str, bytes)) and value else value
    return loaded if isinstance(loaded, dict) else {}


class OracleAuditLogStore:
    """`PLATFORM_AUDIT_LOGS`。`connection_factory` は製品の接続 pool から借りる。"""

    def __init__(self, connection_factory: ConnectionFactory) -> None:
        self._connection_factory = connection_factory

    def append(self, entries: Sequence[AuditLogEntry]) -> None:
        # 書き手（AuditLog）が失敗を扱うので、例外は変えずに返す。
        with self._connection_factory() as connection, connection.cursor() as cursor:
            cursor.setinputsizes(**_timestamp_sizes(("occurred_at",)), **_clob_sizes())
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
            # 表が無いか、後から足した列（#7232）が無い。
            if any(code in str(exc).upper() for code in ("ORA-00942", "ORA-00904")):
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

    def _select(
        self,
        cursor: Any,
        query: AuditLogQuery,
        suffix: str,
        extra: dict[str, int],
        sort: ListSort | None = None,
    ) -> Any:
        where, binds = _where(query)
        order_by = sort_order_by_sql(
            sort,
            {
                "occurred_at": "OCCURRED_AT",
                "duration": "JSON_VALUE(DETAIL_JSON, '$.duration_ms' RETURNING NUMBER)",
            },
            default="OCCURRED_AT DESC, LOG_ID DESC",
        )
        cursor.setinputsizes(
            **_timestamp_sizes(name for name in binds if name.startswith("occurred_"))
        )
        cursor.execute(
            f"SELECT {_SELECT_LIST} "  # nosec B608
            f"FROM {AUDIT_LOG_TABLE} WHERE {where} "
            f"ORDER BY {order_by}{suffix}",
            {**binds, **extra},
            fetch_lobs=False,  # 行ごとに CLOB を取りに行かない
        )
        return cursor

    @staticmethod
    def _entry(row: Sequence[Any]) -> AuditLogEntry:
        values = dict(zip(_COLUMNS, row, strict=False))
        values["detail"] = _json_object(row[len(_COLUMNS)])
        values["has_restricted"] = bool(row[len(_COLUMNS) + 1])
        values["occurred_at"] = values["occurred_at"].replace(tzinfo=UTC)
        for name in _MAX_BYTES:
            values[name] = values[name] or ""
        return AuditLogEntry(**values)

    def search(
        self, query: AuditLogQuery, *, limit: int, offset: int, sort: ListSort | None = None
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
                sort,
            )
            return [self._entry(row) for row in cursor.fetchall()], total

    def iterate(self, query: AuditLogQuery) -> Iterator[AuditLogEntry]:
        """条件に合う全件（CSV）。まとめて読まず、読み終わるまで接続を 1 本使う。"""
        with self._reading() as cursor:
            cursor.arraysize = 1000
            for row in self._select(cursor, query, "", {}):
                yield self._entry(row)

    def get(self, log_id: str) -> AuditLogEntry | None:
        with self._reading() as cursor:
            cursor.execute(
                f"SELECT {_SELECT_LIST}, RESTRICTED_JSON "  # nosec B608
                f"FROM {AUDIT_LOG_TABLE} WHERE LOG_ID = :log_id",
                {"log_id": log_id},
                fetch_lobs=False,
            )
            row = cursor.fetchone()
            if row is None:
                return None
            return replace(self._entry(row), restricted=_json_object(row[-1]))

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
