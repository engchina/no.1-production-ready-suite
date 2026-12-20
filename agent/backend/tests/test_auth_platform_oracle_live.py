"""共通認証の更新が別接続の利用者にも反映されることを Oracle Free で検証する。"""

from __future__ import annotations

import multiprocessing
import os
import secrets
from collections.abc import Iterable, Iterator
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

import pytest
from fastapi import Request
from pr_system_settings.auth.api_keys import ApiKeyCreateRequest, api_key_view, hash_api_key
from pr_system_settings.auth.domain import UserRecord
from pr_system_settings.auth.errors import SecurityApiError

from app.features.agent.mcp_server import _visible
from app.oracle_connection import connect_platform_oracle
from app.security.domain import RoleRecord
from app.security.permissions import MENU_CHAT
from app.security.service import SecurityService
from app.security.store import OracleSecurityStore
from app.settings import Settings

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="実 Oracle の結合テストだけで実行する",
)


@dataclass
class Accounts:
    service: SecurityService
    reader: UserRecord
    peer: UserRecord
    role: RoleRecord
    password: str = field(repr=False)

    def set_access(self, enabled: bool) -> None:
        user = self.reader
        self.reader = self.service.store.update_user(
            user.user_uuid,
            expected_version=user.version,
            display_name=user.display_name,
            status="ACTIVE",
            role_ids=[self.role.role_id] if enabled else [],
        )


@pytest.fixture
def accounts() -> Iterator[Accounts]:
    store = OracleSecurityStore()
    service = SecurityService(store, Settings(_env_file=None))
    password = secrets.token_urlsafe(32)
    digest = service._hash_password(password)
    reader, peer, role_id = (str(uuid4()) for _ in range(3))
    role = RoleRecord(
        role_id=role_id,
        role_code="R_" + uuid4().hex[:20],
        display_name="合成閲覧者",
        description="結合検査",
        is_built_in=False,
        archived=False,
        version=1,
        permissions={MENU_CHAT},
        agent_ids={"test-a", "test-b"},
    )

    def create(uid: str) -> UserRecord:
        return store.create_user(
            UserRecord(
                user_uuid=uid,
                login_user_id="test-" + uid,
                display_name="合成利用者",
                password_hash=digest,
                status="ACTIVE",
                force_password_change=False,
                failed_login_count=0,
                locked_until=None,
                version=1,
                role_ids=[role_id],
            )
        )

    try:
        store.create_role(role)
        yield Accounts(service, create(reader), create(peer), role, password)
    finally:
        with connect_platform_oracle() as connection, connection.cursor() as cursor:
            for uid in (reader, peer):
                cursor.execute("DELETE FROM PLATFORM_API_KEYS WHERE OWNER_USER_UUID=:id", id=uid)
                cursor.execute("DELETE FROM PLATFORM_AUTH_SESSIONS WHERE USER_UUID=:id", id=uid)
                cursor.execute("DELETE FROM PLATFORM_USER_ROLES WHERE USER_UUID=:id", id=uid)
                cursor.execute("DELETE FROM PLATFORM_USERS WHERE USER_UUID=:id", id=uid)
            cursor.execute("DELETE FROM AGENT_ROLE_PERMISSIONS WHERE ROLE_ID=:id", id=role_id)
            cursor.execute("DELETE FROM AGENT_ROLE_AGENTS WHERE ROLE_ID=:id", id=role_id)
            cursor.execute("DELETE FROM PLATFORM_ROLES WHERE ROLE_ID=:id", id=role_id)
            connection.commit()
        assert store.get_user(reader) is None and store.get_user(peer) is None
        assert store.get_role(role_id) is None


