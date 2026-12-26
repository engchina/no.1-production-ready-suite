"""登録済みの Excel・CSV の原本を取る、短命・対象に縛った署名つきの URL のトークン（#7268）。

MCP の ``rag_get_document_file`` は原本の中身を結果に入れず（呼び出したモデルの文脈に載せない）、
この URL を返す。取得は ``GET /api/mcp?file=<トークン>``（``app.api.routes.mcp``）で、図の URL
（#1311）と同じ署名の仕組み（``app.rag.signed_url``）を、用途の印 ``rag-document-file-v1`` で使う。

中身は ``sub``（利用者）・``doc``・``ver``（返したときの版）と、呼び出しの範囲を取得のときにも
同じに保つための ``key``（API キーの ID）・``prof``（業務 Agent のデータの範囲のプロファイル）。
トークンは「読んでよい対象」を縛るだけで、権限は取得のたびに確かめ直す。
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from app.rag.signed_url import (
    SignedTokenError,
    issue_signed_token,
    optional_text,
    required_text,
    signing_key,
    verify_signed_token,
)

_TOKEN_VERSION = "d1"  # nosec B105 - トークンの形式の版で秘密ではない
_HKDF_INFO = b"rag-document-file-v1"


@dataclass(frozen=True, slots=True)
class DocumentFileClaims:
    """署名を確かめたトークンの中身。"""

    subject: str
    document_id: str
    version: str
    api_key_id: str | None
    # None は範囲なし。
    profile_ids: tuple[str, ...] | None


def _key(secret: str) -> bytes:
    return signing_key(
        secret, info=_HKDF_INFO, unavailable_message="文書のファイルの URL を作れません。"
    )


def issue_document_file_token(
    secret: str,
    *,
    subject: str,
    document_id: str,
    version: str,
    api_key_id: str | None = None,
    profile_ids: Iterable[str] | None = None,
    now: float | None = None,
) -> tuple[str, int]:
    """利用者・文書・版・呼び出しの範囲に縛ったトークンと、期限（epoch 秒）を返す。"""
    key = _key(secret)
    if not subject or not document_id or not version:
        raise ValueError("subject・document_id・version は必須です。")
    return issue_signed_token(
        key,
        version=_TOKEN_VERSION,
        claims={
            "sub": subject,
            "doc": document_id,
            "ver": version,
            "key": api_key_id,
            "prof": None if profile_ids is None else sorted(profile_ids),
        },
        now=now,
    )


def verify_document_file_token(
    secret: str, token: str, *, now: float | None = None
) -> DocumentFileClaims:
    """署名・形式・期限を確かめて中身を返す。鍵が無ければ ``SignedUrlUnavailableError``。"""
    payload = verify_signed_token(_key(secret), token, version=_TOKEN_VERSION, now=now)
    profile_ids = payload.get("prof")
    if profile_ids is not None and not (
        isinstance(profile_ids, list) and all(isinstance(item, str) for item in profile_ids)
    ):
        raise SignedTokenError()
    return DocumentFileClaims(
        subject=required_text(payload, "sub"),
        document_id=required_text(payload, "doc"),
        version=required_text(payload, "ver"),
        api_key_id=optional_text(payload, "key"),
        profile_ids=None if profile_ids is None else tuple(profile_ids),
    )
