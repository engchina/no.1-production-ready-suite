"""利用者ごとの回答の書き方の 1 人分と保存先（`PLATFORM_ANSWER_STYLES`。#7304。D-7354）。

本人が書いた文を、RAG がチャットの質問に書く回答だけに使う。利用者の登録と一緒に作り、どの製品で
利用者を消しても一緒に消す。
"""

from __future__ import annotations

import importlib
import logging
import threading
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any, Protocol

from ..auth.errors import SecurityApiError

logger = logging.getLogger(__name__)

ANSWER_STYLE_TABLE = "PLATFORM_ANSWER_STYLES"
ANSWER_STYLE_TABLES: tuple[str, ...] = (ANSWER_STYLE_TABLE,)

type ConnectionFactory = Callable[[], AbstractContextManager[Any]]

# 構成管理者・local の利用者は PLATFORM_USERS に行が無いため外部キーにせず、利用者の削除
# （`OracleAuthStore.delete_user`）が同じ transaction で消す。日時は UTC。
# EDITED・COLLECT_FROM・READ_AT・ATTEMPTED_AT は、質問から自動で更新していたときの列
# （#7354 でやめた）。既にある表と形をそろえるために残し、読まない。COLLECT_FROM は NOT NULL
# なので、行を作る時刻を入れる。
ANSWER_STYLE_DDL: tuple[str, ...] = (
    """
    CREATE TABLE PLATFORM_ANSWER_STYLES (
        USER_UUID VARCHAR2(36) NOT NULL,
        ENABLED NUMBER(1) DEFAULT 0 NOT NULL,
        PROFILE_TEXT VARCHAR2(500 CHAR),
        EDITED NUMBER(1) DEFAULT 0 NOT NULL,
        COLLECT_FROM TIMESTAMP(6) NOT NULL,
        READ_AT TIMESTAMP(6),
        ATTEMPTED_AT TIMESTAMP(6),
        PROFILE_UPDATED_AT TIMESTAMP(6),
        VERSION_NO NUMBER(19) DEFAULT 1 NOT NULL,
        CONSTRAINT PK_PLATFORM_ANSWER_STYLES PRIMARY KEY (USER_UUID),
        CONSTRAINT CK_PLATFORM_ANSWER_STYLES_ON CHECK (ENABLED IN (0, 1)),
        CONSTRAINT CK_PLATFORM_ANSWER_STYLES_EDIT CHECK (EDITED IN (0, 1))
    )
    """,
)


@dataclass(frozen=True, slots=True)
class AnswerStyle:
    """1 人分。行が無い利用者は、この既定（オフ・空・`version=0`）と同じに扱う。"""

    enabled: bool = False
    text: str = ""
    updated_at: datetime | None = None
    version: int = 0


class AnswerStyleStore(Protocol):
    def get(self, user_uuid: str) -> AnswerStyle: ...
    def active_text(self, user_uuid: str) -> str: ...
    def set_enabled(self, user_uuid: str, enabled: bool, now: datetime) -> None: ...
    def save_text(
        self, user_uuid: str, text: str, *, expected_version: int, now: datetime
    ) -> bool: ...
    def clear(self, user_uuid: str) -> None: ...
    def delete(self, user_uuid: str) -> None: ...


