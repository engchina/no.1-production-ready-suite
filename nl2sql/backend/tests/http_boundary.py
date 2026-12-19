"""別プロセスの NL2SQL で HTTP と MCP の認証・実行・取消を検証する。"""

from __future__ import annotations

import importlib
import os
import time
from collections.abc import Callable
from contextvars import ContextVar
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI


def build_app() -> FastAPI:
    """隔離したプロセス専用。外部のモデルと業務データは使わない。"""
    os.environ.update(
        NL2SQL_RUNTIME_MODE="deterministic",
        NL2SQL_PERSISTENCE_MODE="memory",
        NL2SQL_SYNTHETIC_WORKER_MODE="external",
        NL2SQL_JOB_WORKER_MODE="inprocess",
        NL2SQL_ORACLE_DEEPSEC_ENABLED="false",
    )
    from app.features.nl2sql import ontology_router
    from app.features.nl2sql.models import Nl2SqlProfile, SampleDataMutationRequest
    from app.features.nl2sql.service import nl2sql_service as service
    from app.main import app
    from app.security.domain import RoleRecord
    from app.security.request_actor import actor_scope
    from app.security.service import get_security_service
    from app.security.store import InMemorySecurityStore
    from app.settings import get_settings

    support = importlib.import_module("boundary_support")
    directory: Path = support.shared_dir()
    auth = get_security_service()
    assert isinstance(auth.store, InMemorySecurityStore)
    settings = get_settings()
    assert settings.app_auth_enabled and settings.nl2sql_runtime_mode == "deterministic"
    support.seed(
        auth,
        RoleRecord,
        permissions={"menu.query"},
        allowed_profile_ids={"default"},
        entitlements=[],
    )
    with actor_scope("admin", is_system_admin=True):
        service.import_sample_data(SampleDataMutationRequest(confirmation="ADMIN_EXECUTE"))
        service.create_profile(
            Nl2SqlProfile(id="restricted", name="非公開の合成資料", allowed_tables=["EMPLOYEE"])
        )
    # 固定の確認モデルは対象ジョブの中だけ有効にし、別の要求に設定を持ち越さない。
    guide = importlib.import_module("test_nl2sql_guided_clarification")
    model = ContextVar[Any]("model", default=None)
    patch = pytest.MonkeyPatch()
    patch.setattr(ontology_router.ontology_runtime, "_requirement_client", model.get)
    original = service._run_job_requirement
    execute = service._execute_generated_sql

    def count_sql(*args: Any, **kwargs: Any) -> Any:
        # SQL や実行結果を記録せず、呼ばれた回数だけを検査側に渡す。
        with (directory / "executed").open("a", encoding="utf-8") as out:
            out.write("1")
        return execute(*args, **kwargs)

    patch.setattr(service, "_execute_generated_sql", count_sql)

    def controlled(job_id: str, cancelled: Callable[[], bool]) -> bool:
        with service._lock:
            limit = service._jobs[job_id].request.row_limit
        (directory / f"started-{job_id}").touch()
        # 2 行の要求は Agent の取消、3 行は所有者の取消を待つ。
        if limit in (2, 3):
            path = directory / ("blocked-job" if limit == 2 else "owner-job")
            tmp = directory / job_id
            tmp.write_text(job_id, encoding="utf-8")
            tmp.replace(path)
            deadline = time.monotonic() + 60
            # 本人の取消では、応答が返るまで worker を進めない。先に終了すると
            # 終了済みの結果が返り、受付時の状態を確かめられない。
            while not cancelled() or (
                limit == 3 and not (directory / f"release-{job_id}").exists()
            ):
                if time.monotonic() >= deadline:
                    raise TimeoutError("取消要求が届きませんでした")
                time.sleep(0.02)
        if limit != 4:
            return original(job_id, cancelled)
        owner = service._current_schema_owner()
        table = f"{owner}.EMPLOYEE"
        draft = guide._output(
            guide._item("from_employee", "from", "confirmed", tables=[table], value=table),
            guide._item(
                "select_employee",
                "select",
                "confirmed",
                columns=[table + ".EMPLOYEE_ID"],
                value="EMPLOYEE_ID",
            ),
            guide._item(
                "department",
                "where",
                "ambiguous",
                question="どの部門に絞りますか？",
                candidates=[
                    guide._candidate(
                        str(i),
                        columns=[table + ".DEPARTMENT_ID"],
                        sql_hint=f"EMPLOYEE.DEPARTMENT_ID = {i}",
                    )
                    for i in (1, 2)
                ],
            ),
        )
        token = model.set(guide._ScriptedLlm(draft))
        try:
            return original(job_id, cancelled)
        finally:
            model.reset(token)

    patch.setattr(service, "_run_job_requirement", controlled)
    return app


