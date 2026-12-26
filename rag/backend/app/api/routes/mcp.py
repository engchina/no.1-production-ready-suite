"""MCP の入口（`POST /api/mcp`。#232）。

Agent がサービストークン（`Authorization: Bearer`、audience `rag`）で呼ぶ。認証は
`authorize_api_request` が行い（token の `sub` の利用者。local は全権限のローカル利用者）、
ツールごとの権限はここで利用者の権限から判定する。ツールは `app.mcp.tools`。

ツールの呼び出し（`tools/call`）は server の span（`mcp.server`）の中で処理し、共通の span の表に
書く（#3226）。サービストークンの要求だけ Agent の traceparent を親にして Agent の木につなげる（
`app.rag.trace_store.mcp_request_trace`）。

`GET /api/mcp?file=<トークン>` は、`rag_get_document_file` が返した URL で文書の原本を渡す
（#7268）。Gateway が外へ通すのは MCP の入口の path だけなので、同じ path に置く。
"""

import hashlib
import logging
from contextvars import Token
from functools import partial
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from pr_backend_core.mcp import HasAnyPermission, McpServer, McpToolError, mcp_http_response
from pr_backend_core.observability.audit_target import set_audit_target
from pr_system_settings.auth.errors import SecurityApiError
from pr_system_settings.auth.service_token import PROFILE_SCOPE_CLAIM
from starlette.concurrency import run_in_threadpool

from app.api.routes.documents import document_content_response
from app.api.signed_access import (
    SIGNED_RESPONSE_HEADERS,
    enter_token_user,
    signed_error,
    signed_stale_error,
)
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.mcp.document_files import (
    DOCUMENT_FILE_QUERY,
    READ_PERMISSIONS,
    check_document_file,
    check_file_size,
    document_file_version,
)
from app.mcp.profile_scope import resolve_profile_scope, scoped_access
from app.mcp.tools import build_rag_mcp_server
from app.rag.document_file_url import DocumentFileClaims, verify_document_file_token
from app.rag.request_context import reset_audit_request_context, set_audit_request_context
from app.rag.signed_url import SignedTokenError, SignedUrlUnavailableError
from app.rag.trace_store import mcp_request_trace
from app.security.dependencies import audit_context_for_request, local_debug_principal
from app.security.service import get_security_service

logger = logging.getLogger(__name__)
router = APIRouter()

_FILE_URL_INVALID_MESSAGE = "文書のファイルの URL が無効です。URL を取り直してください。"
_FILE_URL_EXPIRED_MESSAGE = "文書のファイルの URL の期限が切れました。URL を取り直してください。"
_FILE_FORBIDDEN_MESSAGE = "この文書を見る権限がありません。"
_FILE_STALE_MESSAGE = "文書の版が変わりました。文書を探し直してください。"


class TracedMcpServer(McpServer):
    """`tools/call` を server の span の中で処理する MCP サーバー（ツールは元のサーバーのもの）。

    進み具合を SSE で送る呼び出しは、共通の入口がツールの実行を別の task で動かすので、span はその
    task の中（`handle`）で開いて閉じる。
    """

    def __init__(self, server: McpServer, request: Request) -> None:
        super().__init__(
            name=server.name,
            version=server.version,
            tools=server.tools.values(),
            instructions=server.instructions,
        )
        self._request = request

    async def handle(
        self, message: Any, *, has_any_permission: HasAnyPermission
    ) -> dict[str, Any] | None:
        if not (
            isinstance(message, dict) and message.get("method") == "tools/call" and "id" in message
        ):
            return await super().handle(message, has_any_permission=has_any_permission)
        with mcp_request_trace(self._request, message):
            return await super().handle(message, has_any_permission=has_any_permission)


@router.post("", response_class=Response)
async def mcp_endpoint(request: Request) -> Response:
    """MCP の JSON-RPC（`initialize` / `ping` / `tools/list` / `tools/call`）を処理する。"""
    principal = getattr(request.state, "principal", None)

    def has_any_permission(permissions: frozenset[str]) -> bool:
        return principal is not None and bool(principal.has_any_permission(set(permissions)))

    return await mcp_http_response(
        request,
        TracedMcpServer(build_rag_mcp_server(request), request),
        has_any_permission=has_any_permission,
    )


