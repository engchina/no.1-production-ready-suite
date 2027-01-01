"""合成の利用者と実 HTTP のクライアント。製品間でアプリのコードや DB を共有しない。"""

from __future__ import annotations

import json
import os
from dataclasses import replace
from importlib import import_module
from pathlib import Path
from typing import Any, Protocol

# 各製品の仮想環境に入っている共通パッケージを使う。
httpx = import_module("httpx")
domain = import_module("pr_system_settings.auth.domain")
api_keys = import_module("pr_system_settings.auth.api_keys")
tokens = import_module("pr_system_settings.auth.service_token")


# 同時に操作する 10 人（#7633）。権限は role-worker にまとめ、各製品の検査用サーバーが広げる。
WORKERS = tuple(f"worker-{number}" for number in range(1, 11))


class Response(Protocol):
    status_code: int

    def raise_for_status(self) -> Any: ...
    def json(self) -> Any: ...


def shared_dir() -> Path:
    return Path(os.environ["BOUNDARY_DIR"])


def keys() -> dict[str, str]:
    return dict(json.loads(os.environ["BOUNDARY_KEYS"]))


def seed(service: Any, role_class: Any, **options: Any) -> None:
    """各プロセスで同じ一時キーのハッシュを登録する。利用者と権限は実際の認証層が毎回読む。"""
    global _service
    store = service.store
    store._ensure_system_admin_role()
    digest = service._hash_password(os.environ["BOUNDARY_PASSWORD"])
    for uid in ("reader", "peer", "admin", *WORKERS):
        role_id = domain.SYSTEM_ADMIN_ROLE_ID
        if uid in WORKERS:
            role_id = "role-worker"
        elif uid != "admin":
            role_id = "role-" + uid
        if role_id != domain.SYSTEM_ADMIN_ROLE_ID and store.get_role(role_id) is None:
            fields = options.copy()
            if uid == "peer" and "knowledge_base_ids" in fields:
                fields["knowledge_base_ids"] = {"kb-1"}
            store.create_role(
                role_class(
                    role_id=role_id,
                    role_code=role_id.removeprefix("role-").upper(),
                    display_name=role_id.removeprefix("role-"),
                    description="合成検査",
                    is_built_in=False,
                    archived=False,
                    version=1,
                    **fields,
                )
            )
        store.create_user(
            domain.UserRecord(
                user_uuid=uid,
                login_user_id="test-" + uid,
                display_name=uid,
                password_hash=digest,
                status="ACTIVE",
                force_password_change=False,
                failed_login_count=0,
                locked_until=None,
                version=1,
                role_ids=[role_id],
            )
        )
    for label, token in keys().items():
        service.api_key_store.create(
            api_keys.ApiKeyRecord(
                key_id=token.split("_")[1],
                name=label,
                token_prefix=token[:26],
                token_hash=api_keys.hash_api_key(token),
                owner_user_uuid=label if label in ("reader", "peer", "admin") else "reader",
                products=["agent"]
                if label == "limited"
                else ["agent", "rag"]
                if label == "pair"
                else ["rag", "nl2sql", "agent"],
                resource_scopes={"agent": ["unassigned"]} if label == "scoped" else {},
            )
        )
    _service = service


_service: Any = None


def apply_changes(product: str) -> None:
    """テスト用の管理 API は作らず、次の要求の前に一度だけ変更する。"""
    flag = shared_dir() / "revoke-kb-rag"
    if product == "rag" and flag.exists():
        flag.unlink()
        store = _service.store
        role = store.get_role("role-reader")
        store.update_role(replace(role, knowledge_base_ids={"kb-1"}), expected_version=role.version)


class Client:
    def __init__(self) -> None:
        self.dir = shared_dir()
        self.pids: dict[str, int] = {}

    def url(self, product: str) -> str:
        return str(json.loads(os.environ["BOUNDARY_URLS"])[product])

    def token(
        self, product: str, user: str = "reader", *, profiles: list[str] | None = None
    ) -> str:
        return str(
            tokens.issue_service_token(
                os.environ["PLATFORM_SERVICE_TOKEN_SECRET"],
                subject=user,
                audience=product,
                issuer="agent",
                profile_ids=profiles,
            )
        )

    def revoke_kb(self) -> None:
        (self.dir / "revoke-kb-rag").touch()

    def rpc(self, product: str, method: str, params: dict[str, Any], token: str) -> Response:
        response: Response = httpx.post(
            self.url(product) + "/api/mcp",
            trust_env=False,
            timeout=45,
            headers={"Authorization": "Bearer " + token} if token else {},
            json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
        )

        return response

    def call(
        self,
        name: str,
        args: dict[str, Any],
        *,
        product: str,
        user: str = "reader",
        auth: str | None = None,
        token: str | None = None,
    ) -> dict[str, Any]:
        if token is None:
            token = (
                keys()[user]
                if (auth or ("key" if product == "agent" else "service")) == "key"
                else self.token(product, user)
            )
        res = self.rpc(product, "tools/call", {"name": name, "arguments": args}, token)
        res.raise_for_status()
        data: dict[str, Any] = res.json()
        assert data["id"] == 1 and data["jsonrpc"] == "2.0"
        return data
