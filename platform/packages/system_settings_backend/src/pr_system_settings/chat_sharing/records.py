"""会話の共有の印と保存先（`PLATFORM_CHAT_SHARES`・`PLATFORM_CHAT_SHARE_USERS`。3 製品で共有）。

会話の写しは持たず、「どの分岐の、どの往復まで見せるか」だけを持つ（D-7303）。会話の削除・保存期間・
資料の権限の変更が、読んだ時点で効く。
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterator, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any, Protocol

from ..auth.errors import SecurityApiError

CHAT_SHARE_TABLE = "PLATFORM_CHAT_SHARES"
CHAT_SHARE_USERS_TABLE = "PLATFORM_CHAT_SHARE_USERS"
CHAT_SHARE_TABLES: tuple[str, ...] = (CHAT_SHARE_USERS_TABLE, CHAT_SHARE_TABLE)
# 1 つの会話を見せられる人数。
MAX_SHARED_USERS = 50
type ConnectionFactory = Callable[[], AbstractContextManager[Any]]

# 持ち主は構成管理者・local の利用者（PLATFORM_USERS に行が無い）のことがあるので外部キーにしない。
# 相手は登録済みのユーザーだけで、ユーザーを削除すると共有も消える。日時は UTC。
CHAT_SHARE_DDL: tuple[str, ...] = (
    """
    CREATE TABLE PLATFORM_CHAT_SHARES (
        PRODUCT VARCHAR2(16) NOT NULL,
        CONVERSATION_ID VARCHAR2(128) NOT NULL,
        OWNER_USER_UUID VARCHAR2(36) NOT NULL,
        TARGET_ID VARCHAR2(128) NOT NULL,
        TITLE VARCHAR2(400 CHAR) NOT NULL,
        LAST_TURN_ID VARCHAR2(128) NOT NULL,
        SHARED_AT TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
        CONSTRAINT PK_PLATFORM_CHAT_SHARES PRIMARY KEY (PRODUCT, CONVERSATION_ID)
    )
    """,
    """
    CREATE TABLE PLATFORM_CHAT_SHARE_USERS (
        PRODUCT VARCHAR2(16) NOT NULL,
        CONVERSATION_ID VARCHAR2(128) NOT NULL,
        USER_UUID VARCHAR2(36) NOT NULL,
        CREATED_AT TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
        CONSTRAINT PK_PLATFORM_CHAT_SHARE_USERS PRIMARY KEY (PRODUCT, CONVERSATION_ID, USER_UUID),
        CONSTRAINT FK_PLATFORM_CHAT_SHARE_USERS_S FOREIGN KEY (PRODUCT, CONVERSATION_ID)
            REFERENCES PLATFORM_CHAT_SHARES (PRODUCT, CONVERSATION_ID) ON DELETE CASCADE,
        CONSTRAINT FK_PLATFORM_CHAT_SHARE_USERS_U FOREIGN KEY (USER_UUID)
            REFERENCES PLATFORM_USERS (USER_UUID) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IX_PLATFORM_CHAT_SHARE_USERS_U ON PLATFORM_CHAT_SHARE_USERS (USER_UUID, PRODUCT)",
)


@dataclass(frozen=True, slots=True)
class ChatShare:
    """1 つの会話の共有。`last_turn_id` は見せる分岐の最後の往復（根からここまでを見せる）。"""

    conversation_id: str
    owner_user_uuid: str
    # 会話が使う対象（検索・回答プロファイル / 業務プロファイル / 業務 Agent）。
    target_id: str
    # 共有した時点の会話の名前。後の改名は「共有を更新」まで見せない。
    title: str
    last_turn_id: str
    shared_at: datetime | None = None


class ChatShareLimitExceeded(ValueError):
    """`MAX_SHARED_USERS` を超える。"""


