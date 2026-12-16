"""外部の MCP クライアントが Run の作ったファイルを取る、期限つきの署名つき URL（#6484）。

API キーで `POST /api/mcp` を呼ぶ外部のクライアントは Cookie を持たず、画面のダウンロードの API
（`/api/runs/{id}/artifacts/{id}/download`）を使えない。`RunOutput.files[]` に、Cookie・API キー
なしで `GET` できる URL（`download_url`）と期限（`expires_at`）を返す。

- **方式**: Suite が署名したトークン（HMAC-SHA256。stateless）。ファイルの中身は Run の保存先
  （Oracle の BLOB・メモリ）にあり Object Storage に無いので、PAR は使わない。状態を持たないので、
  複数の worker・再起動でも検証できる（RAG の図・原文のプレビューの URL と同じ形。
  `rag/backend/app/rag/signed_url.py`）。
- **鍵**: 共通 `.env` の `PLATFORM_SERVICE_TOKEN_SECRET` から HKDF-SHA256 で用途を区別して導く
  （サービストークン・RAG の URL のトークンとしては使えず、その逆もできない）。鍵が無い・短い
  構成では URL を作らない（fail closed）。
- **縛るもの**: Run・成果物・発行した API キー・利用者・期限。トークンは「読んでよい対象」を縛る
  だけで権限は持たない。取得のたびに、キーの今の状態と Run を読めるかを確かめ直す
  （`mcp_server.download_run_file`）。
- **入口**: MCP の入口と同じ path の `GET /api/mcp?file_token=<token>`。API Gateway が転送する
  のは `/<製品>/api/mcp` だけなので、Gateway 経由でも届く。トークンは base64url と `.` だけで、
  query に入れても符号化は要らない。
- **残さない**: URL・トークンは Run・イベント・監査・ログに保存しない（Nginx の access log は
  query を記録しない。`platform/templates/nginx/logging.conf`）。
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import time
from dataclasses import dataclass

# URL の期限の範囲（秒。設定 `AGENT_MCP_FILE_URL_TTL_SECONDS` の範囲と同じ）。
FILE_URL_MIN_TTL_SECONDS = 60
FILE_URL_MAX_TTL_SECONDS = 3600
# 発行時刻が未来に寄っているときに許す秒数（worker 間の時計のずれ）。
FILE_URL_LEEWAY_SECONDS = 30
FILE_URL_MIN_SECRET_LENGTH = 32
# query の名前（`GET /api/mcp?file_token=…`）。
FILE_TOKEN_QUERY = "file_token"  # nosec B105 - query の名前で秘密ではない
_TOKEN_VERSION = "af1"  # nosec B105 - トークンの形式の版で秘密ではない
_HKDF_SALT = b"production-ready-agent"
_HKDF_INFO = b"agent-mcp-file-url-v1"


class FileUrlTokenError(ValueError):
    """トークンが無効（改ざん・形式の誤り・別の用途）か、期限切れ。"""

    def __init__(self, *, expired: bool = False) -> None:
        super().__init__("file token expired" if expired else "file token invalid")
        self.expired = expired


@dataclass(frozen=True, slots=True)
class FileUrlClaims:
    """署名を確かめたトークンの中身。"""

    run_id: str
    artifact_id: str
    key_id: str
    subject: str
    expires_at: int


def _b64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _signing_key(secret: str) -> bytes | None:
    """署名の鍵（RFC 5869 の HKDF-SHA256 の 1 ブロック）。鍵が無い・短いなら None。"""
    secret = secret.strip()
    if len(secret) < FILE_URL_MIN_SECRET_LENGTH:
        return None
    prk = hmac.new(_HKDF_SALT, secret.encode("utf-8"), hashlib.sha256).digest()
    return hmac.new(prk, _HKDF_INFO + b"\x01", hashlib.sha256).digest()


def _signature(key: bytes, signing_input: str) -> str:
    return _b64url_encode(hmac.new(key, signing_input.encode("ascii"), hashlib.sha256).digest())


def issue_file_token(
    secret: str,
    *,
    run_id: str,
    artifact_id: str,
    key_id: str,
    subject: str,
    ttl_seconds: int,
    now: float | None = None,
) -> tuple[str, int] | None:
    """Run・成果物・キー・利用者に縛ったトークンと期限（epoch 秒）。鍵が無ければ None。"""
    key = _signing_key(secret)
    if key is None:
        return None
    if not FILE_URL_MIN_TTL_SECONDS <= ttl_seconds <= FILE_URL_MAX_TTL_SECONDS:
        raise ValueError(
            f"ttl_seconds は {FILE_URL_MIN_TTL_SECONDS}〜{FILE_URL_MAX_TTL_SECONDS} 秒にして"
            "ください。"
        )
    if not (run_id and artifact_id and key_id and subject):
        raise ValueError("run_id・artifact_id・key_id・subject は必須です。")
    issued_at = int(now if now is not None else time.time())
    expires_at = issued_at + ttl_seconds
    payload = {
        "run": run_id,
        "art": artifact_id,
        "key": key_id,
        "sub": subject,
        "iat": issued_at,
        "exp": expires_at,
    }
    body = _b64url_encode(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode())
    signing_input = f"{_TOKEN_VERSION}.{body}"
    return f"{signing_input}.{_signature(key, signing_input)}", expires_at


def verify_file_token(secret: str, token: str, *, now: float | None = None) -> FileUrlClaims:
    """署名・形式・期限を確かめた中身。鍵が無い構成ではすべて無効。"""
    key = _signing_key(secret)
    parts = token.split(".")
    # query は誰でも送れる。ASCII でない値は署名の計算の前に無効にする（500 にしない）。
    if key is None or not token.isascii() or len(parts) != 3 or parts[0] != _TOKEN_VERSION:
        raise FileUrlTokenError()
    expected = _signature(key, f"{parts[0]}.{parts[1]}")
    if not hmac.compare_digest(parts[2].encode("ascii", "ignore"), expected.encode("ascii")):
        raise FileUrlTokenError()
    try:
        payload = json.loads(_b64url_decode(parts[1]))
    except (ValueError, UnicodeDecodeError, binascii.Error):
        raise FileUrlTokenError() from None
    if not isinstance(payload, dict):
        raise FileUrlTokenError()
    texts = [payload.get(name) for name in ("run", "art", "key", "sub")]
    issued_at, expires_at = payload.get("iat"), payload.get("exp")
    if not all(isinstance(value, str) and value for value in texts):
        raise FileUrlTokenError()
    if type(issued_at) is not int or type(expires_at) is not int:
        raise FileUrlTokenError()
    if not 0 < expires_at - issued_at <= FILE_URL_MAX_TTL_SECONDS:
        raise FileUrlTokenError()
    current = now if now is not None else time.time()
    if issued_at > current + FILE_URL_LEEWAY_SECONDS:
        raise FileUrlTokenError()
    if expires_at <= current:
        raise FileUrlTokenError(expired=True)
    run_id, artifact_id, key_id, subject = (str(value) for value in texts)
    return FileUrlClaims(
        run_id=run_id,
        artifact_id=artifact_id,
        key_id=key_id,
        subject=subject,
        expires_at=expires_at,
    )


def download_url(mcp_url: str, token: str) -> str:
    """MCP の入口の URL に、トークンを query で付けた URL。"""
    return f"{mcp_url}?{FILE_TOKEN_QUERY}={token}"


__all__ = [
    "FILE_TOKEN_QUERY",
    "FILE_URL_MAX_TTL_SECONDS",
    "FILE_URL_MIN_TTL_SECONDS",
    "FileUrlClaims",
    "FileUrlTokenError",
    "download_url",
    "issue_file_token",
    "verify_file_token",
]
