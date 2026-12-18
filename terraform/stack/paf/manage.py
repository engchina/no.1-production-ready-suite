"""PAF 専用ユーザー・プロファイル・所有台帳の確認・作成・削除。専用 VM
の初回起動で host.py が ADMIN で呼ぶ（D-6371）。
"""

from __future__ import annotations

import re
import time
from typing import TYPE_CHECKING, Literal, TypedDict

if TYPE_CHECKING:
    from oracledb import Connection


class DatabaseConfig(TypedDict):
    username: str
    suffix: str
    adb: str


def owned_names(cfg: DatabaseConfig) -> tuple[tuple[str, str], str, str]:
    username, suffix = cfg["username"], cfg["suffix"]
    if not re.fullmatch(r"[A-Z][A-Z0-9_$#]{0,29}", username) or not re.fullmatch(
        r"[A-F0-9]{20}", suffix
    ):
        raise ValueError("専用の DB ユーザー名を確認できません。")
    return (username, "AAI_RO_" + username), "PF_" + suffix, "PO_" + suffix


def database_action(
    db: Connection,
    cfg: DatabaseConfig,
    action: Literal["check", "create", "delete"],
    db_password: str | None,
    wait: bool = False,
) -> None:
    names, profile, registry = owned_names(cfg)
    c = db.cursor()
    c.execute("SELECT SYS_CONTEXT('USERENV','SESSION_USER') FROM DUAL")
    if c.fetchone()[0] != "ADMIN":
        raise ValueError("共有 ADB の ADMIN 資格情報が必要です。")
    c.execute("SELECT value FROM v$parameter WHERE name='max_string_size'")
    if action != "delete" and c.fetchone()[0].upper() != "EXTENDED":
        raise ValueError("PAF は MAX_STRING_SIZE=EXTENDED の ADB を必要とします。")
    if action == "check":
        c.execute(
            "SELECT privilege FROM session_privs WHERE privilege IN ('CREATE "
            "USER','DROP USER','CREATE PROFILE','DROP PROFILE')"
        )
        if len(c.fetchall()) != 4:
            raise ValueError("PAF 専用ユーザーとプロファイルを管理する権限が不足しています。")
        return
    c.execute("SELECT COUNT(*) FROM user_tables WHERE table_name=:n", n=registry)
    registered = c.fetchone()[0] == 1
    c.execute(
        "SELECT username, user_id, profile FROM dba_users WHERE username IN (:a,:b)",
        a=names[0],
        b=names[1],
    )
    actual = {name: (uid, assigned) for name, uid, assigned in c}
    c.execute("SELECT COUNT(*) FROM dba_profiles WHERE profile=:p", p=profile)
    profile_exists = bool(c.fetchone()[0])
    if not registered:
        if actual or profile_exists:
            raise ValueError("所有を確認できない同名の DB オブジェクトがあります。")
        if action == "delete":
            return
        # CTAS で台帳と対象 ADB の記録を同じ DDL にする。
        if not re.fullmatch(r"ocid1\.autonomousdatabase\.[A-Za-z0-9.-]+", cfg["adb"]):
            raise ValueError("ADB の OCID が正しくありません。")
        c.execute(f"""CREATE TABLE {registry} AS SELECT '{cfg["adb"]}' adb_id,
                   CAST(column_value AS VARCHAR2(128)) username, CAST(NULL AS NUMBER) user_id
                   FROM TABLE(sys.odcivarchar2list('{names[0]}','{names[1]}'))""")
    c.execute(f"SELECT adb_id,username,user_id FROM {registry}")
    rows = list(c)
    if len(rows) != 2 or {name for adb, name, uid in rows if adb == cfg["adb"]} != set(names):
        raise ValueError("所有台帳が対象 ADB と一致しません。")
    saved = {name: uid for adb, name, uid in rows}
    for name, (uid, assigned) in actual.items():
        # CREATE USER と USER_ID 登録の間で中断しても専用 profile は DDL と同時に設定される。
        if saved[name] not in (None, uid) or assigned != profile:
            raise ValueError("ユーザーの所有情報が変わっています。処理を中止しました。")
    if action == "delete":
        # CASCADE に伴う別スキーマの参照制約の削除を防ぐ。
        c.execute(
            """SELECT COUNT(*) FROM dba_constraints WHERE constraint_type='R'
                     AND r_owner IN (:a,:b) AND owner NOT IN (:a,:b)""",
            a=names[0],
            b=names[1],
        )
        if c.fetchone()[0]:
            raise ValueError("外部スキーマの参照制約があるため削除できません。")
        if wait:
            # 置換前の VM のセッションが切れるのを待つ。
            for _attempt in range(60):
                c.execute(
                    "SELECT COUNT(*) FROM gv$session WHERE username IN (:a,:b)",
                    a=names[0],
                    b=names[1],
                )
                if not c.fetchone()[0]:
                    break
                time.sleep(5)
            else:
                raise ValueError("専用ユーザーのセッションが残っています。終了後に再試行します。")
            # 待ちの間にユーザーや参照制約が変わり得るため、最新の台帳から検査し直す。
            return database_action(db, cfg, "delete", None)
        for name in reversed(names):
            if name in actual:
                c.execute(f"DROP USER {name} CASCADE")
        if profile_exists:
            c.execute(f"DROP PROFILE {profile}")
        c.execute(f"DROP TABLE {registry} PURGE")
        return
    if not db_password or any(ch in db_password for ch in ('"', "\r", "\n", "\0")):
        raise ValueError("専用 DB パスワードに利用できない文字が含まれています。")
    if not profile_exists:
        c.execute(
            f"CREATE PROFILE {profile} LIMIT PASSWORD_REUSE_MAX "
            "DEFAULT PASSWORD_LIFE_TIME UNLIMITED"
        )
    for name in names:
        if name not in actual:
            if saved[name] is not None:
                raise ValueError("記録済みユーザーがデータベースから削除されています。")
            c.execute(
                f'CREATE USER {name} IDENTIFIED BY "{db_password}" PROFILE {profile} ACCOUNT UNLOCK'
            )
            c.execute(
                f"UPDATE {registry} SET user_id=(SELECT user_id FROM dba_users "
                "WHERE username=:n) WHERE username=:n",
                n=name,
            )
            db.commit()
        elif saved[name] is None:
            c.execute(
                f"UPDATE {registry} SET user_id=:i WHERE username=:n",
                i=actual[name][0],
                n=name,
            )
            db.commit()
    user, companion = names
    c.execute(f"ALTER USER {user} DEFAULT TABLESPACE DATA QUOTA UNLIMITED ON DATA")
    c.execute(
        "GRANT CREATE SESSION, CREATE TABLE, CREATE SEQUENCE, CREATE TRIGGER, CREATE TYPE, "
        f"CREATE PROCEDURE, CREATE VIEW, CREATE SYNONYM, CREATE JOB, CTXAPP TO {user}"
    )
    for grant in (
        "READ, WRITE ON DIRECTORY DATA_PUMP_DIR",
        "SELECT ON SYS.V_$PARAMETER",
        "EXECUTE ON CTXSYS.CTX_DDL",
        "SELECT ON SYS.V_$SQL_PLAN",
        "EXECUTE ON SYS.DBMS_AQ",
        "EXECUTE ON SYS.DBMS_AQADM",
    ):
        c.execute(f"GRANT {grant} TO {user}")
    c.execute(f"GRANT CREATE SESSION TO {companion}")
