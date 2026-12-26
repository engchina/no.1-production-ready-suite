"""共通認証の更新が別接続の利用者にも反映されることを Oracle Free で検証する。"""

from __future__ import annotations

import multiprocessing
import os
import secrets
from collections.abc import Iterable, Iterator
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field, replace
from typing import Any
from uuid import uuid4

import pytest
from fastapi import Request
from pr_system_settings.auth.api_keys import ApiKeyCreateRequest, api_key_view, hash_api_key
from pr_system_settings.auth.domain import UserRecord
from pr_system_settings.auth.errors import SecurityApiError, SecurityConflict

from app.features.agent.mcp_server import _visible
from app.oracle_connection import connect_platform_oracle
from app.security.domain import (
    SYSTEM_ADMIN_ROLE_CODE,
    SYSTEM_ADMIN_ROLE_ID,
    Principal,
    RoleRecord,
)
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


@dataclass
class IssuedKey:
    owner: Principal
    admin: Principal
    verifier: SecurityService
    key_id: str
    session: str = field(repr=False)
    token: str = field(repr=False)

    def visible(self, *, by_id: bool = False) -> set[str]:
        # ファイルの短い URL では秘密を再送せず ID から権限を読み直す。
        lookup = (
            self.verifier.principal_for_api_key if by_id else self.verifier.authenticate_api_key
        )
        principal, key = lookup(
            self.key_id if by_id else self.token,
            local_principal=lambda: self.admin,
            local_enabled=False,
        )
        assert principal.user_uuid == self.owner.user_uuid
        request = Request({"type": "http"})
        request.state.principal = principal
        request.state.api_key = key
        return {item for item in ("test-a", "test-b", "test-c") if _visible(request, item)}

    def assert_blocked(self, status: int) -> None:
        for by_id in (True, False):
            with pytest.raises(SecurityApiError) as error:
                self.visible(by_id=by_id)
            assert error.value.status_code == status

    def change_status(self, accounts: Accounts, status: str) -> None:
        user = accounts.reader
        accounts.reader = accounts.service.update_user(
            user.user_uuid,
            expected_version=user.version,
            display_name=user.display_name,
            status=status,
            role_ids=user.role_ids,
            actor=self.admin,
        )


@pytest.fixture
def issued(accounts: Accounts) -> IssuedKey:
    service = accounts.service
    actor, session, _ = service.login(accounts.reader.login_user_id, accounts.password)
    peer, _, _ = service.login(accounts.peer.login_user_id, accounts.password)
    record, token = service.create_api_key(
        ApiKeyCreateRequest(
            name="製品共通",
            products=["agent", "rag", "nl2sql"],
            resource_scopes={"agent": ["test-a", "test-c"]},
        ),
        actor=actor,
    )
    return IssuedKey(
        actor,
        replace(peer, role_codes=[SYSTEM_ADMIN_ROLE_CODE]),
        SecurityService(OracleSecurityStore(), Settings(_env_file=None)),
        record.key_id,
        session,
        token,
    )


def test_role_reassignment_changes_intersection_for_active_key(
    accounts: Accounts, issued: IssuedKey
) -> None:
    assert issued.visible() == {"test-a"}
    role = accounts.role
    accounts.service.store.update_role(
        replace(role, agent_ids={"test-b", "test-c"}), expected_version=role.version
    )
    assert issued.visible() == issued.visible(by_id=True) == {"test-c"}
    assert issued.verifier.authenticate_session(issued.session).allowed_agent_ids == frozenset(
        {
            "test-b",
            "test-c",
        }
    )


def test_role_archive_and_restore_preserve_key_limits(
    accounts: Accounts, issued: IssuedKey
) -> None:
    role = accounts.role
    archived = accounts.service.archive_role(
        role.role_id, expected_version=role.version, actor=issued.admin
    )
    assert issued.visible() == issued.visible(by_id=True) == set()
    assert MENU_CHAT not in issued.verifier.authenticate_session(issued.session).permissions
    accounts.service.restore_role(
        role.role_id, expected_version=archived.version, actor=issued.admin
    )
    assert issued.visible() == issued.visible(by_id=True) == {"test-a"}


