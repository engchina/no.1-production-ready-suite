"""外部の MCP クライアントの OAuth の access token（3 製品共通。#6022）。鍵は合成。"""

from __future__ import annotations

import hmac
import json
import threading
import time
from collections.abc import Iterator
from contextlib import nullcontext
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from jwt.utils import base64url_encode
from test_auth import _admin, _grant, _ProductService, _service

from pr_system_settings.auth import oauth
from pr_system_settings.auth.api_keys import ApiKeyCreateRequest, api_key_rate_limiter
from pr_system_settings.auth.dependencies import authorize_request
from pr_system_settings.auth.domain import FIXED_ADMIN_LOGIN_USER_ID, LOCAL_DEBUG_USER_UUID
from pr_system_settings.auth.errors import SecurityApiError
from pr_system_settings.auth.oauth import (
    OAUTH_TOKEN_INVALID_CODE,
    OAUTH_UNAVAILABLE_CODE,
    install_mcp_oauth_metadata,
    mcp_oauth_config,
)
from pr_system_settings.auth.service import API_KEY_RATE_LIMITED_CODE
from pr_system_settings.auth.service_token import issue_service_token
from pr_system_settings.auth.store import InMemoryAuthStore

ISSUER = "https://idp.example.com/realms/test"
BASE = "https://suite.example.com"
RESOURCE = f"{BASE}/rag/api/mcp"
METADATA = f"{BASE}/.well-known/oauth-protected-resource/rag/api/mcp"
SECRET = "s" * 40
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _jwk(key: rsa.RSAPrivateKey, kid: str, use: str = "sig") -> dict[str, Any]:
    data = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    return {**data, "kid": kid, "use": use, "alg": "RS256"}


class _Idp:
    """認可サーバーの案内と公開鍵の応答（通信しない）。"""

    def __init__(self) -> None:
        self.issuer = ISSUER
        self.keys = [_jwk(KEY, "k1")]
        self.fetches = 0
        self.down = False

    def fetch(self, url: str) -> dict[str, Any]:
        self.fetches += 1
        if self.down:
            raise OSError("down")
        if url == f"{ISSUER}/.well-known/openid-configuration":
            return {"issuer": self.issuer, "jwks_uri": f"{ISSUER}/jwks"}
        assert url == f"{ISSUER}/jwks"
        return {"keys": self.keys}


@pytest.fixture
def idp(monkeypatch: pytest.MonkeyPatch) -> Iterator[_Idp]:
    server = _Idp()
    monkeypatch.setattr(oauth, "_fetch_json", server.fetch)
    oauth._provider.cache_clear()
    api_key_rate_limiter.reset()
    yield server
    oauth._provider.cache_clear()
    api_key_rate_limiter.reset()


def _enable(service: _ProductService, **overrides: Any) -> None:
    values = {
        "app_mcp_oauth_issuer": ISSUER,
        "app_public_base_url": BASE,
        "app_service_token_secret": SECRET,
        **overrides,
    }
    for name, value in values.items():
        setattr(service.settings, name, value)


def _user(service: _ProductService, store: InMemoryAuthStore, login: str = "searcher") -> str:
    """`menu.search` を持つ、初回のパスワード変更が済んでいない利用者（D-6022 の 9）。"""
    admin = _admin(service)
    role = service.create_role(
        role_code=f"R_{login.upper()}", display_name=login, description="", actor=admin
    )
    _grant(store, "rag", role.role_id, "menu.search")
    user, _ = service.create_user(
        login_user_id=login,
        display_name=login,
        role_ids=[role.role_id],
        temporary_password="Kq7#Lomber!Vt29",
        actor=admin,
    )
    assert user.force_password_change
    return user.user_uuid


def _token(key: Any = KEY, *, kid: str | None = "k1", alg: str = "RS256", **claims: Any) -> str:
    now = int(time.time())
    payload = {
        "iss": ISSUER,
        "aud": RESOURCE,
        "exp": now + 300,
        "sub": "idp-subject",
        "azp": "test-client",
        "preferred_username": "searcher",
        **claims,
    }
    payload = {name: value for name, value in payload.items() if value is not None}
    return jwt.encode(payload, key, algorithm=alg, headers={"kid": kid} if kid else None)