def _file_claims(token: str) -> DocumentFileClaims:
    try:
        return verify_document_file_token(get_settings().app_service_token_secret, token)
    except SignedUrlUnavailableError as exc:
        raise signed_error(503, str(exc)) from None
    except SignedTokenError as exc:
        if exc.expired:
            raise signed_error(410, _FILE_URL_EXPIRED_MESSAGE) from None
        raise signed_error(403, _FILE_URL_INVALID_MESSAGE) from None


async def _enter_key_user(request: Request, claims: DocumentFileClaims) -> Token[Any]:
    """URL を作った API キーが今も使えるかを確かめ、キーの持ち主の今の権限の context を作る。"""
    try:
        principal, record = await run_in_threadpool(
            partial(
                get_security_service().principal_for_api_key,
                claims.api_key_id or "",
                local_principal=local_debug_principal,
                local_enabled=get_settings().local_debug_enabled,
            )
        )
    except SecurityApiError as exc:
        # 呼び出しの回数の上限（429）などは、原因が見えるようにそのまま返す。
        if exc.status_code not in {401, 403}:
            raise
        raise signed_error(403, _FILE_FORBIDDEN_MESSAGE) from None
    if principal.user_uuid != claims.subject or not principal.has_any_permission(
        set(READ_PERMISSIONS)
    ):
        raise signed_error(403, _FILE_FORBIDDEN_MESSAGE)
    request.state.principal = principal
    request.state.api_key = record
    return set_audit_request_context(audit_context_for_request(request, principal))


@router.get("", response_class=Response)
async def download_document_file(request: Request) -> Response:
    """署名つきの URL の文書の原本（Excel・CSV）を返す（#7268）。

    Cookie・サービストークン・API キーの header は要らない（権限 manifest の公開の `GET /mcp`）。
    取るたびに、署名と期限（改ざん 403・期限切れ 410）、利用者の今の権限（403）、URL を作った
    呼び出しと同じ範囲での見え方（404）、形式と大きさ（422）、版（409）を確かめ直す。`file` の
    無い `GET` は MCP の SSE の stream を持たないので 405。
    """
    token = request.query_params.get(DOCUMENT_FILE_QUERY, "")
    if not token:
        raise HTTPException(status_code=405, detail="Method Not Allowed", headers={"Allow": "POST"})
    claims = _file_claims(token)
    context = (
        await _enter_key_user(request, claims)
        if claims.api_key_id
        else await enter_token_user(
            request,
            claims.subject,
            forbidden_message=_FILE_FORBIDDEN_MESSAGE,
            permissions=READ_PERMISSIONS,
        )
    )
    try:
        if claims.profile_ids is not None:
            # 業務 Agent のデータの範囲の呼び出しで作った URL は、同じ範囲で見え方を確かめる。
            request.state.service_token_claims = {PROFILE_SCOPE_CLAIM: list(claims.profile_ids)}
        set_audit_target(target_id=claims.document_id)
        with scoped_access(await resolve_profile_scope(request)):
            oracle = OracleClient()
            detail = await oracle.get_document(claims.document_id)
            try:
                version = await document_file_version(oracle, check_document_file(detail))
            except McpToolError as exc:
                raise signed_error(exc.status or 400, exc.message) from None
        assert detail is not None  # nosec B101 - check_document_file が None を断っている
        if version != claims.version:
            raise signed_stale_error(_FILE_STALE_MESSAGE)
        try:
            response = await document_content_response(
                detail, variant="original", disposition="attachment", preprocess_artifact=None
            )
            check_file_size(len(response.body))
        except McpToolError as exc:
            raise signed_error(exc.status or 400, exc.message) from None
        except HTTPException as exc:
            raise signed_error(exc.status_code, str(exc.detail)) from None
    finally:
        if context is not None:
            reset_audit_request_context(context)
    if detail.content_sha256 and (
        hashlib.sha256(response.body).hexdigest() != detail.content_sha256
    ):
        # 保存先のファイルが、登録した内容と違う。
        raise signed_stale_error(_FILE_STALE_MESSAGE)
    response.headers.update(SIGNED_RESPONSE_HEADERS)
    logger.info(
        "rag_document_file_read",
        extra={"event": "rag_document_file_read", "document_id": claims.document_id},
    )
    return response
