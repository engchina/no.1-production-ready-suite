"""利用者ごとの回答の書き方の 1 人分と保存先（`PLATFORM_ANSWER_STYLES`。#7304。D-7304）。

使うのは RAG のチャットだけ。利用者の登録と一緒に作り、どの製品で利用者を消しても一緒に消す。
"""

from __future__ import annotations

import importlib
import logging
import threading
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

from ..auth.errors import SecurityApiError

logger = logging.getLogger(__name__)

ANSWER_STYLE_TABLE = "PLATFORM_ANSWER_STYLES"
ANSWER_STYLE_SETTINGS_TABLE = "PLATFORM_ANSWER_STYLE_SETTINGS"
ANSWER_STYLE_TABLES: tuple[str, ...] = (ANSWER_STYLE_TABLE, ANSWER_STYLE_SETTINGS_TABLE)
# 自動の更新は、試して失敗した回も含めて 1 人につき 1 日 1 回まで。
UPDATE_INTERVAL = timedelta(days=1)

type ConnectionFactory = Callable[[], AbstractContextManager[Any]]

# 構成管理者・local の利用者は PLATFORM_USERS に行が無いため外部キーにせず、利用者の削除
# （`OracleAuthStore.delete_user`）が同じ transaction で消す。日時は UTC。質問の文は保存しない。
# - COLLECT_FROM: この時刻より後の質問だけを材料にする（オンにした・消した時刻）。
# - READ_AT: 材料に使った最後の質問の時刻。
# - ATTEMPTED_AT: 自動の更新を最後に始めた時刻（1 日 1 回・同時に 1 つだけ、の判定に使う）。
ANSWER_STYLE_DDL: tuple[str, ...] = (
    """
    CREATE TABLE PLATFORM_ANSWER_STYLE_SETTINGS (
        ID NUMBER(1) DEFAULT 1 NOT NULL,
        ENABLED NUMBER(1) DEFAULT 0 NOT NULL,
        UPDATED_AT TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
        CONSTRAINT PK_PLATFORM_ANSWER_STYLE_SET PRIMARY KEY (ID),
        CONSTRAINT CK_PLATFORM_ANSWER_STYLE_SET_ID CHECK (ID = 1),
        CONSTRAINT CK_PLATFORM_ANSWER_STYLE_SET_ON CHECK (ENABLED IN (0, 1))
    )
    """,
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
    # 本人が直した（「自動に戻す」まで自動の更新を止める）。
    edited: bool = False
    collect_from: datetime | None = None
    read_at: datetime | None = None
    attempted_at: datetime | None = None
    updated_at: datetime | None = None
    version: int = 0

    def can_auto_update(self, now: datetime) -> bool:
        return (
            self.enabled
            and not self.edited
            and (self.attempted_at is None or self.attempted_at <= now - UPDATE_INTERVAL)
        )

    def questions_after(self) -> datetime:
        """まだ材料にしていない質問の始まり（この時刻より後）。"""
        values = [value for value in (self.collect_from, self.read_at) if value]
        return max(values, default=datetime.max.replace(tzinfo=UTC))


class AnswerStyleStore(Protocol):
    def feature_enabled(self) -> bool: ...
    def set_feature_enabled(self, enabled: bool, now: datetime) -> None: ...
    def get(self, user_uuid: str) -> AnswerStyle: ...
    def active_text(self, user_uuid: str) -> str: ...
    def set_enabled(self, user_uuid: str, enabled: bool, now: datetime) -> None: ...
    def save_edited(
        self, user_uuid: str, text: str, *, expected_version: int, now: datetime
    ) -> bool: ...
    def resume_auto(self, user_uuid: str) -> None: ...
    def clear(self, user_uuid: str, now: datetime) -> None: ...
    def delete(self, user_uuid: str) -> None: ...
    def claim_update(self, user_uuid: str, now: datetime) -> AnswerStyle | None: ...
    def finish_update(
        self,
        user_uuid: str,
        text: str,
        *,
        read_at: datetime,
        expected_version: int,
        now: datetime,
    ) -> bool: ...


class InMemoryAnswerStyleStore:
    """DB を使わない構成（テスト）の保存先。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._feature = False
        self._rows: dict[str, AnswerStyle] = {}

    def feature_enabled(self) -> bool:
        return self._feature

    def set_feature_enabled(self, enabled: bool, now: datetime) -> None:
        with self._lock:
            if enabled and not self._feature:
                self._rows = {
                    user: replace(row, collect_from=now) if row.enabled else row
                    for user, row in self._rows.items()
                }
            self._feature = enabled

    def get(self, user_uuid: str) -> AnswerStyle:
        with self._lock:
            return self._rows.get(user_uuid, AnswerStyle())

    def active_text(self, user_uuid: str) -> str:
        style = self.get(user_uuid)
        return style.text if self._feature and style.enabled else ""

    def _change(self, user_uuid: str, **changes: Any) -> None:
        row = self._rows[user_uuid]
        self._rows[user_uuid] = replace(row, version=row.version + 1, **changes)

    def set_enabled(self, user_uuid: str, enabled: bool, now: datetime) -> None:
        with self._lock:
            row = self._rows.get(user_uuid)
            if row is None:
                self._rows[user_uuid] = AnswerStyle(enabled=enabled, collect_from=now, version=1)
            elif row.enabled != enabled:
                self._change(
                    user_uuid, enabled=enabled, collect_from=now if enabled else row.collect_from
                )

    def save_edited(
        self, user_uuid: str, text: str, *, expected_version: int, now: datetime
    ) -> bool:
        with self._lock:
            row = self._rows.get(user_uuid)
            if row is None or row.version != expected_version:
                return False
            self._change(user_uuid, text=text, edited=True, updated_at=now)
            return True

    def resume_auto(self, user_uuid: str) -> None:
        with self._lock:
            if user_uuid in self._rows:
                self._change(user_uuid, edited=False)

    def clear(self, user_uuid: str, now: datetime) -> None:
        with self._lock:
            if user_uuid in self._rows:
                self._change(
                    user_uuid,
                    text="",
                    edited=False,
                    collect_from=now,
                    read_at=None,
                    updated_at=None,
                )

    def delete(self, user_uuid: str) -> None:
        with self._lock:
            self._rows.pop(user_uuid, None)

    def claim_update(self, user_uuid: str, now: datetime) -> AnswerStyle | None:
        with self._lock:
            row = self._rows.get(user_uuid)
            if not self._feature or row is None or not row.can_auto_update(now):
                return None
            self._rows[user_uuid] = replace(row, attempted_at=now)
            return self._rows[user_uuid]

    def finish_update(
        self,
        user_uuid: str,
        text: str,
        *,
        read_at: datetime,
        expected_version: int,
        now: datetime,
    ) -> bool:
        with self._lock:
            row = self._rows.get(user_uuid)
            if not self._feature or row is None or not row.enabled or row.edited:
                return False
            if row.version != expected_version:
                return False
            self._change(user_uuid, text=text, read_at=read_at, updated_at=now)
            return True


def _utc(value: datetime | None) -> datetime | None:
    return None if value is None else value.replace(tzinfo=UTC)


def _naive(value: datetime) -> datetime:
    """UTC の時刻の列（TIMESTAMP）へ渡す形。"""
    return value.astimezone(UTC).replace(tzinfo=None)


_COLUMNS = (
    "ENABLED, PROFILE_TEXT, EDITED, COLLECT_FROM, READ_AT, ATTEMPTED_AT, "
    "PROFILE_UPDATED_AT, VERSION_NO"
)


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
        # driver の既定は小数秒を落とし、オンにする直前の質問まで材料に入りうる。
        times = [name for name, value in binds.items() if isinstance(value, datetime)]
        if times:
            timestamp = importlib.import_module("oracledb").DB_TYPE_TIMESTAMP
            cursor.setinputsizes(**dict.fromkeys(times, timestamp))
        cursor.execute(sql, binds)
        return bool(cursor.rowcount)

    def _write(self, sql: str, binds: dict[str, Any]) -> bool:
        with self._cursor(commit=True) as cursor:
            return self._execute(cursor, sql, binds)

    def feature_enabled(self) -> bool:
        with self._cursor() as cursor:
            cursor.execute("SELECT ENABLED FROM PLATFORM_ANSWER_STYLE_SETTINGS WHERE ID = 1")
            row = cursor.fetchone()
        return bool(row and row[0])

    def set_feature_enabled(self, enabled: bool, now: datetime) -> None:
        with self._cursor(commit=True) as cursor:
            changed = self._execute(
                cursor,
                """MERGE INTO PLATFORM_ANSWER_STYLE_SETTINGS target
                USING (SELECT 1 AS ID FROM DUAL) source ON (target.ID = source.ID)
                WHEN MATCHED THEN UPDATE SET ENABLED = :enabled,
                  UPDATED_AT = SYS_EXTRACT_UTC(SYSTIMESTAMP)
                  WHERE target.ENABLED <> :enabled
                WHEN NOT MATCHED THEN INSERT (ID, ENABLED) VALUES (1, :enabled)""",
                {"enabled": int(enabled)},
            )
            if enabled and changed:
                # オフの間の質問を材料にしない。版は変えない（本人が編集中の内容を競合にしない）。
                self._execute(
                    cursor,
                    "UPDATE PLATFORM_ANSWER_STYLES SET COLLECT_FROM = :now WHERE ENABLED = 1",
                    {"now": _naive(now)},
                )

    def get(self, user_uuid: str) -> AnswerStyle:
        with self._cursor() as cursor:
            cursor.execute(
                f"SELECT {_COLUMNS} FROM {ANSWER_STYLE_TABLE} "  # nosec B608
                "WHERE USER_UUID = :user_uuid",
                {"user_uuid": user_uuid},
            )
            row = cursor.fetchone()
        if row is None:
            return AnswerStyle()
        return AnswerStyle(
            enabled=bool(row[0]),
            text=row[1] or "",
            edited=bool(row[2]),
            collect_from=_utc(row[3]),
            read_at=_utc(row[4]),
            attempted_at=_utc(row[5]),
            updated_at=_utc(row[6]),
            version=int(row[7]),
        )

    def active_text(self, user_uuid: str) -> str:
        with self._cursor() as cursor:
            cursor.execute(
                "SELECT p.PROFILE_TEXT FROM PLATFORM_ANSWER_STYLES p "
                "JOIN PLATFORM_ANSWER_STYLE_SETTINGS s ON s.ID = 1 AND s.ENABLED = 1 "
                "WHERE p.USER_UUID = :user_uuid AND p.ENABLED = 1",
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
              COLLECT_FROM = CASE WHEN :enabled = 1 THEN :now ELSE COLLECT_FROM END,
              VERSION_NO = VERSION_NO + 1
              WHERE target.ENABLED <> :enabled
            WHEN NOT MATCHED THEN INSERT (USER_UUID, ENABLED, COLLECT_FROM)
              VALUES (:user_uuid, :enabled, :now)""",
            {"user_uuid": user_uuid, "enabled": int(enabled), "now": _naive(now)},
        )

    def save_edited(
        self, user_uuid: str, text: str, *, expected_version: int, now: datetime
    ) -> bool:
        return self._write(
            "UPDATE PLATFORM_ANSWER_STYLES SET PROFILE_TEXT = :text, EDITED = 1, "
            "PROFILE_UPDATED_AT = :now, VERSION_NO = VERSION_NO + 1 "
            "WHERE USER_UUID = :user_uuid AND VERSION_NO = :expected_version",
            {
                "user_uuid": user_uuid,
                "text": text,
                "expected_version": expected_version,
                "now": _naive(now),
            },
        )

    def resume_auto(self, user_uuid: str) -> None:
        self._write(
            "UPDATE PLATFORM_ANSWER_STYLES SET EDITED = 0, VERSION_NO = VERSION_NO + 1 "
            "WHERE USER_UUID = :user_uuid",
            {"user_uuid": user_uuid},
        )

    def clear(self, user_uuid: str, now: datetime) -> None:
        self._write(
            "UPDATE PLATFORM_ANSWER_STYLES SET PROFILE_TEXT = NULL, EDITED = 0, "
            "COLLECT_FROM = :now, READ_AT = NULL, PROFILE_UPDATED_AT = NULL, "
            "VERSION_NO = VERSION_NO + 1 WHERE USER_UUID = :user_uuid",
            {"user_uuid": user_uuid, "now": _naive(now)},
        )

    def delete(self, user_uuid: str) -> None:
        self._write(
            "DELETE FROM PLATFORM_ANSWER_STYLES WHERE USER_UUID = :user_uuid",
            {"user_uuid": user_uuid},
        )

    def claim_update(self, user_uuid: str, now: datetime) -> AnswerStyle | None:
        # 条件つきの UPDATE を 1 回だけ通す。ほかの worker は行の lock の後に 0 行になる。
        claimed = self._write(
            "UPDATE PLATFORM_ANSWER_STYLES SET ATTEMPTED_AT = :now "
            "WHERE USER_UUID = :user_uuid AND ENABLED = 1 AND EDITED = 0 "
            "AND (ATTEMPTED_AT IS NULL OR ATTEMPTED_AT <= :attempted_before) "
            "AND EXISTS (SELECT 1 FROM PLATFORM_ANSWER_STYLE_SETTINGS "
            "WHERE ID = 1 AND ENABLED = 1)",
            {
                "user_uuid": user_uuid,
                "now": _naive(now),
                "attempted_before": _naive(now - UPDATE_INTERVAL),
            },
        )
        return self.get(user_uuid) if claimed else None

    def finish_update(
        self,
        user_uuid: str,
        text: str,
        *,
        read_at: datetime,
        expected_version: int,
        now: datetime,
    ) -> bool:
        # `claim_update` の後・版を読む前に本人が直すと、版は合う。直した内容は EDITED で守る。
        return self._write(
            "UPDATE PLATFORM_ANSWER_STYLES SET PROFILE_TEXT = :text, READ_AT = :read_at, "
            "PROFILE_UPDATED_AT = :now, VERSION_NO = VERSION_NO + 1 "
            "WHERE USER_UUID = :user_uuid AND VERSION_NO = :expected_version "
            "AND ENABLED = 1 AND EDITED = 0 "
            "AND EXISTS (SELECT 1 FROM PLATFORM_ANSWER_STYLE_SETTINGS "
            "WHERE ID = 1 AND ENABLED = 1)",
            {
                "user_uuid": user_uuid,
                "text": text or None,
                "read_at": _naive(read_at),
                "expected_version": expected_version,
                "now": _naive(now),
            },
        )


class AnswerStyleProvider:
    """回答の生成に渡すプロファイル。機能・本人のどちらかがオフ・空・読めないときは空の文字列。"""

    def __init__(self, store: AnswerStyleStore) -> None:
        self.store = store

    def current(self, user_uuid: str) -> str:
        try:
            return self.store.active_text(user_uuid) if user_uuid else ""
        except Exception as exc:  # 書き方は補助。読めなくても回答は返す
            logger.warning("answer_style_load_failed", extra={"error_type": type(exc).__name__})
            return ""
