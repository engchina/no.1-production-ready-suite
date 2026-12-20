"""実 SQL 実行中の HTTP 取消。実行途中は強制停止せず次の段階で結果の公開を止める。"""

from __future__ import annotations

import os
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, replace
from typing import Any
from uuid import uuid4

import httpx
import pytest
import test_revoked_profile_oracle_live as live
from fastapi import Depends, FastAPI, Request
from test_job_takeover_oracle_live import _service
from test_nl2sql_job_runtime import _request
from test_nl2sql_operation_profile_access import _principal

from app.features.nl2sql import router
from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import Nl2SqlProfile, QueryResults
from app.features.nl2sql.oracle_adapter import (
    OracleAdapterError,
    OracleNl2SqlAdapter,
    close_runtime_connection_pool,
)
from app.features.nl2sql.service import JOB_CANCELLED_ERROR_CODE
from app.security.domain import SYSTEM_ADMIN_ROLE_CODE
from app.security.permissions import SQL_EXECUTE_PERMISSION
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合検査のみ"
)

# DB の内側で開始を通知する。解除用の文書は別の接続で書く。スキーマに関数は残さない。
_WAIT = """
WITH FUNCTION delayed_result(marker VARCHAR2) RETURN NUMBER IS
    released NUMBER;
BEGIN
    DBMS_APPLICATION_INFO.SET_ACTION(marker);
    FOR i IN 1..600 LOOP
        SELECT count(*) INTO released FROM NL2SQL_STATE_DOCUMENTS
        WHERE COLLECTION='test_release' AND ENTITY_ID=marker;
        IF released=1 THEN
            DBMS_APPLICATION_INFO.SET_ACTION(NULL);
            RETURN 742001;
        END IF;
        DBMS_SESSION.SLEEP(0.05);
    END LOOP;
    RAISE_APPLICATION_ERROR(-20001,'test release missing');
END;
SELECT delayed_result(:marker) AS ID FROM dual
"""
_PATH = "/api/nl2sql/jobs"


@dataclass
class Run:
    client: httpx.Client
    repo: OracleIncrementalNl2SqlRepository
    adapter: OracleNl2SqlAdapter
    profile: str
    token: str

    def submit(self, **options: Any) -> str:
        payload = {**_request().model_dump(mode="json"), "profile_id": self.profile, **options}
        response = self.client.post(_PATH, json=payload)
        assert response.status_code == 200, response.text[:250]
        return str(response.json()["data"]["job_id"])

    def view(self, key: str) -> dict[str, Any]:
        response = self.client.get(f"{_PATH}/{key}")
        assert response.status_code == 200
        return dict(response.json()["data"])

    def cancel(self, key: str, actor: str = "owner", status: int = 200) -> dict[str, Any]:
        response = self.client.post(f"{_PATH}/{key}/cancel", headers={"actor": actor})
        assert response.status_code == status
        return dict(response.json()["data"]) if status == 200 else {}

    def history(self, key: str) -> dict[str, Any]:
        rows = self.repo.list_documents("history", profile_id=self.profile, limit=10)
        [row] = [item for item in rows if item["job_id"] == key]
        return row

    def cancelled(self, key: str) -> None:
        job = self.view(key)
        assert job["status"] == "error" and job["error_code"] == JOB_CANCELLED_ERROR_CODE
        assert not job["result"] and "'ID': 742001" not in str(job)
        row = self.history(key)
        assert row["run_status"] == "cancelled" and not row["generated_sql"]
        assert "'ID': 742001" not in str(row)

    @contextmanager
    def active(self, key: str, *, timeout: bool = False) -> Iterator[None]:
        worker = _service(self.repo)
        if timeout:
            self.adapter.settings.nl2sql_oracle_call_timeout_seconds = 3

        failures: list[str] = []

        def execute(sql: str, row_limit: int | None) -> QueryResults:
            try:
                return self.adapter.execute_select(
                    _WAIT, row_limit, scalar_binds={"marker": self.token}
                )
            except OracleAdapterError as exc:
                failures.append(str(exc))
                raise

        with pytest.MonkeyPatch.context() as patch, ThreadPoolExecutor(max_workers=1) as pool:
            patch.setattr(worker, "_mock_execute", execute)
            future = pool.submit(worker.run_next_nl2sql_job, job_id=key)
            try:
                with self.adapter.state_connection() as conn, conn.cursor() as cur:
                    deadline = time.monotonic() + 30
                    while True:
                        cur.execute(
                            "SELECT 1 FROM V$SESSION WHERE USERNAME=USER "
                            "AND ACTION=:token AND STATUS='ACTIVE'",
                            token=self.token,
                        )
                        if cur.fetchone():
                            break
                        assert not future.done() and time.monotonic() < deadline, self.view(key)
                        time.sleep(0.03)
                yield
                if timeout:
                    assert future.result(timeout=15)
            finally:
                self.repo.put_document("test_release", self.token, {"id": self.token})
            assert future.result(40)
            if timeout:
                [error] = failures
                assert any(code in error for code in ("DPY-4024", "DPI-1067", "socket timed out"))
            else:
                assert not failures

    def query(self, key: str, sql: str = "SELECT 742002 AS ID FROM dual") -> int:
        worker = _service(self.repo)
        calls = 0

        def execute(generated: str, row_limit: int | None) -> QueryResults:
            nonlocal calls
            calls += 1
            return self.adapter.execute_select(sql, row_limit)

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(worker, "_mock_execute", execute)
            assert worker.run_next_nl2sql_job(job_id=key)
        return calls


