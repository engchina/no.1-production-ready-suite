"""質問テンプレートの 1 件・検索の条件・保存先（`PLATFORM_QUESTION_TEMPLATES`。3 製品で共有）。"""

from __future__ import annotations

import importlib
import threading
from collections.abc import Callable, Iterator, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any, Literal, Protocol, get_args

from pr_backend_core.api import ListSort, sort_order_by_sql, sort_rows
from pr_backend_core.name_order import natural_name_key
from pr_backend_core.oracle_name_order import name_order_by_sql, natural_name_order_sql
from pr_backend_core.text_match import contains_match, match_contains_sql, match_terms

from ..auth.errors import SecurityApiError

QUESTION_TEMPLATE_TABLE = "PLATFORM_QUESTION_TEMPLATES"
QUESTION_TEMPLATE_TABLES: tuple[str, ...] = (QUESTION_TEMPLATE_TABLE,)

QuestionTemplateKind = Literal["shared", "personal"]
QuestionTemplateProduct = Literal["agent", "rag", "nl2sql"]
PRODUCT_ORDER: tuple[QuestionTemplateProduct, ...] = get_args(QuestionTemplateProduct)
type ConnectionFactory = Callable[[], AbstractContextManager[Any]]

NAME_MAX_CHARS = 100
DESCRIPTION_MAX_CHARS = 300
# 3 製品の質問の上限（NL2SQL の SQL 生成は 4,000 字）に収まる長さ。
BODY_MAX_CHARS = 4000

# OWNER_USER_UUID が NULL の行は「共通」、値のある行はその利用者の「個人」。構成管理者・local の
# 利用者は PLATFORM_USERS に行が無いため外部キーにしない。日時は UTC。
QUESTION_TEMPLATE_DDL: tuple[str, ...] = (
    """
    CREATE TABLE PLATFORM_QUESTION_TEMPLATES (
        TEMPLATE_ID VARCHAR2(36) NOT NULL,
        OWNER_USER_UUID VARCHAR2(36),
        NAME VARCHAR2(100 CHAR) NOT NULL,
        DESCRIPTION VARCHAR2(300 CHAR),
        BODY CLOB NOT NULL,
        PRODUCTS VARCHAR2(64) NOT NULL,
        VERSION_NO NUMBER(19) DEFAULT 1 NOT NULL,
        CREATED_AT TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
        UPDATED_AT TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
        CONSTRAINT PK_PLATFORM_QUESTION_TEMPLATES PRIMARY KEY (TEMPLATE_ID)
    )
    """,
    "CREATE INDEX IX_PLATFORM_QUESTION_TPL_OWNER ON PLATFORM_QUESTION_TEMPLATES (OWNER_USER_UUID)",
)


@dataclass(frozen=True, slots=True)
class QuestionTemplate:
    template_id: str
    # None は「共通」。
    owner_user_uuid: str | None
    name: str
    description: str
    body: str
    products: tuple[QuestionTemplateProduct, ...]
    version: int = 1
    updated_at: datetime | None = None

    @property
    def kind(self) -> QuestionTemplateKind:
        return "shared" if self.owner_user_uuid is None else "personal"


@dataclass(frozen=True, slots=True)
class QuestionTemplateQuery:
    """一覧の条件。`owner_user_uuid` は、個人のテンプレートを見てよい持ち主（None は全員）。"""

    owner_user_uuid: str | None
    kind: QuestionTemplateKind | None = None
    product: QuestionTemplateProduct | None = None
    # 名前・説明の一部。空白で区切ると、すべての語に合う行だけ。
    keyword: str = ""

    def terms(self) -> list[str]:
        return match_terms(self.keyword)


class QuestionTemplateStore(Protocol):
    def search(
        self,
        query: QuestionTemplateQuery,
        *,
        limit: int | None = None,
        offset: int = 0,
        sort: ListSort | None = None,
    ) -> tuple[list[QuestionTemplate], int]: ...
    def get(self, template_id: str) -> QuestionTemplate | None: ...
    def create(self, template: QuestionTemplate) -> None: ...
    def update(self, template: QuestionTemplate, *, expected_version: int) -> bool: ...
    def delete(self, template_id: str, *, expected_version: int) -> bool: ...