def check(client: Any) -> None:
    def call(
        name: str, args: dict[str, Any], user: str = "reader", *, error: bool = False
    ) -> dict[str, Any]:
        result = client.call(name, args, user=user, product="nl2sql", auth="service")["result"]
        assert result["isError"] is error, result
        return dict(result["structuredContent"])

    profiles = call("nl2sql_list_profiles", {})
    assert [p["id"] for p in profiles["profiles"]] == ["default"]
    schema = call("nl2sql_get_profile_schema", {"profile_id": "default"})
    assert schema["profile_id"] == "default" and schema["status"] == "available"
    denied = call("nl2sql_get_profile_schema", {"profile_id": "restricted"}, error=True)
    assert "非公開の合成資料" not in str(denied)
    before = set(client.dir.glob("started-*"))
    query = {"question": "社員一覧を確認したい", "profile_id": "default"}
    done = call("nl2sql_query", {**query, "row_limit": 1, "wait_seconds": 15})
    assert (
        done["status"] == "done"
        and done["columns"]
        and len(done["rows"]) == done["returned_count"] == 1
    ), done

    started = call("nl2sql_query", {**query, "row_limit": 3, "wait_seconds": 0})
    args = {"job_id": started["job_id"]}
    signal = client.dir / "owner-job"
    deadline = time.monotonic() + 15
    while not signal.exists() and time.monotonic() < deadline:
        time.sleep(0.02)
    assert signal.read_text() == args["job_id"]
    for tool in ("nl2sql_get_job", "nl2sql_cancel_job"):
        denied = call(tool, args, "peer", error=True)
        assert denied["error_code"] == "HTTP_404", denied
    for user in ("admin", "reader"):
        assert call("nl2sql_get_job", args, user)["status"] in ("pending", "running")
    assert call("nl2sql_cancel_job", args)["result"] == "cancelled"
    (client.dir / f"release-{args['job_id']}").touch()
    stopped = call("nl2sql_get_job", {**args, "wait_seconds": 10})
    assert stopped["status"] == "error" and stopped["error_code"] == "JOB_CANCELLED", stopped
    assert call("nl2sql_cancel_job", args)["result"] == "already_cancelled"

    question = {
        "question": "部門を絞って社員番号を表示",
        "profile_id": "default",
        "row_limit": 4,
        "wait_seconds": 15,
    }
    ask = call("nl2sql_query", question)
    assert ask["status"] == "needs_clarification" and not ask["generated_sql"], ask
    session = {"requirement_session_id": ask["requirement"]["session_id"]}
    assert session["requirement_session_id"] != ask["job_id"]
    assert (
        call("nl2sql_cancel_requirement", session, "peer", error=True)["error_code"] == "HTTP_404"
    )
    assert call("nl2sql_cancel_requirement", session)["status"] == "cancelled"
    assert call("nl2sql_cancel_requirement", session)["status"] == "closed"

    observed = set(client.dir.glob("started-*")) - before
    assert observed == {client.dir / f"started-{item['job_id']}" for item in (done, started, ask)}
    assert (client.dir / "executed").read_text(encoding="utf-8") == "1"