def test_concurrent_role_edit_cannot_restore_removed_target(
    accounts: Accounts, issued: IssuedKey
) -> None:
    from app.security.store import SecurityConflict

    role = accounts.role
    assert issued.visible() == {"test-a"}
    accounts.service.store.update_role(
        replace(role, agent_ids={"test-b"}), expected_version=role.version
    )
    with pytest.raises(SecurityConflict):
        issued.verifier.store.update_role(
            replace(role, display_name="別名"), expected_version=role.version
        )
    assert issued.visible() == set()
    assert issued.verifier.authenticate_session(issued.session).allowed_agent_ids == frozenset(
        {"test-b"}
    )


def test_password_change_revokes_both_sessions_but_keeps_scoped_key(
    accounts: Accounts, issued: IssuedKey
) -> None:
    login = accounts.reader.login_user_id
    _, second, _ = issued.verifier.login(login, accounts.password)
    new_password = secrets.token_urlsafe(24) + "aA2!"
    accounts.service.change_password(issued.owner, accounts.password, new_password)
    for token in (issued.session, second):
        with pytest.raises(SecurityApiError) as error:
            issued.verifier.authenticate_session(token)
        assert error.value.status_code == 401
    assert issued.verifier.login(login, new_password)[0].user_uuid == issued.owner.user_uuid
    assert issued.visible() == {"test-a"}


def test_failed_password_change_preserves_credentials(
    accounts: Accounts, issued: IssuedKey
) -> None:
    with pytest.raises(SecurityApiError) as error:
        accounts.service.change_password(
            issued.owner, secrets.token_urlsafe(24), secrets.token_urlsafe(24)
        )
    assert error.value.status_code == 400
    assert issued.verifier.authenticate_session(issued.session).user_uuid == issued.owner.user_uuid
    assert (
        issued.verifier.login(accounts.reader.login_user_id, accounts.password)[0].user_uuid
        == issued.owner.user_uuid
    )
    assert issued.visible() == {"test-a"}


def test_temporary_password_restricts_key_until_first_change(
    accounts: Accounts, issued: IssuedKey
) -> None:
    service = accounts.service
    user, temporary = service.reset_password(issued.owner.user_uuid, None, actor=issued.admin)
    with pytest.raises(SecurityApiError) as error:
        issued.verifier.authenticate_session(issued.session)
    assert error.value.status_code == 401
    principal, _, _ = service.login(user.login_user_id, temporary)
    issued.assert_blocked(403)
    service.change_password(principal, temporary, secrets.token_urlsafe(24) + "aA2!")
    assert issued.visible() == issued.visible(by_id=True) == {"test-a"}


def test_admin_revocation_while_disabled_survives_reactivation(
    accounts: Accounts, issued: IssuedKey
) -> None:
    issued.change_status(accounts, "DISABLED")
    issued.assert_blocked(403)
    accounts.service.revoke_api_key(issued.key_id, actor=issued.admin, any_user=True)
    issued.change_status(accounts, "ACTIVE")
    issued.assert_blocked(401)
    assert issued.verifier.list_api_keys(issued.owner) == []


def test_user_deletion_removes_only_owned_keys(accounts: Accounts, issued: IssuedKey) -> None:
    service = accounts.service
    other, _ = service.create_api_key(
        ApiKeyCreateRequest(name="製品共通", products=["agent"]), actor=issued.admin
    )
    issued.change_status(accounts, "DISABLED")
    service.delete_user(
        accounts.reader.user_uuid, expected_version=accounts.reader.version, actor=issued.admin
    )
    issued.assert_blocked(401)
    assert issued.verifier.list_api_keys(issued.owner) == []
    assert [k.key_id for k in issued.verifier.list_api_keys(issued.admin)] == [other.key_id]