class InMemoryQuestionTemplateStore:
    """DB を使わない構成（テスト）の保存先。"""

    def __init__(self) -> None:
        self._rows: dict[str, QuestionTemplate] = {}
        self._lock = threading.Lock()

    @staticmethod
    def _matches(row: QuestionTemplate, query: QuestionTemplateQuery) -> bool:
        return (
            (row.owner_user_uuid is None or query.owner_user_uuid in (None, row.owner_user_uuid))
            and query.kind in (None, row.kind)
            and (query.product is None or query.product in row.products)
            and all(contains_match(term, row.name, row.description) for term in query.terms())
        )

    def search(
        self,
        query: QuestionTemplateQuery,
        *,
        limit: int | None = None,
        offset: int = 0,
        sort: ListSort | None = None,
    ) -> tuple[list[QuestionTemplate], int]:
        with self._lock:
            rows = [row for row in self._rows.values() if self._matches(row, query)]
        rows = sort_rows(
            sorted(rows, key=lambda row: (natural_name_key(row.name), row.template_id)),
            sort,
            {
                "name": lambda row: natural_name_key(row.name),
                "kind": lambda row: row.kind,
                "updated_at": lambda row: row.updated_at,
            },
        )
        return rows[offset : None if limit is None else offset + limit], len(rows)

    def get(self, template_id: str) -> QuestionTemplate | None:
        with self._lock:
            return self._rows.get(template_id)

    def create(self, template: QuestionTemplate) -> None:
        with self._lock:
            self._rows[template.template_id] = replace(template, updated_at=datetime.now(UTC))

    def update(self, template: QuestionTemplate, *, expected_version: int) -> bool:
        with self._lock:
            current = self._rows.get(template.template_id)
            if current is None or current.version != expected_version:
                return False
            self._rows[template.template_id] = replace(
                template, version=expected_version + 1, updated_at=datetime.now(UTC)
            )
            return True

    def delete(self, template_id: str, *, expected_version: int) -> bool:
        with self._lock:
            current = self._rows.get(template_id)
            if current is None or current.version != expected_version:
                return False
            del self._rows[template_id]
            return True


_COLUMNS = "TEMPLATE_ID, OWNER_USER_UUID, NAME, DESCRIPTION, BODY, PRODUCTS, VERSION_NO, UPDATED_AT"


def _where(query: QuestionTemplateQuery) -> tuple[str, dict[str, Any]]:
    """WHERE 句と bind（値はすべて bind）。"""
    clauses: list[str] = ["1 = 1"]
    binds: dict[str, Any] = {}
    if query.owner_user_uuid is not None:
        clauses.append("(OWNER_USER_UUID IS NULL OR OWNER_USER_UUID = :owner_user_uuid)")
        binds["owner_user_uuid"] = query.owner_user_uuid
    if query.kind is not None:
        clauses.append(f"OWNER_USER_UUID IS {'' if query.kind == 'shared' else 'NOT '}NULL")
    if query.product is not None:
        clauses.append("INSTR(PRODUCTS, :product) > 0")
        binds["product"] = query.product
    for index, term in enumerate(query.terms()):
        bind = f"term{index}"
        clauses.append(
            f"({match_contains_sql('NAME', bind)} OR {match_contains_sql('DESCRIPTION', bind)})"
        )
        binds[bind] = term
    return " AND ".join(clauses), binds


def _template(row: Sequence[Any]) -> QuestionTemplate:
    stored = str(row[5]).split(",")
    return QuestionTemplate(
        template_id=row[0],
        owner_user_uuid=row[1],
        name=row[2],
        description=row[3] or "",
        body=row[4],
        products=tuple(product for product in PRODUCT_ORDER if product in stored),
        version=int(row[6]),
        updated_at=row[7].replace(tzinfo=UTC),
    )


