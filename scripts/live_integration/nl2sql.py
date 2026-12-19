"""明示実行。合成表を対象に Select AI の生成と別スキーマの読み取り権限を確認する。"""

from __future__ import annotations

import json
import logging
import os
import re
from contextlib import ExitStack
from importlib import import_module
from typing import Any
from uuid import uuid4


def check_sql(sql: str, owner: str, table: str) -> None:
    # 想定した列の単純集計だけを許可する。別オブジェクト、関数の追加や複文は実行しない。
    pattern = (
        r'SELECT\s+SUM\s*\(\s*(?:AMOUNT|"AMOUNT")\s*\)'
        r'(?:\s+(?:AS\s+)?(?:TOTAL|"TOTAL"))?\s+FROM\s+'
        rf'(?:{owner}|"{owner}")\s*\.\s*(?:{table}|"{table}")'
    )
    if not re.fullmatch(pattern, sql.strip(), re.IGNORECASE | re.ASCII):
        raise ValueError


def denied(reader: Any, sql: str, error: type[Exception]) -> None:
    try:
        reader.execute_select(sql, 1, admin_control_plane=True)
    except error as exc:
        if "ORA-00942" in str(exc) or "ORA-01031" in str(exc):
            return
        raise
    raise RuntimeError


def run() -> None:
    module = import_module("app.features.nl2sql.oracle_adapter")
    settings = import_module("app.settings").get_settings()
    adapter = module.OracleNl2SqlAdapter(settings)
    owner = settings.oracle_user.upper()
    user = settings.oracle_deepsec_data_user.upper()
    if (
        owner == user
        or not all(re.fullmatch("[A-Z][A-Z0-9_]*", n) for n in (owner, user))
        or not settings.oracle_deepsec_data_user_password
        or not settings.nl2sql_select_ai_credential_name
    ):
        raise ValueError
    # 単発接続で別スキーマの DB 権限を検査する。アプリの actor 権限とは分ける。
    reader = module.OracleNl2SqlAdapter(
        settings.model_copy(
            update={
                "oracle_user": user,
                "oracle_password": settings.oracle_deepsec_data_user_password,
            }
        )
    )
    with reader.connection() as conn, conn.cursor() as cur:
        cur.execute("SELECT USER FROM DUAL")
        if cur.fetchone()[0] == owner:
            raise ValueError
    table = "T" + uuid4().hex[:22].upper()
    profile = "P" + uuid4().hex[:22].upper()
    target = f"{owner}.{table}"
    with adapter.connection() as conn, conn.cursor() as cur, ExitStack() as cleanup:
        cur.execute("SELECT USER FROM DUAL")
        if cur.fetchone()[0] != owner:
            raise ValueError
        cur.execute(f"CREATE TABLE {table} (AMOUNT NUMBER NOT NULL)")
        cleanup.callback(cur.execute, f"DROP TABLE {table} PURGE")
        cur.executemany(f"INSERT INTO {table} (AMOUNT) VALUES (:1)", [(17,), (25,)])
        conn.commit()
        denied(reader, f"SELECT SUM(AMOUNT) FROM {target}", module.OracleAdapterError)
        print("別スキーマ・固定 SQL の拒否 OK", flush=True)
        attrs = adapter._select_ai_profile_attributes(
            allowed_tables=[target], row_limit=None, description=""
        )
        # 既存の同名 profile を置換しない。作成が成功した場合だけ削除する。
        cur.execute(
            "BEGIN DBMS_CLOUD_AI.CREATE_PROFILE(profile_name => :p, attributes => :a); END;",
            {"p": profile, "a": json.dumps(attrs)},
        )
        cleanup.callback(
            cur.execute,
            "BEGIN DBMS_CLOUD_AI.DROP_PROFILE(profile_name => :p); END;",
            {"p": profile},
        )
        conn.commit()
        print("合成表の Select AI 設定 OK", flush=True)
        sql = adapter.generate_select_ai_sql(
            profile_name=profile,
            question=(
                f"{target} の全行の AMOUNT の合計を TOTAL として求めてください。"
                "FROM にはスキーマ名を含め、表の別名は不要です。"
            ),
            call_timeout_seconds=90,
        )
        print("Select AI の SQL 生成 OK", flush=True)
        check_sql(sql, owner, table)
        result = adapter.execute_select(sql, 1, admin_control_plane=True)
        if len(result.rows) != 1 or list(result.rows[0].values()) != [42]:
            raise ValueError
        print("生成した SQL の実行と集計値 OK", flush=True)
        denied(reader, sql, module.OracleAdapterError)
        print("別スキーマ・生成 SQL の拒否 OK", flush=True)
    with adapter.connection() as conn, conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM USER_TABLES WHERE TABLE_NAME=:t", {"t": table})
        if cur.fetchone()[0]:
            raise RuntimeError
        cur.execute(
            "SELECT COUNT(*) FROM USER_CLOUD_AI_PROFILES WHERE PROFILE_NAME=:p",
            {"p": profile},
        )
        if cur.fetchone()[0]:
            raise RuntimeError
    print("合成表と設定の削除 OK")


def main() -> int:
    if os.getenv("SUITE_LIVE_SYNTHETIC") != "1":
        print("NL2SQL 未実行")
        return 2
    logging.disable(logging.CRITICAL)
    try:
        run()
    except Exception as exc:
        cause = exc.__cause__ or exc
        code = getattr(cause.args[0], "code", None) if cause.args else None
        print("NL2SQL 失敗", code if type(code) is int else "")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
