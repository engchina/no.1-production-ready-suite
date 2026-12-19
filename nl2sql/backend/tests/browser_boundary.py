"""隔離プロセスで画面の確認・実行・中止を検証する。"""

from __future__ import annotations

import importlib
import os
import re
import secrets
import time
from dataclasses import replace
from pathlib import Path
from typing import Any

import oracledb
import pytest
from fastapi import FastAPI


def build_app() -> FastAPI:
    app: FastAPI = importlib.import_module("http_boundary").build_app()
    from app.features.nl2sql.models import Nl2SqlProfile
    from app.features.nl2sql.ontology_router import ontology_runtime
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

    store = get_security_service().store
    for uid in ("reader", "peer"):
        role = store.get_role("role-" + uid)
        assert role
        store.update_role(
            replace(
                role,
                permissions={"menu.query", "menu.history"},
                allowed_profile_ids={"default", "browser"},
            ),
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
        service.create_profile(Nl2SqlProfile(id="browser", name="実行検査", allowed_views=[table]))
        service.update_profile(
            "restricted",
            lambda p: p.model_copy(
                update={"description": "非公開の定義", "glossary": {"検査": "非公開の例"}}
            ),
        )

    guide = importlib.import_module("test_nl2sql_guided_clarification")
    patch = pytest.MonkeyPatch()
    draft = guide._output(
        guide._item("source", "from", "confirmed", tables=[table], value=table),
        guide._item(
            "number", "select", "confirmed", columns=[table + ".EMPLOYEE_ID"], value="EMPLOYEE_ID"
        ),
    )
    patch.setattr(ontology_runtime, "_requirement_client", lambda: guide._ScriptedLlm(draft))

    def generate(engine: Any, *args: Any, **kwargs: Any) -> GeneratedSql:
        if (directory / "pause").exists():
            (directory / "paused").touch()
            deadline = time.monotonic() + 60
            while not (directory / "release").exists():
                if time.monotonic() > deadline:
                    raise TimeoutError("再開の合図が届きませんでした")
                time.sleep(0.02)
        else:
            assert kwargs["sql_requirement"] is not None
        values = ",\n    ".join(str(i) for i in range(742001, 742021))
        sql = (
            f"SELECT r.EMPLOYEE_ID FROM {table} r WHERE r.EMPLOYEE_ID IN (\n    "
            f"{values}\n) ORDER BY r.EMPLOYEE_ID ASC"
        )
        return GeneratedSql(engine, sql, "番号を昇順で表示します。", {})

    def reader(**kwargs: Any) -> Any:
        return oracledb.connect(
            user="P4_READER", password=os.environ["BOUNDARY_READER_PASSWORD"], dsn=dsn
        )

    patch.setattr(service, "_generate_sql_with_engine", generate)
    patch.setattr(service._oracle_adapter, "runtime_connection", reader)
    patch.setattr(service, "_mock_execute", service._oracle_adapter.execute_select)
    return app
