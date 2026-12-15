"""管理者が登録した「信頼する CA 証明書」を外部への HTTPS の検証に足す（#6469）。

自己署名・私有 CA の証明書を使う接続先（A2A・MCP・OpenAI 互換の LLM など）へ接続するため、
certifi（httpx の既定の信頼）に登録した CA を足した ``ssl.SSLContext`` を作る。

- 保存は 3 製品が同じ Compute で共有するディレクトリ（``PLATFORM_TRUSTED_CA_DIR``。既定
  ``/u01/aipoc/trusted-ca``）の ``trusted-ca.json``。登録・削除の API は ``pr_system_settings``。
- ファイルの更新（mtime と大きさ）を見て作り直すため、登録・削除は再起動なしに次の接続から効く。
- 登録が無ければ ``None`` を返し、client の引数は今までと同じにする。
- 環境の ``SSL_CERT_FILE`` / ``SSL_CERT_DIR``（httpx が ``verify=True`` のときに読む）があれば、
  それも context に入れる。登録で ``verify`` を渡しても、環境で足した信頼を外さない。
- 信頼を足すだけで、検証を止める設定は作らない。

httpx を import しない（``pr_backend_core`` は httpx に依存しない）。
"""

from __future__ import annotations

import json
import os
import ssl
import threading
from pathlib import Path
from typing import Any

import certifi

__all__ = [
    "DEFAULT_TRUSTED_CA_DIR",
    "TRUSTED_CA_STORE_FILE",
    "configure_trusted_ca_dir",
    "httpx_verify",
    "read_trusted_ca_entries",
    "trusted_ca_dir",
    "trusted_ca_store_path",
    "trusted_ca_version",
    "trusted_ssl_context",
]

DEFAULT_TRUSTED_CA_DIR = "/u01/aipoc/trusted-ca"
TRUSTED_CA_STORE_FILE = "trusted-ca.json"

_lock = threading.Lock()
_directory = Path(DEFAULT_TRUSTED_CA_DIR)
_cached: tuple[tuple[str, int, int] | None, ssl.SSLContext | None] = (None, None)


def configure_trusted_ca_dir(path: str | Path) -> None:
    """保存のディレクトリを決める（3 製品の Settings が読み込みのときに呼ぶ）。"""
    global _directory, _cached
    resolved = Path(str(path).strip() or DEFAULT_TRUSTED_CA_DIR).expanduser()
    with _lock:
        if resolved != _directory:
            _directory = resolved
            _cached = (None, None)


def trusted_ca_dir() -> Path:
    return _directory


def trusted_ca_store_path() -> Path:
    return _directory / TRUSTED_CA_STORE_FILE


def trusted_ca_version() -> tuple[str, int, int] | None:
    """保存のファイルの版（場所・更新時刻・大きさ）。無ければ ``None``。client の cache の鍵。"""
    path = trusted_ca_store_path()
    try:
        stat = path.stat()
    except OSError:
        return None
    return (str(path), stat.st_mtime_ns, stat.st_size)


def read_trusted_ca_entries() -> list[dict[str, Any]]:
    """登録した証明書（``pem`` と表示の項目）。ファイルが無い・読めないときは空。"""
    try:
        value = json.loads(trusted_ca_store_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    entries = value.get("certificates") if isinstance(value, dict) else None
    return [item for item in entries or [] if isinstance(item, dict) and item.get("pem")]


def trusted_ssl_context() -> ssl.SSLContext | None:
    """certifi に登録した CA を足した context。登録が無ければ ``None``。"""
    global _cached
    version = trusted_ca_version()
    with _lock:
        if version is not None and _cached[0] == version:
            return _cached[1]
    context: ssl.SSLContext | None = None
    pems = [str(item["pem"]) for item in read_trusted_ca_entries()]
    if pems:
        context = ssl.create_default_context(cafile=certifi.where())
        try:
            _load_environment_trust(context)
            context.load_verify_locations(cadata="\n".join(pems))
        except ssl.SSLError:
            # 保存の時点で X.509 を確かめている。壊れたファイルで外部への接続を止めない。
            context = None
    with _lock:
        _cached = (version, context)
    return context


def _load_environment_trust(context: ssl.SSLContext) -> None:
    cert_file = os.environ.get("SSL_CERT_FILE", "").strip()
    if cert_file and os.path.isfile(cert_file):
        context.load_verify_locations(cafile=cert_file)
    cert_dir = os.environ.get("SSL_CERT_DIR", "").strip()
    if cert_dir and os.path.isdir(cert_dir):
        context.load_verify_locations(capath=cert_dir)


def httpx_verify() -> ssl.SSLContext | bool:
    """httpx の ``verify`` に渡す値（登録が無ければ既定の ``True``）。"""
    return trusted_ssl_context() or True
