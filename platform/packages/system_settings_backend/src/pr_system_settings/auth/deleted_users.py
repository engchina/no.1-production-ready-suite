"""削除した利用者の名前（`PLATFORM_DELETED_USERS`。#7684。D-7684）。

利用者を削除しても、実行履歴などの記録は UUID のまま残る。だれの記録かを後から追えるように、
削除と同じ transaction で UUID・ログイン ID・表示名・削除した日時だけを残す。監査ログと同じ
保存期間（`PLATFORM_AUDIT_LOG_RETENTION_DAYS`）を過ぎた行は、監査ログと一緒に 1 日 1 回消す。

認証には使わない（この表の利用者はログインできず、選択欄・共有の相手にも出さない）。
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final

from .domain import CONFIGURED_SYSTEM_ADMIN_USER_UUID, LOCAL_DEBUG_USER_UUID, UserIdentity

DELETED_USERS_TABLE: Final = "PLATFORM_DELETED_USERS"

# 既に削除した利用者を、監査ログから戻す（D-7684）。名前は、削除の記録の対象
# 「表示名（ログイン ID）」から、無ければ本人の最後の記録から取る。監査ログに名前の無い人は
# 戻せない。
# この表を知らない版が動いている間（更新の途中）に削除した人も戻すため、migration のたびに流す。
# 同時に流れて同じ行を先に入れられたとき（ORA-00001）は、相手が同じ内容を入れているので読み飛ばす。
# ponytail: 監査ログを全件読む。更新に時間がかかるほど増えたら、OPERATION と USER_UUID に
# 索引を足す。
RESTORE_DELETED_USERS_SQL: Final = rf"""
    INSERT INTO PLATFORM_DELETED_USERS (USER_UUID, LOGIN_USER_ID, DISPLAY_NAME, DELETED_AT)
    SELECT PERSON, LOGIN_ID, PERSON_NAME, RECORDED_AT
      FROM (
        SELECT PERSON, LOGIN_ID, PERSON_NAME, RECORDED_AT,
               ROW_NUMBER() OVER (
                   PARTITION BY PERSON ORDER BY IS_DELETION DESC, RECORDED_AT DESC
               ) AS RN
          FROM (
            SELECT TARGET_ID AS PERSON,
                   REGEXP_REPLACE(
                       TARGET_NAME, '^(.*)（([A-Za-z0-9._-]+)）$', '\2', 1, 1, 'n'
                   ) AS LOGIN_ID,
                   REGEXP_REPLACE(
                       TARGET_NAME, '^(.*)（([A-Za-z0-9._-]+)）$', '\1', 1, 1, 'n'
                   ) AS PERSON_NAME,
                   OCCURRED_AT AS RECORDED_AT,
                   1 AS IS_DELETION
              FROM PLATFORM_AUDIT_LOGS
             WHERE RESULT = 'success'
               AND (OPERATION = 'ユーザーを削除' OR OPERATION LIKE '無効化から % 日後の自動削除')
               AND REGEXP_LIKE(TARGET_NAME, '^(.+)（([A-Za-z0-9._-]+)）$', 'n')
            UNION ALL
            SELECT USER_UUID, LOGIN_USER_ID, USER_NAME, OCCURRED_AT, 0
              FROM PLATFORM_AUDIT_LOGS
             WHERE USER_UUID IS NOT NULL AND LOGIN_USER_ID IS NOT NULL AND USER_NAME IS NOT NULL
          )
         WHERE LENGTHB(PERSON) <= 36
           AND PERSON NOT IN ('{CONFIGURED_SYSTEM_ADMIN_USER_UUID}', '{LOCAL_DEBUG_USER_UUID}')
      ) people
     WHERE RN = 1
       AND NOT EXISTS (SELECT 1 FROM PLATFORM_USERS u WHERE u.USER_UUID = people.PERSON)
       AND NOT EXISTS (SELECT 1 FROM PLATFORM_DELETED_USERS d WHERE d.USER_UUID = people.PERSON)
"""  # nosec B608 - 展開するのは固定の UUID の定数だけ

# 列の幅は監査ログの利用者の列に合わせる（戻す名前が入り切る）。DELETED_AT は UTC。
DELETED_USERS_DDL: tuple[str, ...] = (
    """
    CREATE TABLE PLATFORM_DELETED_USERS (
        USER_UUID VARCHAR2(36) NOT NULL,
        LOGIN_USER_ID VARCHAR2(256) NOT NULL,
        DISPLAY_NAME VARCHAR2(2000) NOT NULL,
        DELETED_AT TIMESTAMP(6) NOT NULL,
        CONSTRAINT PK_PLATFORM_DELETED_USERS PRIMARY KEY (USER_UUID)
    )
    """,
    "CREATE INDEX IX_PLATFORM_DELETED_USERS_AT ON PLATFORM_DELETED_USERS (DELETED_AT)",
    RESTORE_DELETED_USERS_SQL,
)

KEEP_DELETED_USER_SQL: Final = """
    INSERT INTO PLATFORM_DELETED_USERS (USER_UUID, LOGIN_USER_ID, DISPLAY_NAME, DELETED_AT)
    SELECT USER_UUID, LOGIN_USER_ID, DISPLAY_NAME, SYS_EXTRACT_UTC(SYSTIMESTAMP)
      FROM PLATFORM_USERS
     WHERE USER_UUID = :user_uuid
"""


@dataclass(frozen=True, slots=True)
class DeletedUser:
    user_uuid: str
    login_user_id: str
    display_name: str
    deleted_at: datetime


@dataclass(frozen=True, slots=True)
class LoginOwner:
    """あるログイン ID を使っている利用者。`created_at` が None なら、登録した日時が分からない。"""

    identity: UserIdentity
    created_at: datetime | None = None


def as_utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def deleted_user(row: Any) -> DeletedUser:
    return DeletedUser(str(row[0]), str(row[1]), str(row[2]), as_utc(row[3]))


def shown_name(display_name: str, login_user_id: str) -> str:
    return (display_name or "").strip() or login_user_id


def deleted_user_name(user: DeletedUser) -> str:
    """画面に出す削除済みの利用者の名前。"""
    return f"{shown_name(user.display_name, user.login_user_id)}（削除済み）"


def name_at(at: datetime | None, current: LoginOwner | None, deleted: Sequence[DeletedUser]) -> str:
    """`at` の時点でログイン ID を使っていた利用者の名前（分からなければ空）。

    ログイン ID は削除の後に別の人が使えるので、日時で見分ける。`deleted` は同じログイン ID を
    使っていた人で、順は問わない。
    """
    left = sorted(deleted, key=lambda user: user.deleted_at)
    if at is not None:
        owner = next((user for user in left if user.deleted_at >= as_utc(at)), None)
        if owner is not None:
            return deleted_user_name(owner)
    if current is not None and (
        at is None or current.created_at is None or as_utc(current.created_at) <= as_utc(at)
    ):
        return shown_name(current.identity.display_name, current.identity.login_user_id)
    # 監査ログから戻した人は、削除の日時の代わりに最後の記録の日時を持つことがある。
    return deleted_user_name(left[-1]) if left else ""