class ChatShareStore(Protocol):
    """1 つの製品の共有。"""

    def get(self, conversation_id: str) -> ChatShare | None: ...
    def user_uuids(self, conversation_id: str) -> list[str]: ...
    def add(self, share: ChatShare, user_uuids: Sequence[str]) -> None:
        """人を足す。今の共有があれば範囲は変えない。上限を超えれば `ChatShareLimitExceeded`。"""

    def refresh(self, share: ChatShare) -> bool: ...
    def remove(self, conversation_id: str, user_uuid: str) -> bool:
        """1 人の共有を取り消す。最後の 1 人なら共有そのものを消す。"""

    def delete(self, conversation_id: str) -> None: ...
    def shared_with(self, user_uuid: str, conversation_id: str) -> ChatShare | None: ...
    def received(self, user_uuid: str, since: datetime | None) -> list[ChatShare]: ...


def _checked_total(current: Sequence[str], added: Sequence[str]) -> list[str]:
    new = [item for item in dict.fromkeys(added) if item not in current]
    if len(current) + len(new) > MAX_SHARED_USERS:
        raise ChatShareLimitExceeded
    return new


class InMemoryChatShareStore:
    """DB を使わない構成（テスト）の保存先。"""

    def __init__(self) -> None:
        self._shares: dict[str, ChatShare] = {}
        self._users: dict[str, list[str]] = {}
        self._lock = threading.Lock()

    def get(self, conversation_id: str) -> ChatShare | None:
        with self._lock:
            return self._shares.get(conversation_id)

    def user_uuids(self, conversation_id: str) -> list[str]:
        with self._lock:
            return list(self._users.get(conversation_id, ()))

    def add(self, share: ChatShare, user_uuids: Sequence[str]) -> None:
        with self._lock:
            users = self._users.get(share.conversation_id, [])
            new = _checked_total(users, user_uuids)
            self._shares.setdefault(
                share.conversation_id, replace(share, shared_at=datetime.now(UTC))
            )
            self._users[share.conversation_id] = [*users, *new]

    def refresh(self, share: ChatShare) -> bool:
        with self._lock:
            if share.conversation_id not in self._shares:
                return False
            self._shares[share.conversation_id] = replace(share, shared_at=datetime.now(UTC))
            return True

    def remove(self, conversation_id: str, user_uuid: str) -> bool:
        with self._lock:
            users = self._users.get(conversation_id, [])
            if user_uuid not in users:
                return False
            users.remove(user_uuid)
            if not users:
                self._shares.pop(conversation_id, None)
                self._users.pop(conversation_id, None)
            return True

    def delete(self, conversation_id: str) -> None:
        with self._lock:
            self._shares.pop(conversation_id, None)
            self._users.pop(conversation_id, None)

    def shared_with(self, user_uuid: str, conversation_id: str) -> ChatShare | None:
        with self._lock:
            shared = user_uuid in self._users.get(conversation_id, ())
            return self._shares.get(conversation_id) if shared else None

    def received(self, user_uuid: str, since: datetime | None) -> list[ChatShare]:
        with self._lock:
            rows = [
                share
                for conversation_id, share in self._shares.items()
                if user_uuid in self._users.get(conversation_id, ())
            ]
        rows = [row for row in rows if since is None or (row.shared_at and row.shared_at >= since)]
        rows.sort(key=lambda row: (row.shared_at, row.conversation_id), reverse=True)
        return rows


_COLUMNS = "S.CONVERSATION_ID, S.OWNER_USER_UUID, S.TARGET_ID, S.TITLE, S.LAST_TURN_ID, S.SHARED_AT"
_KEY = "PRODUCT = :product AND CONVERSATION_ID = :conversation_id"
_RECEIVED_FROM = (
    f"FROM {CHAT_SHARE_USERS_TABLE} U JOIN {CHAT_SHARE_TABLE} S "
    "ON S.PRODUCT = U.PRODUCT AND S.CONVERSATION_ID = U.CONVERSATION_ID "
    "WHERE U.USER_UUID = :user_uuid AND U.PRODUCT = :product"
)


def _share(row: Sequence[Any]) -> ChatShare:
    return ChatShare(
        conversation_id=row[0],
        owner_user_uuid=row[1],
        target_id=row[2],
        title=row[3],
        last_turn_id=row[4],
        shared_at=row[5].replace(tzinfo=UTC),
    )