@pytest.fixture
def mounted(
    monkeypatch: pytest.MonkeyPatch, live_catalog_adapter: OracleNl2SqlAdapter
) -> Iterator[tuple[OracleIncrementalNl2SqlRepository, str]]:
    monkeypatch.setattr(get_settings(), "nl2sql_job_worker_mode", "external")
    profile = uuid4().hex
    repo = OracleIncrementalNl2SqlRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    saved = repo.save_profile(
        Nl2SqlProfile(id=profile, name=profile, allowed_tables=["APP.ORDERS"]), expected_etag=None
    )

    # 認証後の利用者だけ合成し、実際のルーター、権限判定、永続化を通す。
    def identify(request: Request) -> None:
        name = request.headers.get("actor", "owner")
        request.state.principal = replace(
            _principal({profile}, permissions={SQL_EXECUTE_PERMISSION}),
            user_uuid=name,
            role_codes=[SYSTEM_ADMIN_ROLE_CODE] if name == "admin" else ["GENERAL"],
        )

    app = FastAPI()
    app.include_router(router.router, prefix="/api", dependencies=[Depends(identify)])
    monkeypatch.setattr(live, "app", app)
    monkeypatch.setattr(router, "nl2sql_service", _service(repo))
    try:
        yield repo, profile
    finally:
        for doc in repo.list_documents("jobs", profile_id=profile, limit=20):
            for collection in ("job_cancel_requests", "chat_results", "jobs"):
                repo.delete_document(collection, doc["job_id"])
        for row in repo.list_documents("history", profile_id=profile, limit=20):
            repo.delete_document("history", row["id"])
        repo.delete_profile(profile, expected_etag=saved.etag)
        close_runtime_connection_pool()


server = live.server


