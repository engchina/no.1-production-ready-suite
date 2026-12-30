"""実行履歴の一覧の 1 行・検索の条件・保存先（`PLATFORM_RUN_HISTORY`。3 製品で共有。#7353）。

持つのは一覧の列と、製品・元の実行の ID だけ。詳細の中身は各製品の記録が正本。書くのは、チャット
（Agent の Run）・RAG 検索・Wiki 検索・Graph 検索・SQL 生成。Agent が MCP で呼んだ RAG / NL2SQL の
実行は行を作らず、チャットの詳細の「処理の経過」に出す。
"""

from __future__ import annotations

import importlib
import threading
from collections.abc import Callable, Iterator, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any, Literal, Protocol, get_args

from pr_backend_core.api import ListSort, sort_order_by_sql, sort_rows
from pr_backend_core.text_match import contains_match, match_contains_sql, match_key

from ..auth.errors import SecurityApiError
from ..auth.visibility import RunExecutorFilter

RUN_HISTORY_TABLE = "PLATFORM_RUN_HISTORY"
RUN_HISTORY_TABLES: tuple[str, ...] = (RUN_HISTORY_TABLE,)

RunProduct = Literal["agent", "rag", "nl2sql"]
RunKind = Literal[
    "chat",
    "rag_search",
    "wiki_search",
    "graph_search",
    "sql_generation",
    "automation",
    "mcp",
    "evaluation",
]
RunStatus = Literal["queued", "running", "waiting", "succeeded", "blocked", "failed", "cancelled"]
type ConnectionFactory = Callable[[], AbstractContextManager[Any]]

# 一覧に返す質問の文字数（全文は詳細で読む）。
QUESTION_PREVIEW_CHARS = 300
_TARGET_NAME_CHARS = 400
_MODELS_CHARS = 1000


def _check(values: object) -> str:
    return ", ".join(f"'{value}'" for value in get_args(values))


# 日時は UTC。利用者を消しても、実行の記録は残す（外部キーを付けない）。
RUN_HISTORY_DDL: tuple[str, ...] = (
    f"""
    CREATE TABLE PLATFORM_RUN_HISTORY (
        PRODUCT VARCHAR2(16) NOT NULL,
        RUN_ID VARCHAR2(128) NOT NULL,
        KIND VARCHAR2(16) NOT NULL,
        STATUS VARCHAR2(16) NOT NULL,
        QUESTION CLOB,
        TARGET_NAME VARCHAR2(400 CHAR),
        MODELS VARCHAR2(1000 CHAR),
        TOTAL_TOKENS NUMBER(19),
        USAGE_MEASUREMENT VARCHAR2(16),
        EXECUTOR_USER_UUID VARCHAR2(256),
        OWNER_USER_UUID VARCHAR2(256),
        CONVERSATION_DELETED NUMBER(1) DEFAULT 0 NOT NULL,
        STARTED_AT TIMESTAMP(6) NOT NULL,
        ELAPSED_MS NUMBER(19),
        CONSTRAINT PK_PLATFORM_RUN_HISTORY PRIMARY KEY (PRODUCT, RUN_ID),
        CONSTRAINT CK_PLATFORM_RUN_HISTORY_PRODUCT CHECK (PRODUCT IN ({_check(RunProduct)})),
        CONSTRAINT CK_PLATFORM_RUN_HISTORY_KIND CHECK (KIND IN ({_check(RunKind)})),
        CONSTRAINT CK_PLATFORM_RUN_HISTORY_STATUS CHECK (STATUS IN ({_check(RunStatus)})),
        CONSTRAINT CK_PLATFORM_RUN_HISTORY_DELETED CHECK (CONVERSATION_DELETED IN (0, 1))
    )
    """,
    "CREATE INDEX IX_PLATFORM_RUN_HISTORY_START ON PLATFORM_RUN_HISTORY (STARTED_AT)",
    "CREATE INDEX IX_PLATFORM_RUN_HISTORY_EXEC "
    "ON PLATFORM_RUN_HISTORY (EXECUTOR_USER_UUID, STARTED_AT)",
    "CREATE INDEX IX_PLATFORM_RUN_HISTORY_OWNER "
    "ON PLATFORM_RUN_HISTORY (OWNER_USER_UUID, STARTED_AT)",
)


@dataclass(frozen=True, slots=True)
class RunRecord:
    """実行 1 回。同じ (product, run_id) は上書きする。"""

    product: RunProduct
    run_id: str
    kind: RunKind
    status: RunStatus
    # None は、安全チェックで止めたため保存しない質問。
    question: str | None
    started_at: datetime
    target_name: str = ""
    models: tuple[str, ...] = ()
    total_tokens: int | None = None
    # `complete` / `partial` / `unmeasured`（製品の記録の値）。記録が無ければ None。
    usage_measurement: str | None = None
    executor_user_uuid: str | None = None
    # 会話の持ち主。会話の無い実行は None。
    owner_user_uuid: str | None = None
    # 利用者が会話を消した実行。残した記録は system_admin だけが見る（D-7300）。
    conversation_deleted: bool = False
    elapsed_ms: int | None = None


