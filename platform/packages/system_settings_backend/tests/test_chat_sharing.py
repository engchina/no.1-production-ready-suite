"""会話の共有（D-7303）: 見える条件・相手の候補・上限・監査。会話の中身は製品のテストで確かめる。"""

from __future__ import annotations

from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from pr_backend_core.observability.audit_target import AuditTarget, audit_target_var

from pr_system_settings.auth.domain import Principal, RoleRecord, UserRecord
from pr_system_settings.auth.errors import SecurityApiError
from pr_system_settings.auth.migrations import PLATFORM_AUTH_DDL
from pr_system_settings.auth.service import AuthService
from pr_system_settings.auth.store import InMemoryAuthStore
from pr_system_settings.chat_sharing.records import (
    CHAT_SHARE_DDL,
    MAX_SHARED_USERS,
    ChatShare,
    ChatShareLimitExceeded,
    InMemoryChatShareStore,
)
from pr_system_settings.chat_sharing.router import build_chat_sharing_router
from pr_system_settings.chat_sharing.service import (
    CANDIDATE_LIMIT,
    ChatSharing,
    ShareSource,
    forget_chat_share,
    others_chat_forbidden,
)

SHARE = "synthetic.chat.share"
CHAT = "menu.chat"


@dataclass(slots=True)
class _Role(RoleRecord):
    permissions: set[str] = field(default_factory=set)


class _Service(AuthService):
    product_key = "rag"

    def _role_permissions(self, roles: Sequence[RoleRecord]) -> set[str]:
        return {code for role in roles for code in cast(_Role, role).permissions}


class _Product:
    """会話は {ID: (持ち主, 対象, 往復)}。"""

    share_permission = SHARE

    def __init__(self) -> None:
        self.chats: dict[str, tuple[str, list[str]]] = {"c1": ("owner", ["t1", "t2"])}
        self.blocked: Any = None

    def can_open(self, principal: Principal, target_id: str) -> bool:
        return principal.has_permission(CHAT) and principal.has_permission(target_id)

    async def source(
        self, principal: Principal, conversation_id: str, turn_id: str | None
    ) -> ShareSource | None:
        owner, turns = self.chats.get(conversation_id, ("", []))
        if owner != principal.user_uuid:
            if owner and principal.is_system_admin:
                raise others_chat_forbidden()
            return None
        return ShareSource("profile-a", "合成の会話", turns[-1] if turns else None, self.blocked)

    async def existing(self, shares: Sequence[ChatShare]) -> set[str]:
        return {item.conversation_id for item in shares} & self.chats.keys()


