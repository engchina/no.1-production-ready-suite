"""ログイン後に業務プロファイルの権限だけを外し、同じ Cookie で実 HTTP の各経路を確かめる。

認証、ロール、評価の保管先は Oracle。業務プロファイル・履歴には検査専用のメモリを使う。
"""

from __future__ import annotations

import os
import secrets
import socket
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from uuid import uuid4

import httpx
import pytest
import uvicorn
from pr_system_settings.auth.domain import UserRecord
from test_nl2sql_operation_profile_access import _history_item

from app.features.nl2sql.models import Nl2SqlEngine, Nl2SqlProfile, SampleDataMutationRequest
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationJobRecord,
    QualityEvaluationResult,
    QualityEvaluationStatus,
)
from app.features.nl2sql.quality_evaluation_service import quality_evaluation_service
from app.features.nl2sql.quality_evaluation_store import OracleQualityEvaluationRepository
from app.features.nl2sql.service import nl2sql_service
from app.main import app
from app.security.domain import RoleRecord
from app.security.permissions import (
    FEEDBACK_MANAGE_PERMISSION,
    PROFILE_MANAGE_PERMISSION,
    PROFILE_READ_PERMISSION,
)
from app.security.request_actor import actor_scope
from app.security.service import get_security_service, reset_security_service
from app.security.store import OracleSecurityStore
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)


@dataclass
class Access:
    client: httpx.Client
    store: OracleSecurityStore
    role: RoleRecord
    removed: str
    kept: str

    def revoke(self) -> None:
        self.store.update_role(
            replace(self.role, allowed_profile_ids={self.kept}), expected_version=self.role.version
        )

    def get(self, path: str) -> httpx.Response:
        result = self.client.get("/api/nl2sql/" + path)
        assert result.status_code == 200, (path, result.status_code)
        return result

    def forbidden(self, path: str) -> None:
        response = self.client.get("/api/nl2sql/" + path)
        assert response.status_code == 403
        assert self.removed not in response.text
        assert self.kept not in response.text
        assert "content-disposition" not in response.headers

    def filtered(self, path: str) -> None:
        before = self.get(path).text
        assert self.removed in before and self.kept in before
        self.revoke()
        after = self.get(path).text
        assert self.removed not in after and self.kept in after