@dataclass(frozen=True, slots=True)
class RunHistoryQuery:
    """一覧の条件。`viewer_user_uuid` は見ている利用者、`all_users` は system_admin。"""

    viewer_user_uuid: str
    all_users: bool
    keyword: str = ""
    status: RunStatus | None = None
    # `not_evaluation` は品質評価以外（画面の既定）。
    kind: RunKind | Literal["not_evaluation"] | None = None
    since: datetime | None = None
    executor: RunExecutorFilter = "all"

    def terms(self) -> list[str]:
        return self.keyword.split()


@dataclass(frozen=True, slots=True)
class RunHistoryResult:
    items: list[RunRecord]
    total: int
    # 絞り込みを掛けない、見える範囲の件数。種類が品質評価を含まないときは、品質評価を除く。
    unfiltered_total: int
    evaluation_total: int
    # ほかの人が実行した行が見えるか（「実行者」の列と絞り込みを出す）。
    others_visible: bool


class RunHistoryStore(Protocol):
    def upsert(self, records: Sequence[RunRecord], *, known_only: bool = False) -> None: ...
    def delete(self, product: RunProduct, run_ids: Sequence[str]) -> None: ...
    def search(
        self, query: RunHistoryQuery, *, limit: int, offset: int, sort: ListSort | None = None
    ) -> RunHistoryResult: ...


def _result(
    query: RunHistoryQuery,
    items: list[RunRecord],
    *,
    total: int,
    visible: int,
    evaluation: int,
    others: int,
) -> RunHistoryResult:
    includes_evaluation = query.kind in (None, "evaluation")
    return RunHistoryResult(
        items=items,
        total=total,
        unfiltered_total=visible if includes_evaluation else visible - evaluation,
        evaluation_total=evaluation,
        others_visible=query.all_users or others > 0,
    )


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


class InMemoryRunHistoryStore:
    """DB を使わない構成（テスト）の保存先。"""

    def __init__(self) -> None:
        self._rows: dict[tuple[str, str], RunRecord] = {}
        self._lock = threading.Lock()

    def upsert(self, records: Sequence[RunRecord], *, known_only: bool = False) -> None:
        with self._lock:
            first = min((row.started_at for row in self._rows.values()), default=None)
            for record in records:
                key = (record.product, record.run_id)
                row = replace(record, started_at=_utc(record.started_at))
                known = key in self._rows or (first is not None and row.started_at >= first)
                if known or not known_only:
                    self._rows[key] = row

    def delete(self, product: RunProduct, run_ids: Sequence[str]) -> None:
        with self._lock:
            for run_id in run_ids:
                self._rows.pop((product, run_id), None)

    @staticmethod
    def _visible(row: RunRecord, query: RunHistoryQuery) -> bool:
        return query.all_users or (
            query.viewer_user_uuid in (row.executor_user_uuid, row.owner_user_uuid)
            and not row.conversation_deleted
        )

    @staticmethod
    def _matches(row: RunRecord, query: RunHistoryQuery) -> bool:
        mine = row.executor_user_uuid == query.viewer_user_uuid
        return (
            query.status in (None, row.status)
            and (
                query.kind in (None, row.kind)
                or (query.kind == "not_evaluation" and row.kind != "evaluation")
            )
            and (query.since is None or row.started_at >= _utc(query.since))
            and (query.executor == "all" or mine == (query.executor == "mine"))
            and all(
                contains_match(term, row.question, row.target_name) or term == row.run_id
                for term in query.terms()
            )
        )

    def search(
        self, query: RunHistoryQuery, *, limit: int, offset: int, sort: ListSort | None = None
    ) -> RunHistoryResult:
        with self._lock:
            visible = [row for row in self._rows.values() if self._visible(row, query)]
        rows = sort_rows(
            sorted(
                (row for row in visible if self._matches(row, query)),
                key=lambda row: (row.started_at, row.run_id),
                reverse=True,
            ),
            sort,
            {"started_at": lambda row: row.started_at, "elapsed_ms": lambda row: row.elapsed_ms},
        )
        return _result(
            query,
            [
                replace(row, question=row.question and row.question[:QUESTION_PREVIEW_CHARS])
                for row in rows[offset : offset + limit]
            ],
            total=len(rows),
            visible=len(visible),
            evaluation=sum(row.kind == "evaluation" for row in visible),
            others=sum(row.executor_user_uuid != query.viewer_user_uuid for row in visible),
        )