@pytest.mark.parametrize("system_admin", [False, True], ids=["general", "legacy-admin"])
def test_first_registered_user_is_protected_only_with_the_system_admin_role(
    accounts: Accounts, system_admin: bool
) -> None:
    """最初に登録した一般のユーザーは、無効にすれば削除できる（#7259）。

    以前の版が作った、SYSTEM_ADMIN を持つ初期管理者は守り、ロールを外せば削除できる。
    """
    service, user, store = accounts.service, accounts.reader, OracleSecurityStore()
    peer, _, _ = service.login(accounts.peer.login_user_id, accounts.password)
    actor = replace(peer, role_codes=[SYSTEM_ADMIN_ROLE_CODE])
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        cursor.execute(
            "UPDATE PLATFORM_USERS SET CREATED_AT = TIMESTAMP '2000-01-01 00:00:00' "
            "WHERE USER_UUID=:id",
            id=user.user_uuid,
        )
        if system_admin:
            store._merge_system_admin_role(cursor)
            store._replace_user_roles(cursor, user.user_uuid, [SYSTEM_ADMIN_ROLE_ID])
        connection.commit()
    current = store.get_user(user.user_uuid)
    assert current is not None and current.is_bootstrap_admin is system_admin
    listed = {item.user_uuid: item.is_bootstrap_admin for item in store.list_users()}
    assert listed[user.user_uuid] is system_admin
    assert listed[accounts.peer.user_uuid] is False
    reset, password = service.reset_password(user.user_uuid, None, actor=actor)
    assert password and reset.force_password_change

    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        # 有効なシステム管理者が 1 人だけなら画面からは無効にできないので、直接無効にする。
        cursor.execute(
            "UPDATE PLATFORM_USERS SET STATUS='DISABLED' WHERE USER_UUID=:id", id=user.user_uuid
        )
        connection.commit()
    if system_admin:
        with pytest.raises(SecurityApiError) as exc:
            service.delete_user(user.user_uuid, expected_version=reset.version, actor=actor)
        assert exc.value.code == "SECURITY_USER_DELETE_PROTECTED"
        with pytest.raises(SecurityConflict, match="初期システム管理者"):
            store.delete_user(user.user_uuid, expected_version=reset.version)
        with connect_platform_oracle() as connection, connection.cursor() as cursor:
            store._replace_user_roles(cursor, user.user_uuid, [accounts.role.role_id])
            connection.commit()
    service.delete_user(user.user_uuid, expected_version=reset.version, actor=actor)
    assert store.get_user(user.user_uuid) is None


@pytest.mark.parametrize("layer", ["service", "store"])
def test_only_the_last_active_system_admin_is_protected_from_updates(
    accounts: Accounts, layer: str
) -> None:
    """無効にした管理者のロールは外せ、最後の有効な管理者は変えられない（#7279）。

    service の事前の判定と、lock の中の store の判定を別々に確かめる。
    """
    service, store = accounts.service, OracleSecurityStore()
    last, disabled, general = accounts.reader, accounts.peer, accounts.role.role_id
    peer, _, _ = service.login(disabled.login_user_id, accounts.password)
    # 操作する人は、DB の管理者の数に入らない構成管理者に当たる。
    actor = replace(peer, user_uuid=str(uuid4()), role_codes=[SYSTEM_ADMIN_ROLE_CODE])
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        store._merge_system_admin_role(cursor)
        for user in (last, disabled):
            store._replace_user_roles(cursor, user.user_uuid, [SYSTEM_ADMIN_ROLE_ID])
        cursor.execute(
            "UPDATE PLATFORM_USERS SET STATUS='DISABLED' WHERE USER_UUID=:id",
            id=disabled.user_uuid,
        )
        connection.commit()
    assert store.count_active_system_admins() == 1, "ほかに管理者がいない DB で流す"

    def change(user_uuid: str, status: str, role_ids: list[str]) -> UserRecord:
        user = store.get_user(user_uuid)
        assert user is not None
        if layer == "store":
            return store.update_user(
                user_uuid,
                expected_version=user.version,
                display_name=user.display_name,
                status=status,
                role_ids=role_ids,
            )
        return service.update_user(
            user_uuid,
            expected_version=user.version,
            display_name=user.display_name,
            status=status,
            role_ids=role_ids,
            actor=actor,
        )

    for status, role_ids in (("DISABLED", [SYSTEM_ADMIN_ROLE_ID]), ("ACTIVE", [general])):
        with pytest.raises((SecurityApiError, SecurityConflict), match="最後のシステム管理者"):
            change(last.user_uuid, status, role_ids)
    kept = store.get_user(last.user_uuid)
    assert kept is not None and (kept.status, kept.role_ids) == ("ACTIVE", [SYSTEM_ADMIN_ROLE_ID])

    demoted = change(disabled.user_uuid, "DISABLED", [general])
    assert (demoted.status, demoted.role_ids) == ("DISABLED", [general])