@pytest.fixture
def server() -> Iterator[httpx.Client]:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        api = uvicorn.Server(uvicorn.Config(app, lifespan="off", access_log=False, log_config=None))
        thread = threading.Thread(target=api.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            limit = time.monotonic() + 15
            while not api.started:
                assert thread.is_alive() and time.monotonic() < limit
                time.sleep(0.01)
            with httpx.Client(
                base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=15
            ) as client:
                yield client
        finally:
            api.should_exit = True
            thread.join(15)
            assert not thread.is_alive()


@pytest.fixture
def access(
    live_catalog_adapter: OracleNl2SqlAdapter, server: httpx.Client, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Access]:
    adapter = live_catalog_adapter
    settings = get_settings()
    nl2sql_service.import_sample_data(SampleDataMutationRequest(confirmation="ADMIN_EXECUTE"))
    monkeypatch.setattr(settings, "auth_mode", "authenticated")
    monkeypatch.setattr(settings, "app_auth_cookie_secure", False)
    reset_security_service()
    auth = get_security_service()
    store = OracleSecurityStore(settings)
    monkeypatch.setattr(auth, "store", store)
    repo = OracleQualityEvaluationRepository(connection_factory=adapter.connection)
    monkeypatch.setattr(quality_evaluation_service, "_repository", repo)
    removed, kept = ("p-" + uuid4().hex for _ in range(2))
    uid = str(uuid4())
    password = secrets.token_urlsafe(32)
    role = RoleRecord(
        role_id=str(uuid4()),
        role_code="R_" + uuid4().hex[:18],
        display_name="合成評価",
        description="結合検査",
        is_built_in=False,
        archived=False,
        version=1,
        permissions={
            PROFILE_READ_PERMISSION,
            "menu.evaluation",
            FEEDBACK_MANAGE_PERMISSION,
            "menu.history",
        },
        allowed_profile_ids={removed, kept},
    )
    try:
        store.create_role(role)
        user = store.create_user(
            UserRecord(
                user_uuid=uid,
                login_user_id="test-" + uid,
                display_name="合成利用者",
                password_hash=auth._hash_password(password),
                status="ACTIVE",
                force_password_change=False,
                failed_login_count=0,
                locked_until=None,
                version=1,
                role_ids=[role.role_id],
            )
        )
        with actor_scope("admin", is_system_admin=True):
            for profile in (removed, kept):
                nl2sql_service.create_profile(
                    Nl2SqlProfile(
                        id=profile, name=profile, etag=uuid4().hex, allowed_tables=["EMPLOYEE"]
                    )
                )
                nl2sql_service._history.append(_history_item(profile, profile))
                nl2sql_service._feedback_indexed_ids.add(profile)
                now = datetime.now(UTC).isoformat()
                engine = Nl2SqlEngine.SELECT_AI
                repo.save_job(
                    QualityEvaluationJobRecord(
                        job_id=profile,
                        profile_id=profile,
                        profile_name=profile,
                        engines=[engine],
                        repeat_count=1,
                        cases=[],
                        total_attempts=1,
                        created_at=now,
                        updated_at=now,
                        status=QualityEvaluationStatus.COMPLETED,
                        actor_user_uuid=uid,
                    )
                )
                assert repo.save_result(
                    QualityEvaluationResult(
                        result_id=uuid4().hex,
                        job_id=profile,
                        case_no=1,
                        case_id="1",
                        excel_row=2,
                        question=profile,
                        expected_sql="SELECT 1 FROM DUAL",
                        engine=engine,
                        repetition_no=1,
                        created_at=now,
                    )
                )
        response = server.post(
            "/api/auth/login", json={"login_user_id": user.login_user_id, "password": password}
        )
        assert response.status_code == 200, response.status_code
        server.headers["X-CSRF-Token"] = server.cookies["pr_csrf"]
        yield Access(server, store, role, removed, kept)
    finally:
        reset_security_service()
        for profile in (removed, kept):
            repo.delete_job(profile)
        with adapter.connection() as connection, connection.cursor() as cur:
            cur.execute("DELETE FROM PLATFORM_AUTH_SESSIONS WHERE USER_UUID=:id", id=uid)
            cur.execute("DELETE FROM PLATFORM_USER_ROLES WHERE USER_UUID=:id", id=uid)
            cur.execute("DELETE FROM PLATFORM_USERS WHERE USER_UUID=:id", id=uid)
            cur.execute(
                "DELETE FROM NL2SQL_APP_ROLE_PERMISSIONS WHERE ROLE_ID=:id", id=role.role_id
            )
            cur.execute("DELETE FROM NL2SQL_APP_ROLE_PROFILES WHERE ROLE_ID=:id", id=role.role_id)
            cur.execute("DELETE FROM PLATFORM_ROLES WHERE ROLE_ID=:id", id=role.role_id)
            connection.commit()


def test_evaluation_list(access: Access) -> None:
    access.filtered("quality-evaluations")


def test_evaluation_detail(access: Access) -> None:
    assert access.removed in access.get(f"quality-evaluations/{access.removed}").text
    access.revoke()
    access.forbidden(f"quality-evaluations/{access.removed}")
    assert access.kept in access.get(f"quality-evaluations/{access.kept}").text


def test_evaluation_results(access: Access) -> None:
    assert access.removed in access.get(f"quality-evaluations/{access.removed}/results").text
    access.revoke()
    access.forbidden(f"quality-evaluations/{access.removed}/results")
    assert access.kept in access.get(f"quality-evaluations/{access.kept}/results").text


def test_evaluation_download(access: Access) -> None:
    assert access.get(f"quality-evaluations/{access.removed}/results.xlsx").content.startswith(
        b"PK"
    )
    access.revoke()
    access.forbidden(f"quality-evaluations/{access.removed}/results.xlsx")
    assert access.get(f"quality-evaluations/{access.kept}/results.xlsx").content.startswith(b"PK")


def test_evaluation_deletion(access: Access) -> None:
    access.get(f"quality-evaluations/{access.removed}")
    access.revoke()
    assert (
        access.client.delete(f"/api/nl2sql/quality-evaluations/{access.removed}").status_code == 403
    )
    assert access.client.delete(f"/api/nl2sql/quality-evaluations/{access.kept}").status_code == 200
    # 削除が拒否されたジョブは保管先でも残っている。
    assert quality_evaluation_service.peek_job(access.removed).profile_id == access.removed


def test_feedback_list(access: Access) -> None:
    access.filtered("feedback")


def test_learning_entries(access: Access) -> None:
    access.filtered("feedback-entries")


def test_feedback_index_counts(access: Access) -> None:
    assert access.get("feedback-index").json()["data"]["indexed_count"] == 2
    access.revoke()
    assert access.get("feedback-index").json()["data"]["indexed_count"] == 1


def test_profile_picker(access: Access) -> None:
    access.filtered("profiles/search")


def test_cached_profile_context(access: Access) -> None:
    url = f"profiles/{access.removed}/usage-context"
    access.client.headers["If-None-Match"] = access.get(url).headers["etag"]
    assert access.client.get("/api/nl2sql/" + url).status_code == 304
    access.revoke()
    access.forbidden(url)
    access.get(f"profiles/{access.kept}/usage-context")


def check_ontology_access(access: Access, operation: str) -> None:
    # 管理権限は全プロファイルを含む。通常の閲覧権限に戻した後も Cookie は同じ。
    role = access.store.update_role(
        replace(access.role, permissions={PROFILE_MANAGE_PERMISSION}, allowed_profile_ids=set()),
        expected_version=access.role.version,
    )
    path = f"profiles/{access.removed}/{operation}"
    access.get(path)
    access.store.update_role(
        replace(access.role, allowed_profile_ids={access.kept}), expected_version=role.version
    )
    access.forbidden(path)
    access.get(f"profiles/{access.kept}/usage-context")


def test_ontology_definition(access: Access) -> None:
    check_ontology_access(access, "semantic-layer")


def test_ontology_graph(access: Access) -> None:
    check_ontology_access(access, "ontology-view")


def test_revoke_feedback_review(access: Access) -> None:
    access.get("feedback")
    access.revoke()
    for key, expected in ((access.removed, 403), (access.kept, 200)):
        response = access.client.post(
            "/api/nl2sql/feedback/admin-review",
            json={"history_id": key, "rating": "bad", "feedback_content": "要修正"},
        )
        assert response.status_code == expected
    assert [i.admin_feedback_content for i in nl2sql_service._history] == ["承認済み", "要修正"]


def test_clear_feedback(access: Access) -> None:
    access.get("feedback")
    access.revoke()
    assert access.client.delete(f"/api/nl2sql/feedback/{access.removed}").status_code == 403
    assert access.client.delete(f"/api/nl2sql/feedback/{access.kept}").status_code == 200
    assert nl2sql_service._history[0].feedback_rating == "good"


def test_bulk_delete_mixed_permissions(access: Access) -> None:
    access.get("feedback-entries")
    access.revoke()
    path = "/api/nl2sql/feedback-entries/delete"
    assert (
        access.client.post(path, json={"history_ids": [access.kept, access.removed]}).status_code
        == 403
    )
    assert [i.id for i in nl2sql_service._history] == [access.removed, access.kept]
    assert access.client.post(path, json={"history_ids": [access.kept]}).status_code == 200
    assert [i.id for i in nl2sql_service._history] == [access.removed]


def test_profile_picker_invalidates_cache_on_scope_change(access: Access) -> None:
    path = "profiles/search"
    before = access.get(path)
    assert access.removed in before.text
    access.client.headers["If-None-Match"] = before.headers["etag"]
    assert access.client.get("/api/nl2sql/" + path).status_code == 304
    access.revoke()
    after = access.get(path)
    assert after.headers["etag"] != before.headers["etag"]
    assert access.removed not in after.text and access.kept in after.text


def test_empty_grants_do_not_mean_unrestricted(access: Access) -> None:
    assert access.get("feedback-index").json()["data"]["indexed_count"] == 2
    empty = access.store.update_role(
        replace(access.role, allowed_profile_ids=set()), expected_version=access.role.version
    )
    assert access.get("feedback-index").json()["data"]["indexed_count"] == 0
    access.forbidden(f"quality-evaluations/{access.kept}/results")
    access.store.update_role(
        replace(access.role, allowed_profile_ids={access.kept}), expected_version=empty.version
    )
    assert access.get("feedback-index").json()["data"]["indexed_count"] == 1
    access.get(f"quality-evaluations/{access.kept}/results")
    access.forbidden(f"quality-evaluations/{access.removed}/results")