_COLUMNS = (
    "PRODUCT",
    "RUN_ID",
    "KIND",
    "STATUS",
    "QUESTION",
    "TARGET_NAME",
    "MODELS",
    "TOTAL_TOKENS",
    "USAGE_MEASUREMENT",
    "EXECUTOR_USER_UUID",
    "OWNER_USER_UUID",
    "CONVERSATION_DELETED",
    "STARTED_AT",
    "ELAPSED_MS",
)
_UPDATED = [column for column in _COLUMNS if column not in ("PRODUCT", "RUN_ID")]


def _merge_sql(*, known_only: bool = False) -> str:
    # 切り替えより前の実行を入れない（この表の最初の行より前の実行は、行があるときだけ上書きする）。
    insert_only_after_first_row = (
        " WHERE :started_at >= (SELECT MIN(STARTED_AT) FROM PLATFORM_RUN_HISTORY)"
        if known_only
        else ""
    )
    return (
        f"MERGE INTO {RUN_HISTORY_TABLE} target "  # nosec B608
        "USING (SELECT :product AS PRODUCT, :run_id AS RUN_ID FROM DUAL) source "
        "ON (target.PRODUCT = source.PRODUCT AND target.RUN_ID = source.RUN_ID) "
        "WHEN MATCHED THEN UPDATE SET "
        + ", ".join(f"target.{column} = :{column.lower()}" for column in _UPDATED)
        + f" WHEN NOT MATCHED THEN INSERT ({', '.join(_COLUMNS)}) VALUES ("
        + ", ".join(f":{column.lower()}" for column in _COLUMNS)
        + f"){insert_only_after_first_row}"
    )


# 製品が、自分の記録と同じ transaction で書くときに使う（bind は `run_binds`、`question` は CLOB）。
RUN_HISTORY_MERGE_SQL = _merge_sql()


def run_binds(record: RunRecord) -> dict[str, Any]:
    models = ""
    for model in dict.fromkeys(record.models):
        joined = f"{models},{model}" if models else model
        if len(joined) > _MODELS_CHARS:
            break
        models = joined
    return {
        "product": record.product,
        "run_id": record.run_id,
        "kind": record.kind,
        "status": record.status,
        "question": record.question or None,
        "target_name": record.target_name[:_TARGET_NAME_CHARS] or None,
        "models": models or None,
        "total_tokens": record.total_tokens,
        "usage_measurement": record.usage_measurement,
        "executor_user_uuid": record.executor_user_uuid or None,
        "owner_user_uuid": record.owner_user_uuid or None,
        "conversation_deleted": int(record.conversation_deleted),
        "started_at": _utc(record.started_at).replace(tzinfo=None),
        "elapsed_ms": record.elapsed_ms,
    }


# 表記の違いは質問の先頭だけで無視する（SQL の式が 4,000 バイトまでのため。`text_match`）。
# それより後ろは、大文字と小文字の違いだけを無視して探す。
_QUESTION_HEAD_SQL = "DBMS_LOB.SUBSTR(QUESTION, 1300, 1)"


def _like(value: str) -> str:
    for char in ("\\", "%", "_"):
        value = value.replace(char, "\\" + char)
    return f"%{value}%"


def _scope(query: RunHistoryQuery) -> tuple[str, dict[str, Any]]:
    """見える範囲（`auth.visibility.can_access_run` と同じ）。値はすべて bind。"""
    if query.all_users:
        return "1 = 1", {}
    return (
        "(EXECUTOR_USER_UUID = :viewer OR OWNER_USER_UUID = :viewer) AND CONVERSATION_DELETED = 0",
        {"viewer": query.viewer_user_uuid},
    )


def _filters(query: RunHistoryQuery) -> tuple[str, dict[str, Any]]:
    scope, binds = _scope(query)
    clauses = [scope]
    if query.status is not None:
        clauses.append("STATUS = :status")
        binds["status"] = query.status
    if query.kind == "not_evaluation":
        clauses.append("KIND <> 'evaluation'")
    elif query.kind is not None:
        clauses.append("KIND = :kind")
        binds["kind"] = query.kind
    if query.since is not None:
        clauses.append("STARTED_AT >= :since")
        binds["since"] = _utc(query.since).replace(tzinfo=None)
    if query.executor != "all":
        clauses.append(
            "EXECUTOR_USER_UUID = :viewer"
            if query.executor == "mine"
            else "(EXECUTOR_USER_UUID <> :viewer OR EXECUTOR_USER_UUID IS NULL)"
        )
        binds["viewer"] = query.viewer_user_uuid
    for index, term in enumerate(query.terms()):
        clauses.append(
            f"({match_contains_sql(_QUESTION_HEAD_SQL, f'term{index}')}"
            f" OR {match_contains_sql('TARGET_NAME', f'term{index}')}"
            f" OR UPPER(QUESTION) LIKE UPPER(:written{index}) ESCAPE '\\'"
            f" OR RUN_ID = :run_id{index})"
        )
        binds[f"term{index}"] = match_key(term)
        binds[f"written{index}"] = _like(term)
        binds[f"run_id{index}"] = term
    return " AND ".join(clauses), binds