class InMemoryAnswerStyleStore:
    """DB を使わない構成（テスト）の保存先。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._rows: dict[str, AnswerStyle] = {}

    def get(self, user_uuid: str) -> AnswerStyle:
        with self._lock:
            return self._rows.get(user_uuid, AnswerStyle())

    def active_text(self, user_uuid: str) -> str:
        style = self.get(user_uuid)
        return style.text if style.enabled else ""

    def _change(self, user_uuid: str, **changes: Any) -> None:
        row = self._rows[user_uuid]
        self._rows[user_uuid] = replace(row, version=row.version + 1, **changes)

    def set_enabled(self, user_uuid: str, enabled: bool, now: datetime) -> None:
        with self._lock:
            row = self._rows.get(user_uuid)
            if row is None:
                self._rows[user_uuid] = AnswerStyle(enabled=enabled, version=1)
            elif row.enabled != enabled:
                self._change(user_uuid, enabled=enabled)

    def save_text(self, user_uuid: str, text: str, *, expected_version: int, now: datetime) -> bool:
        with self._lock:
            row = self._rows.get(user_uuid)
            if row is None or row.version != expected_version:
                return False
            self._change(user_uuid, text=text, updated_at=now)
            return True

    def clear(self, user_uuid: str) -> None:
        with self._lock:
            if user_uuid in self._rows:
                self._change(user_uuid, text="", updated_at=None)

    def delete(self, user_uuid: str) -> None:
        with self._lock:
            self._rows.pop(user_uuid, None)


def _utc(value: datetime | None) -> datetime | None:
    return None if value is None else value.replace(tzinfo=UTC)


def _naive(value: datetime) -> datetime:
    """UTC の時刻の列（TIMESTAMP）へ渡す形。"""
    return value.astimezone(UTC).replace(tzinfo=None)


class OracleAnswerStyleStore:
    """`PLATFORM_ANSWER_STYLES`。`connection_factory` は製品の接続 pool から借りる。"""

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
                "回答の書き方を読み書きできません。データベースの状態を確認してください。",
                code="ANSWER_STYLE_UNAVAILABLE",
                retryable=True,
            ) from exc

    @staticmethod
    def _execute(cursor: Any, sql: str, binds: dict[str, Any]) -> bool:
        # driver の既定は小数秒を落とす。
        times = [name for name, value in binds.items() if isinstance(value, datetime)]
        if times:
            timestamp = importlib.import_module("oracledb").DB_TYPE_TIMESTAMP
            cursor.setinputsizes(**dict.fromkeys(times, timestamp))
        cursor.execute(sql, binds)
        return bool(cursor.rowcount)

    def _write(self, sql: str, binds: dict[str, Any]) -> bool:
        with self._cursor(commit=True) as cursor:
            return self._execute(cursor, sql, binds)

    def get(self, user_uuid: str) -> AnswerStyle:
        with self._cursor() as cursor:
            cursor.execute(
                "SELECT ENABLED, PROFILE_TEXT, PROFILE_UPDATED_AT, VERSION_NO "
                "FROM PLATFORM_ANSWER_STYLES WHERE USER_UUID = :user_uuid",
                {"user_uuid": user_uuid},
            )
            row = cursor.fetchone()
        if row is None:
            return AnswerStyle()
        return AnswerStyle(
            enabled=bool(row[0]),
            text=row[1] or "",
            updated_at=_utc(row[2]),
            version=int(row[3]),
        )

    def active_text(self, user_uuid: str) -> str:
        with self._cursor() as cursor:
            cursor.execute(
                "SELECT PROFILE_TEXT FROM PLATFORM_ANSWER_STYLES "
                "WHERE USER_UUID = :user_uuid AND ENABLED = 1",
                {"user_uuid": user_uuid},
            )
            row = cursor.fetchone()
        return (row[0] or "") if row else ""

    def set_enabled(self, user_uuid: str, enabled: bool, now: datetime) -> None:
        self._write(
            """MERGE INTO PLATFORM_ANSWER_STYLES target
            USING (SELECT :user_uuid AS USER_UUID FROM DUAL) source
               ON (target.USER_UUID = source.USER_UUID)
            WHEN MATCHED THEN UPDATE SET ENABLED = :enabled,
              VERSION_NO = VERSION_NO + 1
              WHERE target.ENABLED <> :enabled
            WHEN NOT MATCHED THEN INSERT (USER_UUID, ENABLED, COLLECT_FROM)
              VALUES (:user_uuid, :enabled, :now)""",
            {"user_uuid": user_uuid, "enabled": int(enabled), "now": _naive(now)},
        )

    def save_text(self, user_uuid: str, text: str, *, expected_version: int, now: datetime) -> bool:
        return self._write(
            "UPDATE PLATFORM_ANSWER_STYLES SET PROFILE_TEXT = :text, "
            "PROFILE_UPDATED_AT = :now, VERSION_NO = VERSION_NO + 1 "
            "WHERE USER_UUID = :user_uuid AND VERSION_NO = :expected_version",
            {
                "user_uuid": user_uuid,
                "text": text,
                "expected_version": expected_version,
                "now": _naive(now),
            },
        )

    def clear(self, user_uuid: str) -> None:
        self._write(
            "UPDATE PLATFORM_ANSWER_STYLES SET PROFILE_TEXT = NULL, PROFILE_UPDATED_AT = NULL, "
            "VERSION_NO = VERSION_NO + 1 WHERE USER_UUID = :user_uuid",
            {"user_uuid": user_uuid},
        )

    def delete(self, user_uuid: str) -> None:
        self._write(
            "DELETE FROM PLATFORM_ANSWER_STYLES WHERE USER_UUID = :user_uuid",
            {"user_uuid": user_uuid},
        )


class AnswerStyleProvider:
    """回答の生成に渡すプロファイル。機能・本人のどちらかがオフ・空・読めないときは空の文字列。

    `enabled` は機能を使うか（D-7354）。使う製品（RAG）が自分の設定の値を渡す。
    """

    def __init__(self, store: AnswerStyleStore, *, enabled: bool = False) -> None:
        self.store = store
        self.enabled = enabled

    def current(self, user_uuid: str) -> str:
        if not self.enabled or not user_uuid:
            return ""
        try:
            return self.store.active_text(user_uuid)
        except Exception as exc:  # 書き方は補助。読めなくても回答は返す
            logger.warning("answer_style_load_failed", extra={"error_type": type(exc).__name__})
            return ""
