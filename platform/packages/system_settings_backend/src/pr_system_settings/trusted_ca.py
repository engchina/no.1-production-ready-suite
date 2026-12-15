"""信頼する CA 証明書の登録・一覧・削除（`/settings/trusted-ca`。3 製品共通。#6469）。

自己署名・私有 CA の証明書を使う接続先（A2A・MCP・OpenAI 互換の LLM など）へ接続するため、
system_admin が CA 証明書を登録する。外部への HTTPS の検証は ``pr_backend_core.trusted_ca`` が
certifi に足して使う（再起動なしに次の接続から効く）。

- 形式は PEM / DER（``.pem`` / ``.crt`` / ``.cer``）。1 ファイルの複数の証明書は 1 件ずつ登録する。
  X.509 でないものは拒否する。CA の印は求めない（自己署名のサーバー証明書も信頼の起点にできる）。
- 同じ SHA-256 指紋は重ねない。期限切れも登録できる（一覧で印を付ける）。
- 保存は 3 製品が共有するディレクトリの JSON 1 つ（``PLATFORM_TRUSTED_CA_DIR``）。書き込みは
  ファイルの lock の下で一時ファイルから置き換える（読む側は途中の内容を見ない）。
"""

from __future__ import annotations

import fcntl
import json
import os
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Annotated, Any

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pr_backend_core import ApiResponse
from pr_backend_core.trusted_ca import (
    read_trusted_ca_entries,
    trusted_ca_dir,
    trusted_ca_store_path,
)
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

__all__ = [
    "TRUSTED_CA_MAX_BYTES",
    "TrustedCaCertificate",
    "TrustedCaUploadResult",
    "add_trusted_ca_certificates",
    "build_trusted_ca_router",
    "delete_trusted_ca_certificate",
    "list_trusted_ca_certificates",
    "parse_certificates",
]

# CA 証明書の束でも十分な大きさ（1 枚は数 KB）。
TRUSTED_CA_MAX_BYTES = 1024 * 1024
_PEM_BEGIN = b"-----BEGIN CERTIFICATE-----"
_SAVE_FAILED = (
    "信頼する CA 証明書を保存できませんでした（PLATFORM_TRUSTED_CA_DIR の権限を確認してください）。"
)


class TrustedCaCertificate(BaseModel):
    fingerprint_sha256: str
    subject: str
    issuer: str
    not_before: datetime
    not_after: datetime
    expired: bool
    added_by: str
    added_at: datetime


class TrustedCaUploadResult(BaseModel):
    added: list[TrustedCaCertificate]
    # 登録済みと同じ指紋（重ねない）。
    skipped_fingerprints: list[str]


class TrustedCaError(ValueError):
    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def parse_certificates(data: bytes) -> list[x509.Certificate]:
    """PEM（複数可）か DER の X.509 証明書を読む。読めなければ :class:`TrustedCaError`。"""
    if not data.strip():
        raise TrustedCaError("ファイルが空です。")
    try:
        if _PEM_BEGIN in data:
            certificates = x509.load_pem_x509_certificates(data)
        else:
            certificates = [x509.load_der_x509_certificate(data)]
    except ValueError as exc:
        raise TrustedCaError("X.509 証明書（PEM か DER）として読めません。") from exc
    return certificates


def _fingerprint(certificate: x509.Certificate) -> str:
    return certificate.fingerprint(hashes.SHA256()).hex(":").upper()


def _view(entry: dict[str, Any], now: datetime) -> TrustedCaCertificate:
    not_after = datetime.fromisoformat(str(entry["not_after"]))
    return TrustedCaCertificate(
        fingerprint_sha256=str(entry["fingerprint_sha256"]),
        subject=str(entry.get("subject", "")),
        issuer=str(entry.get("issuer", "")),
        not_before=datetime.fromisoformat(str(entry["not_before"])),
        not_after=not_after,
        expired=not_after <= now,
        added_by=str(entry.get("added_by", "")),
        added_at=datetime.fromisoformat(str(entry["added_at"])),
    )