def _record(row: Sequence[Any]) -> RunRecord:
    return RunRecord(
        product=row[0],
        run_id=row[1],
        kind=row[2],
        status=row[3],
        question=row[4],
        target_name=row[5] or "",
        models=tuple(row[6].split(",")) if row[6] else (),
        total_tokens=None if row[7] is None else int(row[7]),
        usage_measurement=row[8],
        executor_user_uuid=row[9],
        owner_user_uuid=row[10],
        conversation_deleted=bool(row[11]),
        started_at=row[12].replace(tzinfo=UTC),
        elapsed_ms=None if row[13] is None else int(row[13]),
    )


class OracleRunHistoryStore:
    """`PLATFORM_RUN_HISTORY`。`connection_factory` は製品の接続 pool から借りる。"""

    def __init__(self, connection_factory: ConnectionFactory) -> None:
        self._connection_factory = connection_factory

    @contextmanager
    def _cursor(self, *, commit: bool = False) -> Iterator[Any]:
        try:
            with self._connection_factory() as connection, connection.cursor() as cursor:
                yield cursor
                if commit:
                    connection.commit()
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
                "実行履歴を読み書きできません。データベースの状態を確認してください。",
                code="RUN_HISTORY_UNAVAILABLE",
                retryable=True,
            ) from exc

    def upsert(self, records: Sequence[RunRecord], *, known_only: bool = False) -> None:
        """実行を書く。`known_only` は、この表の最初の行より前の実行を足さない。"""
        if not records:
            return
        with self._cursor(commit=True) as cursor:
            # 共有 package は oracledb に直接依存しない。null だけの列は型を推測できない。
            db = importlib.import_module("oracledb")
            cursor.setinputsizes(
                question=db.DB_TYPE_CLOB,
                total_tokens=db.DB_TYPE_NUMBER,
                elapsed_ms=db.DB_TYPE_NUMBER,
                started_at=db.DB_TYPE_TIMESTAMP,
            )
            cursor.executemany(
                _merge_sql(known_only=known_only), [run_binds(record) for record in records]
            )

    def delete(self, product: RunProduct, run_ids: Sequence[str]) -> None:
        """製品が自分の記録を消したときに、一覧からも消す。"""
        if not run_ids:
            return
        with self._cursor(commit=True) as cursor:
            cursor.executemany(
                f"DELETE FROM {RUN_HISTORY_TABLE} "  # nosec B608
                "WHERE PRODUCT = :product AND RUN_ID = :run_id",
                [{"product": product, "run_id": run_id} for run_id in run_ids],
            )

    def search(
        self, query: RunHistoryQuery, *, limit: int, offset: int, sort: ListSort | None = None
    ) -> RunHistoryResult:
        scope, scope_binds = _scope(query)
        where, binds = _filters(query)
        order_by = sort_order_by_sql(
            sort,
            {"started_at": "STARTED_AT", "elapsed_ms": "ELAPSED_MS"},
            default="STARTED_AT DESC, RUN_ID DESC",
        )
        # 質問の全文は運ばず、一覧に出す長さだけを読む。
        columns = ", ".join(
            f"DBMS_LOB.SUBSTR(QUESTION, {QUESTION_PREVIEW_CHARS}, 1)"
            if column == "QUESTION"
            else column
            for column in _COLUMNS
        )
        with self._cursor() as cursor:
            cursor.execute(
                "SELECT COUNT(*), COUNT(CASE WHEN KIND = 'evaluation' THEN 1 END), "  # nosec B608
                "COUNT(CASE WHEN EXECUTOR_USER_UUID = :viewer THEN NULL ELSE 1 END) "
                f"FROM {RUN_HISTORY_TABLE} WHERE {scope}",
                {**scope_binds, "viewer": query.viewer_user_uuid},
            )
            visible, evaluation, others = (int(value) for value in cursor.fetchone())
            cursor.execute(
                f"SELECT COUNT(*) FROM {RUN_HISTORY_TABLE} WHERE {where}",  # nosec B608
                binds,
            )
            total = int(cursor.fetchone()[0])
            cursor.execute(
                f"SELECT {columns} FROM {RUN_HISTORY_TABLE} WHERE {where} "  # nosec B608
                f"ORDER BY {order_by} "
                "OFFSET :page_offset ROWS FETCH NEXT :page_limit ROWS ONLY",
                {**binds, "page_offset": offset, "page_limit": limit},
                fetch_lobs=False,
            )
            items = [_record(row) for row in cursor.fetchall()]
        return _result(
            query, items, total=total, visible=visible, evaluation=evaluation, others=others
        )
