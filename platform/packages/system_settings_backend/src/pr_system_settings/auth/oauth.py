"""外部の MCP クライアントの OAuth 2.1 の access token（3 製品共通。#6022・D-6022）。

Suite はリソースサーバーだけを受け持ち、token は外部の OIDC の認可サーバー（OCI IAM の Identity
Domains・Keycloak など）1 つが発行する。ここでは設定の読み取り、公開鍵の取得、署名・発行元・宛先・
期限の検証、クライアントへの案内（RFC 9728）を行う。利用者との対応づけと権限は `AuthService`。

- 設定（共通 `.env`）: `PLATFORM_MCP_OAUTH_ISSUER`（空なら OAuth は無効）・
  `PLATFORM_MCP_OAUTH_TOKEN_ISSUER`（token の `iss` が上の URL と違うときだけ）・
  `PLATFORM_MCP_OAUTH_USER_CLAIM`・`PLATFORM_MCP_OAUTH_AUDIENCES`。
- 宛先は製品ごと。`PLATFORM_PUBLIC_BASE_URL` から決まる MCP の URL と、設定に書いた値だけを認める。
  要求の Host からは決めない（呼び出し元が書けるため、別の宛先の token を通してしまう）。
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache
from http.client import HTTPException
from typing import Any
from urllib.parse import urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, build_opener

import jwt
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .api_keys import (
    API_KEY_PRODUCTS,
    GATEWAY_MCP_URL_HEADER,
    ApiKeyRecord,
    normalize_public_base_url,
)
from .errors import SecurityApiError

logger = logging.getLogger(__name__)

OAUTH_TOKEN_INVALID_CODE = "SECURITY_OAUTH_TOKEN_INVALID"  # nosec B105 - エラーコード
OAUTH_UNAVAILABLE_CODE = "SECURITY_OAUTH_UNAVAILABLE"
# nosec B105 は、名前に TOKEN のある文言（秘密ではない）。
OAUTH_TOKEN_INVALID_MESSAGE = "OAuth のトークンを確認できません。もう一度サインインしてください。"  # nosec B105
OAUTH_TOKEN_EXPIRED_MESSAGE = (
    "OAuth のトークンの有効期限が切れています。もう一度サインインしてください。"  # nosec B105
)
OAUTH_USER_UNKNOWN_MESSAGE = (
    "OAuth のトークンの利用者は、このシステムに登録されていないか、無効です。"
    "管理者に確認してください。"
)
DEFAULT_MCP_OAUTH_USER_CLAIM = "preferred_username"
PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource"
# クライアントに要求してもらう scope（利用者の名前の claim を出す OIDC の標準）。書かないと、認可
# サーバーの全部の scope を要求して断られるクライアントがある（MCP の Python SDK と Keycloak）。
# 権限は Suite のロールで決め、token の scope は見ない。
OAUTH_SCOPES = ("openid", "profile")
# 公開鍵で確かめる署名だけを認める（共通鍵の HS* と `none` は通さない）。
OAUTH_ALGORITHMS = (
    *("RS256", "RS384", "RS512", "PS256", "PS384", "PS512"),
    *("ES256", "ES384", "ES512", "EdDSA"),
)
OAUTH_LEEWAY_SECONDS = 30
# 公開鍵を持ち続ける時間。過ぎたら取り直し、取れなければ `_KEYS_MAX_AGE` までは今の鍵を使う。
_KEYS_TTL = 3600.0
_KEYS_MAX_AGE = 24 * 3600.0
# 知らない鍵の番号・取得の失敗で取り直す間隔の下限（token を送るだけで認可サーバーへ
# 何度も問い合わせさせない）。
_KEYS_RETRY_INTERVAL = 30.0
_FETCH_TIMEOUT_SECONDS = 5
_FETCH_MAX_BYTES = 1024 * 1024
# 通信（URLError・時間切れは OSError）・JSON・鍵の形の誤り。どれも「鍵を取れなかった」とする。
_FETCH_ERRORS = (OSError, HTTPException, ValueError, TypeError, KeyError, jwt.PyJWTError)
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
# OAuth の呼び出しの `ApiKeyRecord.key_id`（`oauth:<利用者>:<クライアントの hash>`）。保存する
# キーの ID（16 進 16 文字）とは形が違うので、重ならない。
_RECORD_ID = re.compile(r"^oauth:([A-Za-z0-9-]{1,64}):[0-9a-f]{16}$")
_CLIENT_NAME_MAX_CHARS = 80


def _unavailable(message: str) -> SecurityApiError:
    return SecurityApiError(503, message, code=OAUTH_UNAVAILABLE_CODE, retryable=True)


def _invalid(message: str = OAUTH_TOKEN_INVALID_MESSAGE) -> SecurityApiError:
    return SecurityApiError(401, message, code=OAUTH_TOKEN_INVALID_CODE)


def _is_safe_url(url: str) -> bool:
    """https の URL か、この機械の中の http の URL（ローカルの試験）か。"""
    try:
        parts = urlsplit(url)
        host = parts.hostname
    except ValueError:
        return False
    return bool(host) and (
        parts.scheme == "https" or (parts.scheme == "http" and host in _LOOPBACK_HOSTS)
    )


# ---- 設定 -------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class McpOAuthConfig:
    """1 つの製品の MCP の入口の OAuth の設定。"""

    issuer: str
    user_claim: str
    # この製品宛てと認める `aud`。先頭が公開の URL（無ければ設定に書いた値）。
    audiences: tuple[str, ...]
    # token の `iss` が `issuer`（認可サーバーの URL）と違うときの値。同じなら空。
    token_issuer: str = ""

    @property
    def resource(self) -> str | None:
        """クライアントに案内する、この製品の MCP の URL。"""
        return next((item for item in self.audiences if _is_safe_url(item)), None)

    @property
    def metadata_url(self) -> str | None:
        """案内（Protected Resource Metadata）の URL。RFC 9728 3.1 の形で resource から決める。"""
        if self.resource is None:
            return None
        parts = urlsplit(self.resource)
        return urlunsplit(
            (parts.scheme, parts.netloc, PROTECTED_RESOURCE_PATH + parts.path, "", "")
        )


def mcp_oauth_config(settings: Any, product: str) -> McpOAuthConfig | None:
    """この製品の設定。`PLATFORM_MCP_OAUTH_ISSUER` が空なら None（OAuth は無効）。"""
    issuer = str(getattr(settings, "app_mcp_oauth_issuer", "") or "").strip()
    if not issuer:
        return None
    audiences: list[str] = []
    base = normalize_public_base_url(str(getattr(settings, "app_public_base_url", "") or ""))
    if base:
        audiences.append(f"{base}/{product}/api/mcp")
    for item in str(getattr(settings, "app_mcp_oauth_audiences", "") or "").split(","):
        name, separator, value = (part.strip() for part in item.partition("="))
        if not item.strip():
            continue
        if not separator or name not in API_KEY_PRODUCTS or not value:
            # どの製品の宛先か分からない値は使わない（ほかの製品の token を通さない）。
            logger.warning("mcp_oauth_audience_ignored", extra={"reason": "format"})
            continue
        if name == product and value not in audiences:
            audiences.append(value)
    claim = str(getattr(settings, "app_mcp_oauth_user_claim", "") or "").strip()
    token_issuer = str(getattr(settings, "app_mcp_oauth_token_issuer", "") or "").strip()
    return McpOAuthConfig(
        issuer, claim or DEFAULT_MCP_OAUTH_USER_CLAIM, tuple(audiences), token_issuer
    )


# ---- 公開鍵 -----------------------------------------------------------------------


class _NoRedirect(HTTPRedirectHandler):
    """転送に従わない（確かめた https の宛先から、http や内部の宛先へ移さない）。"""

    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


_opener = build_opener(_NoRedirect)


def _fetch_json(url: str) -> dict[str, Any]:
    if not _is_safe_url(url):
        raise ValueError("https の URL ではありません。")
    with _opener.open(url, timeout=_FETCH_TIMEOUT_SECONDS) as response:
        body = response.read(_FETCH_MAX_BYTES + 1)
    if len(body) > _FETCH_MAX_BYTES:
        raise ValueError("応答が大きすぎます。")
    data = json.loads(body)
    if not isinstance(data, dict):
        raise ValueError("JSON の object ではありません。")
    return data


class _Provider:
    """認可サーバー 1 つの、発行元の名前と公開鍵（プロセスの中で使い回す）。"""

    def __init__(
        self, issuer: str, token_issuer: str, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._configured_issuer = issuer
        self._token_issuer = token_issuer
        self._clock = clock
        self._lock = threading.Lock()
        self._issuer = ""
        self._keys: list[jwt.PyJWK] = []
        self._fetched_at = 0.0
        self._attempted_at: float | None = None
        self._fetching = False

    def signing_key(self, kid: str | None) -> tuple[str, jwt.PyJWK]:
        """token の `iss` と比べる名前と、署名を確かめる鍵。

        通信は lock の外で 1 本だけ行い、ほかの要求は待たせない。認証はどれも同じスレッドの枠を
        使うので、待たせると API キーや画面のサインインまで止まる。
        """
        with self._lock:
            now = self._clock()
            due = self._find(kid) is None or now - self._fetched_at >= _KEYS_TTL
            fetch = (
                due
                and not self._fetching
                and (self._attempted_at is None or now - self._attempted_at >= _KEYS_RETRY_INTERVAL)
            )
            if fetch:
                self._fetching, self._attempted_at = True, now
        if fetch:
            self._refresh(now)
        with self._lock:
            key = self._find(kid)
            usable = bool(self._keys) and now - self._fetched_at < _KEYS_MAX_AGE
            if usable and key is not None:
                return self._issuer, key
            if self._fetching:
                # 鍵の交代の途中かもしれないので、401（サインインのやり直し）にしない。
                raise _unavailable(
                    "OAuth の認可サーバーの公開鍵を取得しています。少し待って再試行してください。"
                )
            if usable:
                raise _invalid()
            raise _unavailable(
                "OAuth の認可サーバーの公開鍵を取得できません。"
                "PLATFORM_MCP_OAUTH_ISSUER と、認可サーバーへの接続を確認してください。"
            )

    def _refresh(self, now: float) -> None:
        try:
            issuer, keys = self._load()
            with self._lock:
                self._issuer, self._keys, self._fetched_at = issuer, keys, now
        except _FETCH_ERRORS:
            logger.warning("mcp_oauth_keys_fetch_failed", exc_info=True)
        finally:
            with self._lock:
                self._fetching = False

    def _find(self, kid: str | None) -> jwt.PyJWK | None:
        if kid is None:
            return self._keys[0] if len(self._keys) == 1 else None
        return next((key for key in self._keys if key.key_id == kid), None)

    def _load(self) -> tuple[str, list[jwt.PyJWK]]:
        base = self._configured_issuer.rstrip("/")
        metadata = _fetch_json(f"{base}/.well-known/openid-configuration")
        issuer = metadata.get("issuer")
        # 別の発行元の案内を信じない（OpenID Connect Discovery 4.3）。末尾の `/` だけは設定の
        # 書き方の違いとして許し、token の `iss` とは案内の値をそのまま比べる。URL と発行元が違う
        # 認可サーバー（OCI IAM の Identity Domains）は、設定に書いた発行元だけを認める。
        if not isinstance(issuer, str) or issuer.rstrip("/") not in {
            base,
            self._token_issuer.rstrip("/") or base,
        }:
            raise ValueError("案内の issuer が設定と違います。")
        key_set = jwt.PyJWKSet.from_dict(_fetch_json(str(metadata.get("jwks_uri") or "")))
        keys = [key for key in key_set if key.public_key_use in (None, "sig")]
        if not keys:
            raise ValueError("署名の鍵がありません。")
        return self._token_issuer or issuer, keys


@lru_cache(maxsize=4)
def _provider(issuer: str, token_issuer: str) -> _Provider:
    return _Provider(issuer, token_issuer)


# ---- 検証 -------------------------------------------------------------------------


def bearer_oauth_token(authorization: str, *, service_tokens: bool) -> str | None:
    """OAuth として確かめる Bearer の token。無い・サービストークン（HS256）なら None。

    ここでは振り分けるだけで、信じない（どちらの検証も、自分の署名の方式しか通さない）。
    """
    scheme, _, token = authorization.partition(" ")
    token = token.strip()
    if scheme.lower() != "bearer" or not token:
        return None
    if service_tokens:
        try:
            if jwt.get_unverified_header(token).get("alg") == "HS256":
                return None
        except jwt.PyJWTError:
            pass
    return token


def verify_oauth_token(config: McpOAuthConfig, token: str) -> dict[str, Any]:
    """署名・発行元・宛先・期限を確かめて claims を返す。失敗は 401、確かめられない構成は 503。"""
    if not _is_safe_url(config.issuer):
        raise _unavailable("PLATFORM_MCP_OAUTH_ISSUER に https の URL を設定してください。")
    if not config.audiences:
        raise _unavailable(
            "OAuth のトークンの宛先が決まっていません。PLATFORM_PUBLIC_BASE_URL か "
            "PLATFORM_MCP_OAUTH_AUDIENCES を設定してください。"
        )
    try:
        header = jwt.get_unverified_header(token)
        if header.get("alg") not in OAUTH_ALGORITHMS:
            raise jwt.InvalidAlgorithmError("公開鍵の署名ではありません。")
        issuer, key = _provider(config.issuer, config.token_issuer).signing_key(header.get("kid"))
        return jwt.decode(
            token,
            key,
            algorithms=list(OAUTH_ALGORITHMS),
            audience=list(config.audiences),
            issuer=issuer,
            leeway=OAUTH_LEEWAY_SECONDS,
            options={"require": ["exp", "iss", "aud"]},
        )
    except jwt.ExpiredSignatureError:
        raise _invalid(OAUTH_TOKEN_EXPIRED_MESSAGE) from None
    except jwt.PyJWTError as exc:
        # 理由は応答に出さず、設定の誤り（宛先など）を直せるようログに種類だけを残す。
        logger.info("mcp_oauth_token_rejected", extra={"reason": type(exc).__name__})
        raise _invalid() from None


def _client_label(value: object) -> str:
    text = "".join(ch for ch in value if ch.isprintable()) if isinstance(value, str) else ""
    return text.strip()[:_CLIENT_NAME_MAX_CHARS]


def oauth_record(user_uuid: str, product: str, claims: dict[str, Any]) -> ApiKeyRecord:
    """OAuth の呼び出しを、API キーの呼び出しと同じに扱うための記録（保存しない）。

    回数の上限・Run の数・監査ログ・外部のクライアントとしての扱いは `request.state.api_key` を
    見る。利用者とクライアントの組ごとに同じ ID になる。
    """
    client = str(claims.get("azp") or claims.get("client_id") or "")
    digest = hashlib.sha256(client.encode("utf-8")).hexdigest()[:16]
    label = _client_label(claims.get("client_name")) or _client_label(client)
    return ApiKeyRecord(
        key_id=f"oauth:{user_uuid}:{digest}",
        name=f"OAuth（{label}）" if label else "OAuth",
        token_prefix="",  # nosec B106 - 秘密を持たない
        token_hash="",  # nosec B106 - 秘密を持たない
        owner_user_uuid=user_uuid,
        products=[product],
    )


def oauth_record_user(key_id: str) -> str | None:
    """`oauth_record` の ID の利用者（保存する API キーの ID なら None）。"""
    match = _RECORD_ID.fullmatch(key_id)
    return match.group(1) if match else None


# ---- クライアントへの案内 ------------------------------------------------------------


def with_oauth_challenge(
    error: SecurityApiError, config: McpOAuthConfig | None, request: Request
) -> SecurityApiError:
    """401 に `WWW-Authenticate` を付ける（RFC 6750・RFC 9728 5.1）。ほかはそのまま。

    API Gateway 経由の呼び出しには案内の URL を出さない（Gateway は MCP の入口しか転送せず、
    案内の resource も Gateway の URL と合わない）。
    """
    if config is None or error.status_code != 401:
        return error
    fields = []
    if error.code == OAUTH_TOKEN_INVALID_CODE:
        fields.append('error="invalid_token"')
    if config.metadata_url and not request.headers.get(GATEWAY_MCP_URL_HEADER):
        fields.append(f'resource_metadata="{config.metadata_url}"')
    error.headers["WWW-Authenticate"] = " ".join(["Bearer", ", ".join(fields)]).strip()
    return error


def install_mcp_oauth_metadata(
    app: FastAPI, *, product: str, get_settings: Callable[[], Any]
) -> None:
    """案内（Protected Resource Metadata。RFC 9728）を、認証なしで返す route を足す。

    配備の Nginx は `/.well-known/oauth-protected-resource/<製品>/api/mcp` を製品の backend へ渡す
    （`platform/deploy/suite-nginx.sh`）。設定に書いた公開の情報だけを返す。
    """

    async def metadata() -> JSONResponse:
        config = mcp_oauth_config(get_settings(), product)
        if config is None or config.resource is None:
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        return JSONResponse(
            {
                "resource": config.resource,
                "authorization_servers": [config.issuer],
                "scopes_supported": list(OAUTH_SCOPES),
                "bearer_methods_supported": ["header"],
            }
        )

    app.add_api_route(
        PROTECTED_RESOURCE_PATH + "/{resource_path:path}",
        metadata,
        methods=["GET"],
        include_in_schema=False,
    )