@contextmanager
def _locked_entries() -> Iterator[list[dict[str, Any]]]:
    """lock の下で登録を読み、ブロックの終わりに置き換える（3 製品の同時の書き込みを並べる）。"""
    directory = trusted_ca_dir()
    directory.mkdir(mode=0o755, parents=True, exist_ok=True)
    with open(directory / ".lock", "a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        entries = read_trusted_ca_entries()
        yield entries
        payload = json.dumps({"certificates": entries}, ensure_ascii=False, indent=2)
        # CA 証明書は公開の情報。3 製品の process が読めるよう 0644 にする。
        fd, temporary = tempfile.mkstemp(dir=directory, prefix=".trusted-ca.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
            os.chmod(temporary, 0o644)
            os.replace(temporary, trusted_ca_store_path())
        except BaseException:
            os.unlink(temporary)
            raise


def list_trusted_ca_certificates() -> list[TrustedCaCertificate]:
    now = datetime.now(UTC)
    views = [_view(entry, now) for entry in read_trusted_ca_entries()]
    return sorted(views, key=lambda item: (item.subject.casefold(), item.fingerprint_sha256))


def add_trusted_ca_certificates(data: bytes, *, added_by: str) -> TrustedCaUploadResult:
    certificates = parse_certificates(data)
    now = datetime.now(UTC)
    added: list[TrustedCaCertificate] = []
    skipped: list[str] = []
    with _locked_entries() as entries:
        known = {str(entry.get("fingerprint_sha256")) for entry in entries}
        for certificate in certificates:
            fingerprint = _fingerprint(certificate)
            if fingerprint in known:
                skipped.append(fingerprint)
                continue
            known.add(fingerprint)
            entry = {
                "fingerprint_sha256": fingerprint,
                "subject": certificate.subject.rfc4514_string(),
                "issuer": certificate.issuer.rfc4514_string(),
                "not_before": certificate.not_valid_before_utc.isoformat(),
                "not_after": certificate.not_valid_after_utc.isoformat(),
                "added_by": added_by,
                "added_at": now.isoformat(),
                "pem": certificate.public_bytes(serialization.Encoding.PEM).decode("ascii"),
            }
            entries.append(entry)
            added.append(_view(entry, now))
    return TrustedCaUploadResult(added=added, skipped_fingerprints=skipped)


def delete_trusted_ca_certificate(fingerprint: str) -> bool:
    target = fingerprint.strip().upper()
    with _locked_entries() as entries:
        before = len(entries)
        entries[:] = [item for item in entries if item.get("fingerprint_sha256") != target]
        return len(entries) != before


def _require_system_admin(principal: Any) -> None:
    if not getattr(principal, "is_system_admin", False):
        raise HTTPException(
            status_code=403, detail="信頼する CA 証明書は system_admin だけが扱えます。"
        )


def build_trusted_ca_router(*, current_principal: Callable[..., Any]) -> APIRouter:
    """製品の `current_principal` を受け取る。一覧・登録・削除とも system_admin だけ。"""
    router = APIRouter()
    principal_dependency = Depends(current_principal)

    @router.get("/trusted-ca", response_model=ApiResponse[list[TrustedCaCertificate]])
    async def list_certificates(
        principal: Any = principal_dependency,
    ) -> ApiResponse[list[TrustedCaCertificate]]:
        _require_system_admin(principal)
        return ApiResponse(data=await run_in_threadpool(list_trusted_ca_certificates))

    @router.post("/trusted-ca", response_model=ApiResponse[TrustedCaUploadResult])
    async def upload_certificates(
        file: Annotated[UploadFile, File(...)],
        principal: Any = principal_dependency,
    ) -> ApiResponse[TrustedCaUploadResult]:
        _require_system_admin(principal)
        data = await file.read(TRUSTED_CA_MAX_BYTES + 1)
        if len(data) > TRUSTED_CA_MAX_BYTES:
            raise HTTPException(status_code=413, detail="ファイルが大きすぎます（1 MB まで）。")
        added_by = str(getattr(principal, "login_user_id", ""))
        try:
            result = await run_in_threadpool(add_trusted_ca_certificates, data, added_by=added_by)
        except TrustedCaError as exc:
            raise HTTPException(status_code=422, detail=exc.message) from exc
        except OSError as exc:
            raise HTTPException(status_code=500, detail=_SAVE_FAILED) from exc
        return ApiResponse(data=result)

    @router.delete("/trusted-ca/{fingerprint}", response_model=ApiResponse[None])
    async def delete_certificate(
        fingerprint: str,
        principal: Any = principal_dependency,
    ) -> ApiResponse[None]:
        _require_system_admin(principal)
        try:
            deleted = await run_in_threadpool(delete_trusted_ca_certificate, fingerprint)
        except OSError as exc:
            raise HTTPException(status_code=500, detail=_SAVE_FAILED) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail="指定の証明書は登録されていません。")
        return ApiResponse(data=None)

    return router
