"""DB 管理の操作の監査の 1 行（3 製品共通の監査ログの `admin_sql`。#2264・#7232）。

画面と操作の名前は、呼ばれた API の名前（`app.security.audit_events`）にそろえ、要求の「操作」の
行の代わりに 1 行だけ残す。要求の外（背景の job）では、下の名前を使う。
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from pr_system_settings.audit_log.middleware import current_request_fields
from pr_system_settings.audit_log.records import AuditLogEntry

from app.security.audit_events import AUDIT_EVENTS
from app.security.request_actor import current_actor_context

_JOB_NAMES = {"synthetic_data_generate": ("サンプルデータ管理", "合成データを生成")}
_DEFAULT_NAMES = ("管理 SQL を実行", "データベースを変更")


def admin_audit_entry(
    *,
    operation: str,
    target: str,
    outcome: str,
    detail: Mapping[str, Any],
    restricted: Mapping[str, Any],
    target_id: str = "",
) -> AuditLogEntry:
    fields = current_request_fields()
    event = AUDIT_EVENTS.get((fields["http_method"], fields["route"]))
    screen, name = (
        (event.screen, event.operation) if event else _JOB_NAMES.get(operation, _DEFAULT_NAMES)
    )
    return AuditLogEntry(
        occurred_at=datetime.now(UTC),
        category="operation",
        action="admin_sql",
        product="nl2sql",
        screen=screen,
        operation=name,
        target_id=target_id,
        target_name=target,
        result="success" if outcome == "success" else "failure",
        detail={key: value for key, value in detail.items() if value not in (None, [])},
        restricted={key: value for key, value in restricted.items() if value not in ("", {}, None)},
        **{**fields, **_actor_fields(fields)},
    )


def _actor_fields(fields: Mapping[str, Any]) -> dict[str, str]:
    """背景の job では要求の利用者が無いので、job を始めた利用者の名前を読む。"""
    user_uuid = current_actor_context().user_uuid
    if fields.get("user_uuid") or not user_uuid:
        return {}
    from app.security.service import SecurityApiError, get_security_service

    try:
        user = get_security_service().principal_for_worker(user_uuid)
    except SecurityApiError:
        return {"user_uuid": user_uuid}  # 途中で無効になった利用者。だれかは ID で残す
    return {
        "user_uuid": user_uuid,
        "login_user_id": user.login_user_id,
        "user_name": user.display_name,
    }