class _Api:
    def __init__(self) -> None:
        store = InMemoryAuthStore()
        self.store = store
        for role_id, permissions in {
            "chat": {CHAT, "profile-a"},
            "share": {SHARE},
            "other-profile": {CHAT, "profile-b"},
        }.items():
            store.roles[role_id] = _Role(
                role_id, role_id, role_id, "", False, False, 1, permissions
            )
        store.roles["admin"] = _Role("admin", "SYSTEM_ADMIN", "管理者", "", True, False, 1)
        self.add_user("owner", "chat", "share")
        self.add_user("viewer", "chat", department="合成部", group="第 1 係")
        self.add_user("nochat")
        self.add_user("elsewhere", "other-profile")
        self.add_user("admin", "admin")
        settings = SimpleNamespace(app_service_token_secret="", chat_history_days=90)
        self.service = _Service(store, cast(Any, settings))
        self.product = _Product()
        self.sharing = ChatSharing(lambda: self.service, self.product)
        self.audit = AuditTarget()
        app = FastAPI()

        @app.exception_handler(SecurityApiError)
        async def error(_request: Request, exc: SecurityApiError) -> JSONResponse:
            return JSONResponse({"code": exc.code}, exc.status_code)

        @app.middleware("http")
        async def audit(request: Request, call_next: Any) -> Any:
            self.audit = AuditTarget()
            token = audit_target_var.set(self.audit)
            try:
                return await call_next(request)
            finally:
                audit_target_var.reset(token)

        app.include_router(
            build_chat_sharing_router(
                sharing=self.sharing,
                get_settings=lambda: settings,
                current_principal=lambda request: self.principal(request.headers["x-user"]),
            )
        )
        self.client = TestClient(app)

    def principal(self, user: str) -> Principal:
        return self.service.principal_for_worker(user)

    def add_user(self, name: str, *roles: str, department: str = "", group: str = "") -> None:
        self.store.users[name] = UserRecord(
            user_uuid=name,
            login_user_id=f"{name}-id",
            display_name=f"利用者 {name}",
            password_hash="x",
            status="ACTIVE",
            force_password_change=False,
            failed_login_count=0,
            locked_until=None,
            version=1,
            role_ids=list(roles),
            department=department,
            group_name=group,
        )

    def call(self, user: str, method: str, path: str, **kwargs: Any) -> Any:
        return self.client.request(method, path, headers={"x-user": user}, **kwargs)

    def share(self, *users: str, by: str = "owner", chat: str = "c1") -> Any:
        return self.call(
            by,
            "POST",
            f"/chat-shares/{chat}/users",
            json={"user_uuids": list(users), "turn_id": "t2"},
        )

    def received(self, user: str) -> list[str]:
        data = self.call(user, "GET", "/shared-chats").json()["data"]
        assert data["total"] == len(data["items"])
        return [item["conversation_id"] for item in data["items"]]

    def opens(self, user: str, chat: str = "c1") -> bool:
        try:
            self.sharing.open(self.principal(user), chat)
        except SecurityApiError as exc:
            assert exc.status_code == 404
            return False
        return True


@pytest.fixture
def api() -> _Api:
    return _Api()


def test_only_the_chosen_person_sees_the_conversation(api: _Api) -> None:
    api.add_user("bystander", "chat")
    response = api.share("viewer")
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["users"] == [
        {
            "user_uuid": "viewer",
            "display_name": "利用者 viewer",
            "login_user_id": "viewer-id",
            "affiliation": "合成部 / 第 1 係",
        }
    ]
    assert (data["has_updates"], data["blocked"]) == (False, None)
    assert api.opens("viewer") and api.received("viewer") == ["c1"]
    assert not api.opens("bystander") and api.received("bystander") == []
    # 持ち主は自分の会話の API で読む。
    assert not api.opens("owner") and api.received("owner") == []
    item = api.call("viewer", "GET", "/shared-chats").json()["data"]["items"][0]
    assert (item["title"], item["owner_name"]) == ("合成の会話", "利用者 owner")


def test_revoking_hides_the_conversation_at_once(api: _Api) -> None:
    api.add_user("viewer2", "chat")
    api.share("viewer", "viewer2")
    assert api.call("owner", "DELETE", "/chat-shares/c1/users/viewer").json()["data"] is True
    assert not api.opens("viewer") and api.opens("viewer2")
    # もう一度取り消しても失敗しない。
    assert api.call("owner", "DELETE", "/chat-shares/c1/users/viewer").json()["data"] is False
    api.call("owner", "DELETE", "/chat-shares/c1/users/viewer2")
    assert api.service.chat_shares.get("c1") is None


