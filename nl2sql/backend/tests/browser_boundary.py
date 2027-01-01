"""隔離プロセスで画面の実行・中止を検証する。"""

from __future__ import annotations

import importlib
import json
import os
import re
import secrets
import time
from contextvars import ContextVar
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import oracledb
import pytest
from fastapi import FastAPI


def build_app() -> FastAPI:
    app: FastAPI = importlib.import_module("http_boundary").build_app()
    from app.features.nl2sql.db_admin_chat_store import DbAdminChatStore
    from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
    from app.features.nl2sql.models import Nl2SqlProfile
    from app.features.nl2sql.service import GeneratedSql
    from app.features.nl2sql.service import nl2sql_service as service
    from app.security.request_actor import actor_scope
    from app.security.service import get_security_service

    directory = Path(os.environ["BOUNDARY_DIR"])
    dsn = os.environ["PLATFORM_ORACLE_DSN"]
    if not re.fullmatch(r"(?:localhost|127\.0\.0\.1):\d+/FREEPDB1", dsn):
        raise ValueError("専用のローカル DB が必要です")
    suffix = secrets.token_hex(4).upper()
    source = "NL2SQL_DATA_" + suffix
    view = "V_NL2SQL_ROWS_" + suffix
    table = "APP." + view
    counter = "APP.RUN_COUNTS_" + suffix
    with (
        oracledb.connect(
            user="APP", password=os.environ["PLATFORM_ORACLE_PASSWORD"], dsn=dsn
        ) as conn,
        conn.cursor() as cur,
    ):
        cur.execute(f"CREATE TABLE {source} (EMPLOYEE_ID NUMBER PRIMARY KEY)")
        cur.execute(f"INSERT INTO {source} VALUES (742001)")
        cur.execute(f"INSERT INTO {source} VALUES (742002)")
        cur.execute(f"CREATE VIEW {view} AS SELECT EMPLOYEE_ID FROM {source}")
        cur.execute(f"GRANT SELECT ON {view} TO P4_READER")
        cur.execute(f"CREATE TABLE {counter} (RUNS NUMBER NOT NULL)")
        cur.execute(f"INSERT INTO {counter} VALUES (0)")
        # 同じ DB で続けて流しても、前回の履歴・ジョブ・会話を引き継がない。
        for name in ("STATE_DOCUMENTS", "PROFILES", "DB_ADMIN_CHAT_TURNS", "DB_ADMIN_CHATS"):
            cur.execute("DELETE FROM NL2SQL_" + name)
        conn.commit()

    patch = pytest.MonkeyPatch()
    store = get_security_service().store
    for uid in ("reader", "peer", "worker"):
        role = store.get_role("role-" + uid)
        assert role
        permissions = {"menu.query", "menu.history"}
        if uid == "worker":
            permissions |= {"menu.profiles", "menu.db_admin_chat"}
        store.update_role(
            replace(role, permissions=permissions, allowed_profile_ids={"default", "browser"}),
            expected_version=role.version,
        )
    with actor_scope("admin", is_system_admin=True):
        sample = next(t for t in service._catalog.tables if t.table_name == "EMPLOYEE")
        service._catalog.tables.append(
            sample.model_copy(
                update={
                    "owner": "APP",
                    "table_name": view,
                    "table_type": "view",
                    "columns": [c for c in sample.columns if c.column_name == "EMPLOYEE_ID"],
                }
            )
        )
        # 版の照合と行 lock は Oracle の保存先だけにあるので、ジョブ・履歴・業務プロファイル・
        # 会話を本番と同じ保存先に移す。利用者と権限は memory のまま。
        connection = service._oracle_adapter.state_connection
        repository = OracleIncrementalNl2SqlRepository(connection_factory=connection)
        for profile in service._profiles.values():
            repository.save_profile(profile, expected_etag=None)
        tables = {(t.owner, t.table_name) for t in service._catalog.tables}
        repository.apply_schema_refresh(
            catalog=service._catalog,
            manifest=dict.fromkeys(tables, service._catalog.refreshed_at),
            changed_keys=tables,
            deleted_keys=set(repository.schema_manifest()) - tables,
        )
        patch.setattr(service, "_incremental_repository", repository)
        patch.setattr(service, "_refresh_job_repository", repository)
        patch.setattr(service, "_db_admin_chat_store", DbAdminChatStore(connection))
        # 2 人が同時に保存・削除する業務プロファイル（#7633）。
        for profile_id in ("edit", "delete", *(f"race-{number}" for number in range(5))):
            name = "SHARED_" + profile_id.replace("-", "_").upper()
            service.create_profile(
                Nl2SqlProfile(id=profile_id, name=name, category="共有", allowed_views=[table])
            )
        service.create_profile(Nl2SqlProfile(id="browser", name="実行検査", allowed_views=[table]))
        service.update_profile(
            "restricted",
            lambda p: p.model_copy(
                update={"description": "非公開の定義", "glossary": {"検査": "非公開の例"}}
            ),
        )

    def pause(point: str = "") -> None:
        if (directory / ("pause" + point)).exists():
            (directory / ("paused" + point)).touch()
            deadline = time.monotonic() + 60
            while not (directory / ("release" + point)).exists():
                if time.monotonic() > deadline:
                    raise TimeoutError("再開の合図が届きませんでした")
                time.sleep(0.02)

    def generate(*args: Any, **kwargs: Any) -> GeneratedSql:
        pause()
        values = ",\n    ".join(str(i) for i in range(742001, 742021))
        sql = (
            f"SELECT r.EMPLOYEE_ID FROM {table} r WHERE r.EMPLOYEE_ID IN (\n    "
            f"{values}\n) ORDER BY r.EMPLOYEE_ID ASC"
        )
        return GeneratedSql(sql, "番号を昇順で表示します。", {})

    def reader(**kwargs: Any) -> Any:
        return oracledb.connect(
            user="P4_READER", password=os.environ["BOUNDARY_READER_PASSWORD"], dsn=dsn
        )

    def chat_model(model_id: str) -> Any:
        sql = f"UPDATE {counter} SET RUNS = RUNS + 1;\nSELECT RUNS FROM {counter};"
        return SimpleNamespace(
            is_configured=lambda: True,
            model_id=lambda: "synthetic",
            generate=lambda **_: json.dumps({"sql": sql, "explanation": "回数を 1 増やします。"}),
        )

    # 更新が 2 回走らないことを行の値で確かめるため、管理 SQL だけは実 Oracle で実行する。
    on_oracle = ContextVar("on_oracle", default=False)
    run_admin_sql = service._run_db_admin_sql

    def admin_sql(*args: Any, **kwargs: Any) -> Any:
        pause("-admin")
        token = on_oracle.set(True)
        try:
            return run_admin_sql(*args, **kwargs)
        finally:
            on_oracle.reset(token)

    clean_assets = service._cleanup_profile_oracle_assets_for_delete

    def cleanup(profile: Nl2SqlProfile) -> Any:
        pause("-delete")
        return clean_assets(profile)

    patch.setattr(service, "_db_admin_chat_client", chat_model)
    patch.setattr(service, "_use_oracle_runtime", on_oracle.get)
    patch.setattr(service, "_run_db_admin_sql", admin_sql)
    patch.setattr(service, "_cleanup_profile_oracle_assets_for_delete", cleanup)
    patch.setattr(service, "_generate_sql_once", generate)
    patch.setattr(service._oracle_adapter, "runtime_connection", reader)
    patch.setattr(service, "_mock_execute", service._oracle_adapter.execute_select)
    return app