def _client(service: _ProductService, *, local: bool = False, service_tokens: bool = True) -> Any:
    """`/api/mcp`（MCP の入口）と `/api/other`（画面の API）だけの app。"""
    settings = SimpleNamespace(
        local_debug_enabled=local,
        app_auth_enabled=True,
        app_auth_session_cookie_name="s",
        app_auth_csrf_cookie_name="c",
    )
    local_user: Any = SimpleNamespace(user_uuid=LOCAL_DEBUG_USER_UUID, permissions=set())
    app = FastAPI()

    async def run_sync(call: Any, *args: Any) -> Any:
        return call(*args)

    async def guard(request: Request) -> Any:
        async with authorize_request(
            request,
            settings=settings,
            service=service,
            run_sync=run_sync,
            permission_for_route=lambda _method, _path: None,
            public_paths=(),
            authenticated_without_permission=(),
            local_debug_principal=lambda: local_user,
            enter_actor=lambda _principal: nullcontext(),
            exit_actor=lambda _token: None,
            service_token_paths={"/mcp"} if service_tokens else (),
            service_token_audience="rag",
            api_key_paths={"/mcp"},
        ):
            yield

    @app.exception_handler(SecurityApiError)
    async def on_error(_request: Request, exc: SecurityApiError) -> JSONResponse:
        return JSONResponse({"code": exc.code}, exc.status_code, headers=exc.headers)

    @app.post("/api/mcp", dependencies=[Depends(guard)])
    @app.post("/api/other", dependencies=[Depends(guard)])
    async def endpoint(request: Request) -> dict[str, Any]:
        key = getattr(request.state, "api_key", None)
        return {
            "user": request.state.principal.user_uuid,
            "permissions": sorted(request.state.principal.permissions),
            "key_id": getattr(key, "key_id", None),
            "key_name": getattr(key, "name", None),
        }

    install_mcp_oauth_metadata(app, product="rag", get_settings=lambda: service.settings)
    return TestClient(app)


def _post(client: TestClient, token: str | None, path: str = "/api/mcp", **headers: str) -> Any:
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    return client.post(path, headers=headers)


@pytest.mark.parametrize("service_tokens", [True, False], ids=["rag-nl2sql", "agent"])
def test_token_runs_as_the_matching_user_with_current_role(idp: _Idp, service_tokens: bool) -> None:
    service, store = _service()
    _enable(service)
    user_uuid = _user(service, store)
    client = _client(service, service_tokens=service_tokens)

    # ログインユーザー ID は大文字小文字を区別しない（画面のログインと同じ）。aud は配列でもよい。
    response = _post(client, _token(preferred_username="Searcher", aud=["other", RESOURCE]))

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["user"], body["permissions"]) == (user_uuid, ["menu.search"])
    # 外部のクライアントとして扱われ、監査ログにクライアントの名前が残る。
    assert body["key_name"] == "OAuth（test-client）"
    assert body["key_id"].startswith(f"oauth:{user_uuid}:")
    # 公開鍵は使い回す（呼び出しごとに認可サーバーへ問い合わせない）。
    fetched = idp.fetches
    assert _post(client, _token()).status_code == 200
    assert idp.fetches == fetched


_NOW = int(time.time())
_REJECTED: dict[str, Any] = {
    "other-signature": lambda: _token(OTHER_KEY),
    "expired": lambda: _token(exp=_NOW - 600),
    "no-expiry": lambda: _token(exp=None),
    "other-issuer": lambda: _token(iss="https://evil.example.com"),
    "other-product": lambda: _token(aud=f"{BASE}/nl2sql/api/mcp"),
    "no-audience": lambda: _token(aud=None),
    "unknown-key": lambda: _token(kid="unknown"),
    "unknown-user": lambda: _token(preferred_username="nobody"),
    "no-user-claim": lambda: _token(preferred_username=None),
    "user-claim-not-string": lambda: _token(preferred_username=["searcher"]),
    "fixed-admin": lambda: _token(preferred_username=FIXED_ADMIN_LOGIN_USER_ID.upper()),
    "unsigned": lambda: _token(None, alg="none"),
    "not-a-jwt": lambda: "opaque-token",
}


@pytest.mark.parametrize("name", _REJECTED)
def test_rejected_tokens_get_401_and_the_metadata_url(idp: _Idp, name: str) -> None:
    service, store = _service()
    _enable(service)
    _user(service, store)
    response = _post(_client(service), _REJECTED[name]())
    assert (response.status_code, response.json()["code"]) == (401, OAUTH_TOKEN_INVALID_CODE)
    assert response.headers["WWW-Authenticate"] == (
        f'Bearer error="invalid_token", resource_metadata="{METADATA}"'
    )