def test_visibility_follows_the_current_accounts_and_permissions(api: _Api) -> None:
    api.share("viewer")
    users, roles = api.store.users, api.store.roles

    def hidden_while(change: Any, restore: Any) -> None:
        change()
        assert not api.opens("viewer")
        assert api.received("viewer") == []
        restore()
        assert api.opens("viewer")

    owner = users["owner"]
    hidden_while(
        lambda: setattr(owner, "status", "DISABLED"),
        lambda: setattr(owner, "status", "ACTIVE"),
    )
    hidden_while(lambda: users.pop("owner"), lambda: users.update(owner=owner))
    # 一時パスワードのままの持ち主。MCP の OAuth を有効にしても変わらない（#6022）。
    for issuer in ("", "https://idp.example.com"):
        cast(Any, api.service.settings).app_mcp_oauth_issuer = issuer
        hidden_while(
            lambda: setattr(owner, "force_password_change", True),
            lambda: setattr(owner, "force_password_change", False),
        )
    # 持ち主が「チャットの共有」を失う・見る人が対象の権限を失う。
    hidden_while(
        lambda: setattr(owner, "role_ids", ["chat"]),
        lambda: setattr(owner, "role_ids", ["chat", "share"]),
    )
    viewer = users["viewer"]
    hidden_while(
        lambda: setattr(viewer, "role_ids", ["other-profile"]),
        lambda: setattr(viewer, "role_ids", ["chat"]),
    )
    hidden_while(
        lambda: setattr(roles["share"], "archived", True),
        lambda: setattr(roles["share"], "archived", False),
    )


def test_deleted_conversation_leaves_the_list_and_the_mark_is_removed(api: _Api) -> None:
    api.share("viewer")
    del api.product.chats["c1"]
    assert api.received("viewer") == []
    forget_chat_share(lambda: api.service, "c1")
    assert not api.opens("viewer")


def test_others_cannot_share_and_system_admin_is_refused(api: _Api) -> None:
    assert api.share("admin", by="viewer").status_code == 404
    api.share("viewer")
    for method, path, body in (
        ("GET", "/chat-shares/c1", None),
        ("GET", "/chat-shares/c1/candidates?keyword=view", None),
        ("POST", "/chat-shares/c1/users", {"user_uuids": ["nochat"], "turn_id": "t2"}),
        ("POST", "/chat-shares/c1/refresh", {"turn_id": "t2"}),
        ("DELETE", "/chat-shares/c1/users/viewer", None),
    ):
        # 共有された人は再共有・取り消しもできない。
        assert api.call("viewer", method, path, json=body).status_code == 404, path
        assert api.call("admin", method, path, json=body).status_code == 403, path
    assert api.opens("viewer")


def test_candidates_are_limited_to_people_who_can_open_the_conversation(api: _Api) -> None:
    def names(keyword: str) -> list[str]:
        response = api.call(
            "owner", "GET", "/chat-shares/c1/candidates", params={"keyword": keyword}
        )
        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert set(data) == {"items", "has_more"}  # 総数は返さない
        for item in data["items"]:
            assert set(item) == {"user_uuid", "display_name", "login_user_id", "affiliation"}
        return [item["user_uuid"] for item in data["items"]]

    # 自分・チャットを使えない人・別のプロファイルだけの人・無効な人は出ない。
    api.add_user("disabled", "chat")
    api.store.users["disabled"].status = "DISABLED"
    assert names("利用者") == ["admin", "viewer"]
    assert names("合成部 view") == ["viewer"]
    assert names("第 1") == ["viewer"]
    for short in ("", " ", "v", " v ", "%"):
        assert names(short) == []
    assert names("%%") == names("__") == []
    api.share("viewer")
    assert names("合成部") == []  # もう見られる人は出さない


def test_candidates_never_return_everyone(api: _Api) -> None:
    for index in range(CANDIDATE_LIMIT + 5):
        api.add_user(f"many{index:02}", "chat")
    data = api.call("owner", "GET", "/chat-shares/c1/candidates?keyword=many").json()["data"]
    assert len(data["items"]) == CANDIDATE_LIMIT
    assert data["has_more"] is True


@pytest.mark.parametrize("user", ["nochat", "elsewhere", "owner", "missing"])
def test_people_who_cannot_open_it_are_refused_by_the_api(api: _Api, user: str) -> None:
    response = api.share("viewer", user)
    assert (response.status_code, response.json()["code"]) == (409, "CHAT_SHARE_USER_UNAVAILABLE")
    assert not api.opens("viewer")