def test_peer_cannot_revoke_or_distinguish_another_users_key(
    accounts: Accounts, issued: IssuedKey
) -> None:
    peer, _, _ = accounts.service.login(accounts.peer.login_user_id, accounts.password)
    for key_id in (issued.key_id, uuid4().hex):
        with pytest.raises(SecurityApiError) as error:
            accounts.service.revoke_api_key(key_id, actor=peer)
        assert error.value.status_code == 404
    assert issued.visible() == {"test-a"}


def test_key_names_in_history_follow_ownership_and_deletion(
    accounts: Accounts, issued: IssuedKey
) -> None:
    peer, _, _ = accounts.service.login(accounts.peer.login_user_id, accounts.password)
    other, _ = accounts.service.create_api_key(
        ApiKeyCreateRequest(name="別のキー", products=["rag"]), actor=peer
    )
    ids = [issued.key_id, other.key_id]
    assert issued.verifier.api_key_names(peer, ids) == {other.key_id: other.name}
    assert issued.verifier.api_key_names(issued.admin, ids) == {
        issued.key_id: "製品共通",
        other.key_id: other.name,
    }
    accounts.service.revoke_api_key(issued.key_id, actor=issued.owner)
    assert issued.verifier.api_key_names(issued.admin, ids) == {other.key_id: other.name}


def test_reissued_same_name_key_does_not_reactivate_old_links(
    accounts: Accounts, issued: IssuedKey
) -> None:
    assert issued.visible(by_id=True) == {"test-a"}
    accounts.service.revoke_api_key(issued.key_id, actor=issued.owner)
    key, token = accounts.service.create_api_key(
        ApiKeyCreateRequest(
            name="製品共通", products=["agent"], resource_scopes={"agent": ["test-b"]}
        ),
        actor=issued.owner,
    )
    issued.assert_blocked(401)
    assert replace(issued, key_id=key.key_id, token=token).visible() == {"test-b"}


def test_expiry_blocks_existing_key_and_file_link(accounts: Accounts, issued: IssuedKey) -> None:
    assert issued.visible() == {"test-a"}
    with connect_platform_oracle() as connection, connection.cursor() as cursor:
        cursor.execute(
            "UPDATE PLATFORM_API_KEYS SET EXPIRES_AT = SYSTIMESTAMP - INTERVAL '1' MINUTE "
            "WHERE KEY_ID=:id",
            id=issued.key_id,
        )
        assert cursor.rowcount == 1
        connection.commit()
    issued.assert_blocked(401)
    assert (
        issued.verifier.authenticate_session(issued.session).user_uuid == accounts.reader.user_uuid
    )


def test_disallowed_products_cannot_use_agent_or_touch_usage(
    accounts: Accounts, issued: IssuedKey
) -> None:
    key, token = accounts.service.create_api_key(
        ApiKeyCreateRequest(name="別製品", products=["rag", "nl2sql"]), actor=issued.owner
    )
    replace(issued, key_id=key.key_id, token=token).assert_blocked(403)
    assert issued.visible(by_id=True) == {"test-a"}
    assert all(item.last_used_at is None for item in issued.verifier.list_api_keys(issued.owner))
    assert issued.visible() == {"test-a"}
    assert [
        item.key_id for item in issued.verifier.list_api_keys(issued.owner) if item.last_used_at
    ] == [issued.key_id]