def test_session_reloads_role_and_logout_is_per_session(accounts: Accounts) -> None:
    service = accounts.service
    login = accounts.reader.login_user_id
    _, token, _ = service.login(login, accounts.password)
    _, other, _ = service.login(accounts.peer.login_user_id, accounts.password)
    assert MENU_CHAT in service.authenticate_session(token).permissions
    accounts.set_access(False)
    assert MENU_CHAT not in service.authenticate_session(token).permissions
    assert MENU_CHAT in service.authenticate_session(other).permissions
    accounts.set_access(True)
    principal = service.authenticate_session(token)
    assert MENU_CHAT in principal.permissions
    service.logout(principal)
    _, fresh, _ = service.login(login, accounts.password)
    with pytest.raises(SecurityApiError) as exc:
        service.authenticate_session(token)
    assert exc.value.status_code == 401
    assert service.authenticate_session(fresh).user_uuid == accounts.reader.user_uuid
    assert service.authenticate_session(other).user_uuid == accounts.peer.user_uuid


def test_api_key_uses_current_role_and_key_scope(
    accounts: Accounts, caplog: pytest.LogCaptureFixture
) -> None:
    service = accounts.service
    actor, _, _ = service.login(accounts.reader.login_user_id, accounts.password)
    record, secret = service.create_api_key(
        ApiKeyCreateRequest(
            name="合成キー", products=["agent"], resource_scopes={"agent": ["test-a", "test-c"]}
        ),
        actor=actor,
    )

    def request() -> Request:
        principal, key = service.authenticate_api_key(
            secret, local_principal=lambda: actor, local_enabled=False
        )
        result = Request({"type": "http"})
        result.state.principal = principal
        result.state.api_key = key
        return result

    (saved,) = service.list_api_keys(actor)
    assert saved.token_hash == hash_api_key(secret)
    assert secret not in api_key_view(saved).model_dump_json()
    before = request()
    assert _visible(before, "test-a")
    assert not _visible(before, "test-b")
    assert not _visible(before, "test-c")
    accounts.set_access(False)
    assert not _visible(request(), "test-a")
    accounts.set_access(True)
    assert _visible(request(), "test-a")
    service.revoke_api_key(record.key_id, actor=actor)
    with pytest.raises(SecurityApiError) as exc:
        request()
    assert exc.value.status_code == 401
    _, other_key = service.create_api_key(
        ApiKeyCreateRequest(name="別製品", products=["rag"]), actor=actor
    )
    with pytest.raises(SecurityApiError) as forbidden:
        service.authenticate_api_key(other_key, local_principal=lambda: actor, local_enabled=False)
    assert forbidden.value.status_code == 403
    assert secret not in caplog.text


