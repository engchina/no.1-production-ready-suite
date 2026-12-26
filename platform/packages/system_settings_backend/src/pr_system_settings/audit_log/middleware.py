"""応答の終わりに、監査ログを 1 要求 1 件だけ記録する ASGI middleware（#7231）。

認証・認可は `/api` の dependency（`authorize_request`）が行い、利用者を `request.state` に置く。
ここではその結果・照合済みの route・HTTP の status を読むだけで、要求の本文は読まない。

- 403（権限が無い・他の利用者のデータへの追加・CSRF の不一致）はアクセスの「権限による拒否」。
- ログインしていない要求（401）は、ログインの失敗だけを記録する。
- 添付で返した応答は、表に名前が無くてもダウンロードとして記録する。
- 応答の途中で例外になった要求は、HTTP の status が 200 でも失敗にする。
- 記録できなくても応答は変えない（診断ログに残す）。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from http import HTTPStatus
from typing import Any

from fastapi import Request
from pr_backend_core.observability.audit_target import AuditTarget, audit_target_var
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ..auth.dependencies import permission_route_path
from .events import (
    DENIED_OPERATION,
    DOWNLOAD_EVENT,
    LOGIN_EVENT,
    MCP_EVENT,
    AuditEvent,
    AuditEvents,
)
from .records import AuditLogEntry
from .writer import AuditLog

logger = logging.getLogger(__name__)


class AuditLogMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        product: str,
        events: AuditEvents,
        audit_log: Callable[[], AuditLog],
    ) -> None:
        self.app = app
        self.product = product
        self.events = events
        self.audit_log = audit_log

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        target = AuditTarget(request=Request(scope))
        token = audit_target_var.set(target)
        started = datetime.now(UTC)
        status: int | None = None
        attachment = False

        async def send_with_status(message: Message) -> None:
            nonlocal status, attachment
            if message["type"] == "http.response.start":
                status = message["status"]
                disposition = Headers(raw=message.get("headers", [])).get("content-disposition", "")
                attachment = disposition.lower().startswith("attachment")
            await send(message)

        try:
            await self.app(scope, receive, send_with_status)
        except asyncio.CancelledError:
            raise
        except Exception:
            # 外側の ServerErrorMiddleware が 500 にする。
            status = status or HTTPStatus.INTERNAL_SERVER_ERROR
            target.failed = True
            raise
        finally:
            audit_target_var.reset(token)
            try:
                entry = self._entry(Request(scope), target, status, attachment, started)
                if entry is not None:
                    self.audit_log().record(entry)
            except Exception:
                logger.exception("audit_log_record_failed")

    def _entry(
        self,
        request: Request,
        target: AuditTarget,
        status: int | None,
        attachment: bool,
        started: datetime,
    ) -> AuditLogEntry | None:
        if "route" not in request.scope:
            return None  # どの route にも当たらない URL
        route = permission_route_path(request)
        event = self.events.get((request.method, route))
        if attachment:
            event = event or DOWNLOAD_EVENT
        elif event is not None and event.only_attachment and status != HTTPStatus.FORBIDDEN:
            event = None
        user = getattr(request.state, "principal", None) or getattr(
            request.state, "audit_login_user", None
        )
        api_key = getattr(request.state, "api_key", None)
        denied = status == HTTPStatus.FORBIDDEN and user is not None
        if event is MCP_EVENT and not denied and (api_key is None or not target.target_name):
            # Agent からの呼び出し（サービストークン）と、接続の手順（initialize・tools/list）。
            return None
        success = status is not None and status < HTTPStatus.BAD_REQUEST and not target.failed
        if not denied and (target.recorded == "failure" or (target.recorded and success)):
            return None  # 業務の処理が、同じ操作の詳しい行を書いた
        if not denied and (event is None or (user is None and event is not LOGIN_EVENT)):
            return None
        # 署名つき URL の `{token}` は読む資格そのものなので、対象の ID に使わない。
        target_id = target.target_id or " / ".join(
            str(value) for name, value in request.path_params.items() if name != "token"
        )
        target_name = target.target_name
        if denied:
            # 何をしようとして拒まれたかを対象に残す。
            target_name = " / ".join(
                filter(
                    None, (event.operation if event else f"{request.method} {route}", target_name)
                )
            )
            event = AuditEvent("access", "denied", event.screen if event else "", DENIED_OPERATION)
        assert event is not None  # nosec B101 - 上の分岐で None は返している
        return AuditLogEntry(
            occurred_at=started,
            category=event.category,
            action=event.action,
            product=self.product,
            screen=event.screen,
            operation=event.operation,
            target_id=target_id,
            target_name=target_name,
            result="success" if success else "failure",
            http_status=status,
            **request_fields(request),
        )


def request_fields(request: Request) -> dict[str, Any]:
    """要求から分かる項目（だれが・どこから・どの API で）。"""
    user = getattr(request.state, "principal", None) or getattr(
        request.state, "audit_login_user", None
    )
    return {
        "user_uuid": getattr(user, "user_uuid", ""),
        "login_user_id": getattr(user, "login_user_id", ""),
        "user_name": getattr(user, "display_name", ""),
        "user_affiliation": getattr(user, "affiliation", ""),
        "api_key_name": getattr(getattr(request.state, "api_key", None), "name", ""),
        "client_ip": request.client.host if request.client else "",
        "http_method": request.method,
        "route": permission_route_path(request),
        "request_id": str(getattr(request.state, "request_id", "") or ""),
    }


def current_request_fields() -> dict[str, Any]:
    """今の要求の項目。要求の外（背景の処理）では、API の無い行にする。"""
    target = audit_target_var.get()
    if target is None or target.request is None or "route" not in target.request.scope:
        return {"http_method": "-", "route": "-"}
    return request_fields(target.request)