class OracleChatShareStore:
    """`PLATFORM_CHAT_SHARES` の、1 つの製品の行。"""

    def __init__(self, connection_factory: ConnectionFactory, product: str) -> None:
        self._connection_factory = connection_factory
        self._product = product

    @contextmanager
    def _cursor(self, *, commit: bool = False) -> Iterator[Any]:
        try:
            with self._connection_factory() as connection, connection.cursor() as cursor:
                try:
                    yield cursor
                    if commit:
                        connection.commit()
                except Exception:
                    # 会話の行のロックを、接続を返す前に外す。
                    connection.rollback()
                    raise
        except (SecurityApiError, ChatShareLimitExceeded):
            raise
        except Exception as exc:
            code = str(exc).upper()
            if "ORA-00942" in code:
                raise SecurityApiError(
                    409,
                    "共通のシステムテーブルを初期化してください。",
                    code="SECURITY_SCHEMA_MIGRATION_REQUIRED",
                ) from exc
            # 相手の登録が、選んだ後に削除された（外部キー）。
            if "ORA-02291" in code:
                raise SecurityApiError(
                    409,
                    "選んだ相手が見つかりません。もう一度選んでください。",
                    code="CHAT_SHARE_USER_UNAVAILABLE",
                ) from exc
            raise SecurityApiError(
                503,
                "会話の共有を読み書きできません。データベースの状態を確認してください。",
                code="CHAT_SHARES_UNAVAILABLE",
                retryable=True,
            ) from exc

    def _binds(self, conversation_id: str, **values: Any) -> dict[str, Any]:
        return {"product": self._product, "conversation_id": conversation_id, **values}

    def get(self, conversation_id: str) -> ChatShare | None:
        with self._cursor() as cursor:
            cursor.execute(
                f"SELECT {_COLUMNS} FROM {CHAT_SHARE_TABLE} S WHERE {_KEY}",  # nosec B608
                self._binds(conversation_id),
            )
            row = cursor.fetchone()
        return None if row is None else _share(row)

    def _users(self, cursor: Any, conversation_id: str) -> list[str]:
        cursor.execute(
            f"SELECT USER_UUID FROM {CHAT_SHARE_USERS_TABLE} "  # nosec B608
            f"WHERE {_KEY} ORDER BY CREATED_AT, USER_UUID",
            self._binds(conversation_id),
        )
        return [str(row[0]) for row in cursor.fetchall()]

    def user_uuids(self, conversation_id: str) -> list[str]:
        with self._cursor() as cursor:
            return self._users(cursor, conversation_id)

    def _lock(self, cursor: Any, conversation_id: str) -> bool:
        """この会話の共有の変更を直列にする（人数の上限は、並行の追加でも守る）。"""
        cursor.execute(
            f"SELECT 1 FROM {CHAT_SHARE_TABLE} WHERE {_KEY} FOR UPDATE",  # nosec B608
            self._binds(conversation_id),
        )
        return cursor.fetchone() is not None

    def _create_and_lock(self, cursor: Any, share: ChatShare) -> None:
        # 作成と行のロックの間に、並行の取り消しが行を消すことがある。
        for _ in range(3):
            cursor.execute(
                f"BEGIN INSERT INTO {CHAT_SHARE_TABLE} "  # nosec B608
                "(PRODUCT, CONVERSATION_ID, OWNER_USER_UUID, TARGET_ID, TITLE, LAST_TURN_ID) "
                "VALUES (:product, :conversation_id, :owner_user_uuid, :target_id, :title, "
                ":last_turn_id); EXCEPTION WHEN DUP_VAL_ON_INDEX THEN NULL; END;",
                self._binds(
                    share.conversation_id,
                    owner_user_uuid=share.owner_user_uuid,
                    target_id=share.target_id,
                    title=share.title,
                    last_turn_id=share.last_turn_id,
                ),
            )
            if self._lock(cursor, share.conversation_id):
                return
        raise RuntimeError("chat share row was removed concurrently")

    @staticmethod
    def _lock_users(cursor: Any, user_uuids: Sequence[str]) -> None:
        """相手の行を、会話の行より先に取る（ユーザーの削除と同じ順。逆だと互いに待ち合う。#7379）。"""
        binds = {f"u{index}": item for index, item in enumerate(sorted(set(user_uuids)))}
        if binds:
            names = ", ".join(f":{name}" for name in binds)
            cursor.execute(
                f"SELECT USER_UUID FROM PLATFORM_USERS WHERE USER_UUID IN ({names}) "  # nosec B608
                "ORDER BY USER_UUID FOR UPDATE",
                binds,
            )
            cursor.fetchall()

    def add(self, share: ChatShare, user_uuids: Sequence[str]) -> None:
        _checked_total([], user_uuids)
        with self._cursor(commit=True) as cursor:
            self._lock_users(cursor, user_uuids)
            self._create_and_lock(cursor, share)
            current = self._users(cursor, share.conversation_id)
            new = _checked_total(current, user_uuids)
            if not current:
                # 相手のユーザーが全員削除された後に残った、古い範囲を使わない。
                self._set_range(cursor, share)
            if new:
                cursor.executemany(
                    f"INSERT INTO {CHAT_SHARE_USERS_TABLE} "  # nosec B608
                    "(PRODUCT, CONVERSATION_ID, USER_UUID) "
                    "VALUES (:product, :conversation_id, :user_uuid)",
                    [self._binds(share.conversation_id, user_uuid=item) for item in new],
                )

    def _set_range(self, cursor: Any, share: ChatShare) -> bool:
        cursor.execute(
            f"UPDATE {CHAT_SHARE_TABLE} SET TITLE = :title, "  # nosec B608
            "LAST_TURN_ID = :last_turn_id, SHARED_AT = SYS_EXTRACT_UTC(SYSTIMESTAMP) "
            f"WHERE {_KEY}",
            self._binds(share.conversation_id, title=share.title, last_turn_id=share.last_turn_id),
        )
        return bool(cursor.rowcount)

    def refresh(self, share: ChatShare) -> bool:
        with self._cursor(commit=True) as cursor:
            return self._set_range(cursor, share)

    def remove(self, conversation_id: str, user_uuid: str) -> bool:
        with self._cursor(commit=True) as cursor:
            self._lock(cursor, conversation_id)
            cursor.execute(
                f"DELETE FROM {CHAT_SHARE_USERS_TABLE} "  # nosec B608
                f"WHERE {_KEY} AND USER_UUID = :user_uuid",
                self._binds(conversation_id, user_uuid=user_uuid),
            )
            removed = bool(cursor.rowcount)
            if removed and not self._users(cursor, conversation_id):
                self._delete(cursor, conversation_id)
            return removed

    def _delete(self, cursor: Any, conversation_id: str) -> None:
        cursor.execute(
            f"DELETE FROM {CHAT_SHARE_TABLE} WHERE {_KEY}",  # nosec B608
            self._binds(conversation_id),
        )

    def delete(self, conversation_id: str) -> None:
        with self._cursor(commit=True) as cursor:
            self._delete(cursor, conversation_id)

    def shared_with(self, user_uuid: str, conversation_id: str) -> ChatShare | None:
        with self._cursor() as cursor:
            cursor.execute(
                f"SELECT {_COLUMNS} {_RECEIVED_FROM} "  # nosec B608
                "AND U.CONVERSATION_ID = :conversation_id",
                self._binds(conversation_id, user_uuid=user_uuid),
            )
            row = cursor.fetchone()
        return None if row is None else _share(row)

    def received(self, user_uuid: str, since: datetime | None) -> list[ChatShare]:
        binds: dict[str, Any] = {"product": self._product, "user_uuid": user_uuid}
        condition = ""
        if since is not None:
            condition = " AND S.SHARED_AT >= :since"
            binds["since"] = since.astimezone(UTC).replace(tzinfo=None)
        with self._cursor() as cursor:
            cursor.execute(
                f"SELECT {_COLUMNS} {_RECEIVED_FROM}{condition} "  # nosec B608
                "ORDER BY S.SHARED_AT DESC, S.CONVERSATION_ID DESC",
                binds,
            )
            return [_share(row) for row in cursor.fetchall()]