def test_shared_secret_token_signed_with_the_public_key_is_not_accepted(idp: _Idp) -> None:
    """公開鍵を共通鍵に見立てた HS256 の token（algorithm confusion）は通らない。"""
    assert not [name for name in oauth.OAUTH_ALGORITHMS if name == "none" or name.startswith("HS")]
    service, store = _service()
    _enable(service)
    _user(service, store)
    # PyJWT は公開鍵を共通鍵として受け取らないので、署名を手で作る。
    pem = KEY.public_key().public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo)
    header = base64url_encode(json.dumps({"alg": "HS256", "typ": "JWT", "kid": "k1"}).encode())
    signed = header + b"." + _token().split(".")[1].encode()
    token = b".".join([signed, base64url_encode(hmac.digest(pem, signed, "sha256"))]).decode()
    for service_tokens in (True, False):
        assert _post(_client(service, service_tokens=service_tokens), token).status_code == 401


def test_disabled_user_is_rejected_on_the_next_call(idp: _Idp) -> None:
    service, store = _service()
    _enable(service)
    user_uuid = _user(service, store)
    client = _client(service)
    assert _post(client, _token()).status_code == 200
    user = store.get_user(user_uuid)
    assert user is not None
    store.update_user(
        user_uuid,
        expected_version=user.version,
        display_name=user.display_name,
        status="DISABLED",
        role_ids=user.role_ids,
    )
    assert _post(client, _token()).status_code == 401


def test_other_credentials_keep_working_and_other_apis_stay_closed(idp: _Idp) -> None:
    service, store = _service()
    _enable(service)
    _user(service, store)
    admin = _admin(service)
    client = _client(service)
    # サービストークン（Agent → RAG / NL2SQL）。
    internal = issue_service_token(SECRET, subject=admin.user_uuid, audience="rag", issuer="agent")
    assert _post(client, internal).json()["key_id"] is None
    # MCP 以外の API では OAuth の token を読まない（Cookie の認証のまま。案内も付けない）。
    other = _post(client, _token(), "/api/other")
    assert (other.status_code, "WWW-Authenticate" in other.headers) == (401, False)
    # token の無い MCP の呼び出しは、認可サーバーを案内する。
    missing = _post(client, None)
    assert missing.status_code == 401
    assert missing.headers["WWW-Authenticate"] == f'Bearer resource_metadata="{METADATA}"'
    # API Gateway 経由では、届かない案内の URL を出さない。
    gateway = _post(client, None, **{"X-Prs-Mcp-Public-Url": "https://gw.example.com/x"})
    assert gateway.headers["WWW-Authenticate"] == "Bearer"


def test_api_key_rule_for_first_password_change_is_unchanged(idp: _Idp) -> None:
    """OAuth を有効にしても、初回のパスワード変更が済んでいない利用者の API キーは使えない。"""
    service, store = _service()
    _enable(service)
    actor = service.principal_for_worker(_user(service, store))
    request = ApiKeyCreateRequest.model_validate({"name": "k", "products": ["rag"]})
    _, key = service.create_api_key(request, actor=actor)
    assert _post(_client(service), key).status_code == 403


@pytest.mark.parametrize("enabled", [True, False], ids=["enabled", "disabled"])
def test_run_started_with_oauth_can_call_the_other_products(idp: _Idp, enabled: bool) -> None:
    """Agent が Run の利用者として RAG / NL2SQL を呼ぶときも、初回のパスワード変更を求めない。

    OAuth が無効なら、今までどおり 403。
    """
    service, store = _service()
    _enable(service, app_mcp_oauth_issuer=ISSUER if enabled else "")
    user_uuid = _user(service, store)
    internal = issue_service_token(SECRET, subject=user_uuid, audience="rag", issuer="agent")
    response = _post(_client(service), internal)
    assert response.status_code == (200 if enabled else 403)


def test_disabled_oauth_changes_nothing(idp: _Idp) -> None:
    service, store = _service()
    _enable(service, app_mcp_oauth_issuer=" ")
    user_uuid = _user(service, store)
    client = _client(service)
    response = _post(client, _token())
    assert (response.status_code, idp.fetches) == (401, 0)
    assert "WWW-Authenticate" not in response.headers
    assert client.get("/.well-known/oauth-protected-resource/rag/api/mcp").status_code == 404
    with pytest.raises(SecurityApiError):
        service.principal_for_worker(user_uuid)