@pytest.mark.parametrize(
    ("blocked", "status"), [("personal_documents", 409), ("no_answer", 409), ("unavailable", 503)]
)
def test_blocked_conversation_cannot_be_shared_but_can_be_revoked(
    api: _Api, blocked: str, status: int
) -> None:
    api.share("viewer")
    api.product.blocked = blocked
    api.add_user("viewer2", "chat")
    assert api.share("viewer2").status_code == status
    refresh = api.call("owner", "POST", "/chat-shares/c1/refresh", json={"turn_id": "t2"})
    assert refresh.status_code == status
    data = api.call("owner", "GET", "/chat-shares/c1").json()["data"]
    assert data["blocked"] == blocked and len(data["users"]) == 1
    assert api.call("owner", "DELETE", "/chat-shares/c1/users/viewer").status_code == 200


def test_range_moves_only_by_refresh(api: _Api) -> None:
    api.share("viewer")
    api.product.chats["c1"] = ("owner", ["t1", "t2", "t3"])
    api.add_user("viewer2", "chat")
    data = api.share("viewer2").json()["data"]
    assert data["has_updates"] is True
    assert api.sharing.open(api.principal("viewer2"), "c1")[0].last_turn_id == "t2"
    refreshed = api.call("owner", "POST", "/chat-shares/c1/refresh", json={"turn_id": "t3"})
    assert refreshed.json()["data"]["has_updates"] is False
    assert api.sharing.open(api.principal("viewer"), "c1")[0].last_turn_id == "t3"
    api.product.chats["c2"] = ("owner", ["x"])
    missing = api.call("owner", "POST", "/chat-shares/c2/refresh", json={"turn_id": "x"})
    assert missing.status_code == 409


def test_the_history_period_applies_to_the_list(api: _Api) -> None:
    api.share("viewer")
    store = cast(InMemoryChatShareStore, api.service.chat_shares)
    old = replace(store._shares["c1"], shared_at=datetime.now(UTC) - timedelta(days=91))
    store._shares["c1"] = old
    assert api.received("viewer") == []


def test_limit_is_kept_even_for_parallel_additions() -> None:
    store = InMemoryChatShareStore()
    share = ChatShare("c", "owner", "p", "名前", "t")

    def add(index: int) -> bool:
        try:
            store.add(share, [f"u{index}"])
        except ChatShareLimitExceeded:
            return False
        return True

    with ThreadPoolExecutor(8) as pool:
        added = sum(pool.map(add, range(MAX_SHARED_USERS + 20)))
    assert added == len(store.user_uuids("c")) == MAX_SHARED_USERS
    store.add(share, store.user_uuids("c"))  # もういる人だけなら上限に当たらない


def test_limit_is_refused_by_the_api(api: _Api) -> None:
    for index in range(MAX_SHARED_USERS):
        api.add_user(f"many{index:02}", "chat")
    assert api.share(*[f"many{index:02}" for index in range(MAX_SHARED_USERS)]).status_code == 200
    response = api.share("viewer")
    assert (response.status_code, response.json()["code"]) == (409, "CHAT_SHARE_LIMIT_EXCEEDED")
    too_many = [f"x{index}" for index in range(MAX_SHARED_USERS + 1)]
    assert api.share(*too_many).status_code == 422


def test_audit_target_has_ids_only(api: _Api) -> None:
    api.share("viewer")
    assert (api.audit.target_id, api.audit.target_name) == ("c1", "viewer")
    api.call("owner", "POST", "/chat-shares/c1/refresh", json={"turn_id": "t2"})
    assert (api.audit.target_id, api.audit.target_name) == ("c1", "")
    api.call("owner", "DELETE", "/chat-shares/c1/users/viewer")
    assert (api.audit.target_id, api.audit.target_name) == ("c1", "viewer")


def test_ddl_is_registered_and_only_adds_objects() -> None:
    assert all(statement in PLATFORM_AUTH_DDL for statement in CHAT_SHARE_DDL)
    assert all(statement.strip().startswith("CREATE ") for statement in CHAT_SHARE_DDL)