def test_failure_during_role_write_rolls_back(
    accounts: Accounts, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = OracleSecurityStore._replace_user_roles
    user = accounts.reader

    def fail_after_write(cursor: Any, user_uuid: str, role_ids: Iterable[str]) -> None:
        original(cursor, user_uuid, role_ids)
        cursor.execute("SELECT COUNT(*) FROM PLATFORM_USER_ROLES WHERE USER_UUID=:id", id=user_uuid)
        assert cursor.fetchone()[0] == 0
        # 更新中の別接続には、コミット前の削除が見えない。
        assert OracleSecurityStore().get_user(user_uuid) == user
        raise RuntimeError("書き込み中断")

    with monkeypatch.context() as patch:
        patch.setattr(OracleSecurityStore, "_replace_user_roles", staticmethod(fail_after_write))
        with pytest.raises(RuntimeError, match="書き込み中断"):
            accounts.set_access(False)
    assert OracleSecurityStore().get_user(user.user_uuid) == user
    accounts.set_access(False)
    assert not accounts.reader.role_ids
    accounts.set_access(True)
    assert accounts.reader.role_ids == [accounts.role.role_id]


def _other_process(session: str, key: str, control: str) -> tuple[bool, int, bool]:
    service = SecurityService(OracleSecurityStore(), Settings(_env_file=None))
    principal = service.authenticate_session(session)

    def allowed(token: str) -> bool:
        owner, _ = service.authenticate_api_key(
            token, local_principal=lambda: principal, local_enabled=False
        )
        assert owner.user_uuid == principal.user_uuid
        return MENU_CHAT in owner.permissions

    try:
        status = 200 if allowed(key) else 403
    except SecurityApiError as exc:
        status = exc.status_code
    return MENU_CHAT in principal.permissions, status, allowed(control)


def test_revocation_visible_to_worker_and_after_restart(accounts: Accounts) -> None:
    service = accounts.service
    actor, session, _ = service.login(accounts.reader.login_user_id, accounts.password)
    key, token = service.create_api_key(
        ApiKeyCreateRequest(name="失効対象", products=["agent"]), actor=actor
    )
    _, control = service.create_api_key(
        ApiKeyCreateRequest(name="照合用", products=["agent"]), actor=actor
    )

    # セッションもキーもコマンド行に載せず、別プロセスの接続から状態を確認する。
    def probe(worker: ProcessPoolExecutor) -> tuple[bool, int, bool]:
        return worker.submit(_other_process, session, token, control).result(timeout=60)

    context = multiprocessing.get_context("spawn")
    with ProcessPoolExecutor(1, mp_context=context) as worker:
        assert probe(worker) == (True, 200, True)
        accounts.set_access(False)
        assert probe(worker) == (False, 403, False)
        accounts.set_access(True)
        service.revoke_api_key(key.key_id, actor=actor)
        assert probe(worker) == (True, 401, True)
    with ProcessPoolExecutor(1, mp_context=context) as restarted:
        assert probe(restarted) == (True, 401, True)


def test_disabled_user_sessions_do_not_revive_and_revocation_is_per_key(accounts: Accounts) -> None:
    from dataclasses import replace

    from app.security.domain import SYSTEM_ADMIN_ROLE_CODE

    service = accounts.service
    other_service = SecurityService(OracleSecurityStore(), Settings(_env_file=None))
    reader, first, _ = service.login(accounts.reader.login_user_id, accounts.password)
    _, second, _ = other_service.login(accounts.reader.login_user_id, accounts.password)
    peer, unaffected, _ = service.login(accounts.peer.login_user_id, accounts.password)
    admin = replace(peer, role_codes=[SYSTEM_ADMIN_ROLE_CODE])
    record, shared = service.create_api_key(
        ApiKeyCreateRequest(name="製品共通", products=["agent", "rag", "nl2sql"]), actor=reader
    )
    _, single = service.create_api_key(
        ApiKeyCreateRequest(name="単一製品", products=["agent"]), actor=reader
    )

    def set_status(status: str) -> None:
        user = accounts.reader
        accounts.reader = service.update_user(
            user.user_uuid,
            expected_version=user.version,
            display_name=user.display_name,
            status=status,
            role_ids=user.role_ids,
            actor=admin,
        )

    def verify_key(token: str) -> None:
        owner, _ = other_service.authenticate_api_key(
            token, local_principal=lambda: peer, local_enabled=False
        )
        assert owner.user_uuid == reader.user_uuid
        assert MENU_CHAT in owner.permissions

    def verify_sessions_revoked() -> None:
        for session in (first, second):
            with pytest.raises(SecurityApiError) as error:
                other_service.authenticate_session(session)
            assert error.value.status_code == 401
        assert other_service.authenticate_session(unaffected).user_uuid == peer.user_uuid

    for session in (first, second):
        assert service.authenticate_session(session).user_uuid == reader.user_uuid
    verify_key(shared)
    verify_key(single)
    set_status("DISABLED")
    verify_sessions_revoked()
    for token in (shared, single):
        with pytest.raises(SecurityApiError) as blocked:
            verify_key(token)
        assert blocked.value.status_code == 403

    # 再有効化しても古いセッションは無効のまま。キーは個別の失効に従う。
    set_status("ACTIVE")
    verify_sessions_revoked()
    current, fresh, _ = service.login(accounts.reader.login_user_id, accounts.password)
    verify_key(shared)
    verify_key(single)
    service.revoke_api_key(record.key_id, actor=current)
    with pytest.raises(SecurityApiError) as revoked:
        verify_key(shared)
    assert revoked.value.status_code == 401
    verify_key(single)
    assert other_service.authenticate_session(fresh).user_uuid == reader.user_uuid