def test_local_mode_checks_a_given_token(idp: _Idp) -> None:
    service, store = _service()
    _enable(service)
    user_uuid = _user(service, store)
    client = _client(service, local=True)
    assert _post(client, None).json()["user"] == LOCAL_DEBUG_USER_UUID
    assert _post(client, _token()).json()["user"] == user_uuid
    assert _post(client, _token(OTHER_KEY)).status_code == 401


def test_calls_are_limited_per_user_and_client(idp: _Idp) -> None:
    service, store = _service()
    _enable(service, app_api_key_calls_per_minute=1)
    _user(service, store)
    client = _client(service)
    assert _post(client, _token()).status_code == 200
    limited = _post(client, _token())
    assert (limited.status_code, limited.json()["code"]) == (429, API_KEY_RATE_LIMITED_CODE)
    assert int(limited.headers["Retry-After"]) >= 1
    assert _post(client, _token(azp="another-client")).status_code == 200


def test_issued_file_urls_check_the_user_again(idp: _Idp) -> None:
    """OAuth で作ったファイルの URL は、記録の ID から利用者を確かめ直す（#6484・#7268）。"""
    service, store = _service()
    _enable(service)
    user_uuid = _user(service, store)
    key_id = _post(_client(service), _token()).json()["key_id"]

    def read(target: str) -> Any:
        return service.principal_for_api_key(
            target, local_principal=lambda: _admin(service), local_enabled=False
        )

    principal, record = read(key_id)
    assert (principal.user_uuid, record.key_id) == (user_uuid, key_id)
    with pytest.raises(SecurityApiError) as unknown:
        read(f"oauth:{'0' * 36}:{'0' * 16}")
    assert unknown.value.status_code == 401
    _enable(service, app_mcp_oauth_issuer="")
    with pytest.raises(SecurityApiError) as disabled:
        read(key_id)
    assert disabled.value.status_code == 401


# ---- 設定と公開鍵 --------------------------------------------------------------------


def test_audiences_are_kept_per_product() -> None:
    settings = SimpleNamespace(
        app_mcp_oauth_issuer=ISSUER,
        app_public_base_url=f"{BASE}/",
        app_mcp_oauth_audiences="rag=https://gw.example.com/suite/rag/api/mcp, nl2sql=n, bad, x=y",
    )
    rag = mcp_oauth_config(settings, "rag")
    nl2sql = mcp_oauth_config(settings, "nl2sql")
    assert rag is not None and nl2sql is not None
    assert rag.audiences == (RESOURCE, "https://gw.example.com/suite/rag/api/mcp")
    assert nl2sql.audiences == (f"{BASE}/nl2sql/api/mcp", "n")
    assert rag.metadata_url == METADATA


def test_metadata_names_the_resource_and_the_issuer(idp: _Idp) -> None:
    service, _ = _service()
    _enable(service)
    response = _client(service).get("/.well-known/oauth-protected-resource/rag/api/mcp")
    assert response.json() == {
        "resource": RESOURCE,
        "authorization_servers": [ISSUER],
        "scopes_supported": ["openid", "profile"],
        "bearer_methods_supported": ["header"],
    }


@pytest.mark.parametrize(
    "overrides",
    [
        {"app_mcp_oauth_issuer": "http://idp.example.com"},
        {"app_public_base_url": ""},
    ],
    ids=["issuer-not-https", "no-audience"],
)
def test_incomplete_settings_are_503(idp: _Idp, overrides: dict[str, str]) -> None:
    service, store = _service()
    _enable(service, **overrides)
    _user(service, store)
    response = _post(_client(service), _token())
    assert (response.status_code, response.json()["code"]) == (503, OAUTH_UNAVAILABLE_CODE)


@pytest.mark.parametrize("failure", ["down", "other-issuer", "encryption-key-only"])
def test_unusable_provider_is_503(idp: _Idp, failure: str) -> None:
    service, store = _service()
    _enable(service)
    _user(service, store)
    if failure == "down":
        idp.down = True
    elif failure == "other-issuer":
        idp.issuer = "https://evil.example.com"
    else:
        idp.keys = [_jwk(KEY, "k1", use="enc")]
    assert _post(_client(service), _token()).status_code == 503