@pytest.fixture
def run(
    mounted: tuple[OracleIncrementalNl2SqlRepository, str],
    server: httpx.Client,
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> Iterator[Run]:
    repo, profile = mounted
    actor = uuid4().hex
    adapter = OracleNl2SqlAdapter(
        live_catalog_adapter.settings.model_copy(
            update={"nl2sql_oracle_runtime_pool_max": 1, "nl2sql_oracle_call_timeout_seconds": 40}
        )
    )
    try:
        yield Run(server, repo, adapter, profile, actor)
    finally:
        repo.delete_document("test_release", actor)


def test_cancel_after_oracle_started(run: Run) -> None:
    key = run.submit()
    with run.active(key):
        assert run.cancel(key)["status"] == "running"
    run.cancelled(key)


def test_admin_cancel_keeps_question_owner(run: Run) -> None:
    key = run.submit()
    with run.active(key):
        run.cancel(key, "admin")
    run.cancelled(key)
    row = run.history(key)
    assert row["actor_user_uuid"] == "owner" and row["cancelled_by_user_uuid"] == "admin"


def test_peer_cannot_stop_or_read_running_query(run: Run) -> None:
    key = run.submit()
    with run.active(key):
        run.cancel(key, "peer", 404)
        assert run.client.get(f"{_PATH}/{key}", headers={"actor": "peer"}).status_code == 404
        assert run.repo.get_document("job_cancel_requests", key) is None
    assert run.view(key)["result"]["results"]["rows"] == [{"ID": 742001}]


def test_first_request_survives_multiple_http_retries(run: Run) -> None:
    key = run.submit()
    with run.active(key):
        run.cancel(key)
        first = run.repo.get_document("job_cancel_requests", key)
        assert first and first["actor_user_uuid"] == "owner"
        run.cancel(key, "admin")
        assert run.repo.get_document("job_cancel_requests", key) == first
    run.cancel(key)
    run.cancelled(key)
    assert run.history(key)["cancelled_by_user_uuid"] == "owner"


def test_natural_completion_wins_against_late_cancel(run: Run) -> None:
    key = run.submit()
    with run.active(key):
        assert run.view(key)["status"] == "running"
    response = run.cancel(key)
    assert response["status"] == "done"
    assert response["result"]["results"]["rows"] == [{"ID": 742001}]
    assert response["result"]["history_id"] == run.history(key)["id"]
    assert run.repo.get_document("job_cancel_requests", key) is None


def test_cancelled_chat_has_no_one_time_result(run: Run) -> None:
    key = run.submit(chat=True)
    with run.active(key):
        run.cancel(key)
    run.cancelled(key)
    assert run.repo.get_document("chat_results", key) is None
    assert run.client.post(f"{_PATH}/{key}/execution-result").status_code == 404


def test_completed_chat_late_cancel_preserves_one_time_result(run: Run) -> None:
    key = run.submit(chat=True)
    with run.active(key):
        assert run.client.post(f"{_PATH}/{key}/execution-result").status_code == 404
    assert run.cancel(key)["status"] == "done"
    assert "'ID': 742001" not in str(run.view(key))
    path = f"{_PATH}/{key}/execution-result"
    assert run.client.post(path, headers={"actor": "admin"}).status_code == 404
    assert run.client.post(path).json()["data"]["results"]["rows"] == [{"ID": 742001}]
    assert run.client.post(path).status_code == 404


def test_timeout_is_not_user_cancellation(run: Run) -> None:
    key = run.submit()
    with run.active(key, timeout=True):
        assert run.view(key)["status"] == "running"
    job = run.view(key)
    assert job["status"] == "error" and job["error_code"] != JOB_CANCELLED_ERROR_CODE
    assert job["result"]["generated_sql"] and not job["result"]["results"]["rows"]
    assert run.history(key)["run_status"] != "cancelled"
    next_key = run.submit()
    assert run.query(next_key) == 1
    assert run.view(next_key)["result"]["results"]["rows"] == [{"ID": 742002}]
    assert run.repo.get_document("job_cancel_requests", key) is None


def test_cancel_before_driver_timeout_takes_precedence(run: Run) -> None:
    key = run.submit()
    with run.active(key, timeout=True):
        run.cancel(key)
    run.cancelled(key)


def test_cancel_before_dispatch_never_starts_query(run: Run) -> None:
    key = run.submit()
    assert run.cancel(key)["status"] == "pending"
    assert run.query(key) == 0
    run.cancelled(key)


def test_runtime_slot_reusable_by_next_job_after_cancel(run: Run) -> None:
    key = run.submit()
    with run.active(key):
        run.cancel(key)
    next_key = run.submit()
    assert run.query(next_key) == 1
    assert run.view(next_key)["result"]["results"]["rows"] == [{"ID": 742002}]
    run.cancelled(key)


def test_cancel_of_queued_sibling_does_not_stop_active_query(run: Run) -> None:
    active, queued = run.submit(), run.submit()
    with run.active(active):
        run.cancel(queued)
    assert run.query(queued) == 0
    run.cancelled(queued)
    assert run.view(active)["result"]["results"]["rows"] == [{"ID": 742001}]


def test_cancel_is_not_a_rateable_success(run: Run) -> None:
    key = run.submit()
    with run.active(key):
        run.cancel(key)
    before = run.history(key)
    payload = {"history_id": before["id"], "rating": "good", "comment": "合成の評価"}
    assert run.client.post("/api/nl2sql/feedback", json=payload).status_code == 409
    assert run.history(key) == before
    completed = run.submit()
    assert run.query(completed) == 1
    payload["history_id"] = run.history(completed)["id"]
    assert run.client.post("/api/nl2sql/feedback", json=payload).status_code == 200


def test_sql_error_keeps_original_failure_on_late_cancel(run: Run) -> None:
    key = run.submit()
    assert run.query(key, "SELECT 1/0 AS ID FROM dual") == 1
    failed = run.view(key)
    assert failed["status"] == "error" and failed["error_code"] == "ORA-01476"
    assert run.cancel(key)["error_code"] == failed["error_code"]
    assert run.repo.get_document("job_cancel_requests", key) is None
    assert run.history(key)["generated_sql"] == failed["result"]["generated_sql"]


def test_takeover_preserves_cancel_when_old_select_returns(run: Run) -> None:
    key = run.submit()
    with run.active(key):
        run.cancel(key)
        run.repo.patch_document("jobs", key, {"lease_expires_at": "2000-01-01T00:00:00Z"})
        assert run.query(key) == 0
        new = run.repo.get_document("jobs", key)
        assert new and new["attempt"] == 2 and new["error_code"] == JOB_CANCELLED_ERROR_CODE
    assert run.repo.get_document("jobs", key) == new
    run.cancelled(key)