class OracleQuestionTemplateStore:
    """`PLATFORM_QUESTION_TEMPLATES`。`connection_factory` は製品の接続 pool から借りる。"""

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
                "質問テンプレートを読み書きできません。データベースの状態を確認してください。",
                code="QUESTION_TEMPLATES_UNAVAILABLE",
                retryable=True,
            ) from exc

    def search(
        self,
        query: QuestionTemplateQuery,
        *,
        limit: int | None = None,
        offset: int = 0,
        sort: ListSort | None = None,
    ) -> tuple[list[QuestionTemplate], int]:
        where, binds = _where(query)
        order_by = sort_order_by_sql(
            sort,
            {
                "name": (natural_name_order_sql("NAME"), "NAME"),
                # 種類の値（personal / shared）の順。
                "kind": "CASE WHEN OWNER_USER_UUID IS NULL THEN 1 ELSE 0 END",
                "updated_at": "UPDATED_AT",
            },
            default=name_order_by_sql("NAME", "TEMPLATE_ID"),
        )
        page = ""
        page_binds: dict[str, int] = {}
        if limit is not None:
            page = " OFFSET :page_offset ROWS FETCH NEXT :page_limit ROWS ONLY"
            page_binds = {"page_offset": offset, "page_limit": limit}
        with self._cursor() as cursor:
            cursor.execute(
                f"SELECT COUNT(*) FROM {QUESTION_TEMPLATE_TABLE} WHERE {where}",  # nosec B608
                binds,
            )
            total = int(cursor.fetchone()[0])
            cursor.execute(
                f"SELECT {_COLUMNS} FROM {QUESTION_TEMPLATE_TABLE} WHERE {where} "  # nosec B608
                f"ORDER BY {order_by}{page}",
                {**binds, **page_binds},
                fetch_lobs=False,  # 行ごとに CLOB を取りに行かない
            )
            return [_template(row) for row in cursor.fetchall()], total

    def get(self, template_id: str) -> QuestionTemplate | None:
        with self._cursor() as cursor:
            cursor.execute(
                f"SELECT {_COLUMNS} FROM {QUESTION_TEMPLATE_TABLE} "  # nosec B608
                "WHERE TEMPLATE_ID = :template_id",
                {"template_id": template_id},
                fetch_lobs=False,
            )
            row = cursor.fetchone()
        return None if row is None else _template(row)

    @staticmethod
    def _content(cursor: Any, template: QuestionTemplate) -> dict[str, Any]:
        # 本文は 4,000 bytes を超えるので CLOB で渡す（共有 package は oracledb に直接依存しない）。
        cursor.setinputsizes(body=importlib.import_module("oracledb").DB_TYPE_CLOB)
        return {
            "template_id": template.template_id,
            "name": template.name,
            "description": template.description or None,
            "body": template.body,
            "products": ",".join(template.products),
        }

    def create(self, template: QuestionTemplate) -> None:
        with self._cursor(commit=True) as cursor:
            cursor.execute(
                f"INSERT INTO {QUESTION_TEMPLATE_TABLE} "  # nosec B608
                "(TEMPLATE_ID, OWNER_USER_UUID, NAME, DESCRIPTION, BODY, PRODUCTS) VALUES "
                "(:template_id, :owner_user_uuid, :name, :description, :body, :products)",
                {
                    **self._content(cursor, template),
                    "owner_user_uuid": template.owner_user_uuid,
                },
            )

    def update(self, template: QuestionTemplate, *, expected_version: int) -> bool:
        with self._cursor(commit=True) as cursor:
            cursor.execute(
                f"UPDATE {QUESTION_TEMPLATE_TABLE} SET NAME = :name, "  # nosec B608
                "DESCRIPTION = :description, BODY = :body, PRODUCTS = :products, "
                "VERSION_NO = VERSION_NO + 1, UPDATED_AT = SYS_EXTRACT_UTC(SYSTIMESTAMP) "
                "WHERE TEMPLATE_ID = :template_id AND VERSION_NO = :expected_version",
                {**self._content(cursor, template), "expected_version": expected_version},
            )
            return bool(cursor.rowcount)

    def delete(self, template_id: str, *, expected_version: int) -> bool:
        with self._cursor(commit=True) as cursor:
            cursor.execute(
                f"DELETE FROM {QUESTION_TEMPLATE_TABLE} "  # nosec B608
                "WHERE TEMPLATE_ID = :template_id AND VERSION_NO = :expected_version",
                {"template_id": template_id, "expected_version": expected_version},
            )
            return bool(cursor.rowcount)