def test_token_issuer_can_differ_from_the_provider_url(idp: _Idp) -> None:
    """URL と発行元が違う認可サーバー（OCI IAM など）は、書いた発行元だけを認める。"""
    shared = "https://identity.example.com/"
    idp.issuer = shared
    service, store = _service()
    _enable(service, app_mcp_oauth_token_issuer=shared)
    _user(service, store)
    client = _client(service)
    assert _post(client, _token(iss=shared)).status_code == 200
    assert _post(client, _token(iss=ISSUER)).status_code == 401
    # 案内するのは、クライアントが接続できる認可サーバーの URL。
    metadata = client.get("/.well-known/oauth-protected-resource/rag/api/mcp").json()
    assert metadata["authorization_servers"] == [ISSUER]
    # 書いた値とも URL とも違う発行元の案内は信じない。
    oauth._provider.cache_clear()
    idp.issuer = "https://evil.example.com"
    assert _post(client, _token(iss=shared)).status_code == 503


def test_keys_are_refetched_for_rotation_but_not_on_every_unknown_key(idp: _Idp) -> None:
    now = [1000.0]
    provider = oauth._Provider(ISSUER, "", clock=lambda: now[0])
    assert provider.signing_key("k1")[0] == ISSUER
    fetched = idp.fetches
    idp.keys = [_jwk(OTHER_KEY, "k2")]
    # 直後の知らない鍵では取り直さない（token を送るだけで問い合わせを増やせない）。
    for _ in range(5):
        with pytest.raises(SecurityApiError):
            provider.signing_key("k2")
    assert idp.fetches == fetched
    now[0] += oauth._KEYS_RETRY_INTERVAL
    assert provider.signing_key("k2")[1].key_id == "k2"
    # 認可サーバーが止まっても、しばらくは今の鍵で確かめる。古くなりすぎたら使わない。
    idp.down = True
    now[0] += oauth._KEYS_TTL
    assert provider.signing_key("k2")[1].key_id == "k2"
    now[0] += oauth._KEYS_MAX_AGE
    with pytest.raises(SecurityApiError) as stale:
        provider.signing_key("k2")
    assert stale.value.status_code == 503


def test_fetch_refuses_urls_that_are_not_https() -> None:
    for url in ("http://idp.example.com/x", "file:///etc/passwd", ""):
        with pytest.raises(ValueError):
            oauth._fetch_json(url)


def test_slow_provider_does_not_block_other_calls(
    idp: _Idp, monkeypatch: pytest.MonkeyPatch
) -> None:
    """取り直しの間も、持っている鍵はすぐ使え、知らない鍵は待たせずに 503 で返す。"""
    now = [1000.0]
    provider = oauth._Provider(ISSUER, "", clock=lambda: now[0])
    provider.signing_key("k1")
    now[0] += oauth._KEYS_TTL
    started, release = threading.Event(), threading.Event()

    def slow(url: str) -> dict[str, Any]:
        started.set()
        assert release.wait(10)
        return idp.fetch(url)

    monkeypatch.setattr(oauth, "_fetch_json", slow)
    fetching = threading.Thread(target=provider.signing_key, args=("k1",))
    fetching.start()
    try:
        assert started.wait(10)
        # 通信はまだ終わっていない（待つ実装なら、ここで止まって release の時間切れになる）。
        assert provider.signing_key("k1")[1].key_id == "k1"
        with pytest.raises(SecurityApiError) as unknown:
            provider.signing_key("k2")
        assert unknown.value.status_code == 503
        assert fetching.is_alive()
    finally:
        release.set()
        fetching.join(10)
    with pytest.raises(SecurityApiError) as after:
        provider.signing_key("k2")
    assert after.value.status_code == 401


def test_fetch_does_not_follow_redirects() -> None:
    paths: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            paths.append(self.path)
            self.send_response(302 if self.path == "/moved" else 200)
            self.send_header("Location", "/target")
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, format: str, *args: Any) -> None:
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{server.server_port}"
        assert oauth._fetch_json(f"{base}/ok") == {}
        with pytest.raises(OSError):
            oauth._fetch_json(f"{base}/moved")
    finally:
        server.shutdown()
        server.server_close()
    assert paths == ["/ok", "/moved"]
