"""更新系の API が、監査ログの操作の名前を持つこと（#7231）。"""

from __future__ import annotations

import pytest
from pr_backend_core.observability.audit_target import AuditTarget, audit_target_var
from pr_system_settings.audit_log.events import unnamed_routes

from app.features.nl2sql.models import AssetCleanupData, AssetRefreshData
from app.features.nl2sql.router import _audited
from app.main import app
from app.security.audit_events import AUDIT_EVENTS
from app.security.permissions import PERMISSION_BY_CODE


def test_every_changing_api_has_an_audit_event() -> None:
    missing, stale = unnamed_routes(app.openapi()["paths"], AUDIT_EVENTS)
    assert missing == [], (
        "`app/security/audit_events.py` に操作の名前か NOT_RECORDED を足してください。"
    )
    assert stale == [], "無くなった API の行を消してください。"


def test_audit_screens_are_menu_names() -> None:
    labels = {item.label for item in PERMISSION_BY_CODE.values()}
    screens = {event.screen for event in AUDIT_EVENTS.values() if event and event.screen}
    # 「アカウント」はログインだけで使える自分の画面（権限のカタログに無い）。
    assert screens - labels == {"アカウント"}


@pytest.mark.parametrize(
    ("data", "failed"),
    [
        (AssetRefreshData(engine="select_ai", refreshed=True), False),
        (AssetRefreshData(engine="select_ai", refreshed=False), True),
        ([AssetCleanupData(engine="select_ai", executed=True, status="cleaned")], False),
        ([AssetCleanupData(engine="select_ai", executed=False, status="skipped")], False),
        ([AssetCleanupData(engine="select_ai", executed=False, status="error")], True),
    ],
)
def test_http_200_without_execution_is_audited_as_a_failure(data: object, failed: bool) -> None:
    """DB のエラー・確認語の不足は HTTP 200 で返るが、監査は「成功」にしない（#7232）。"""
    target = AuditTarget()
    token = audit_target_var.set(target)
    try:
        assert _audited(data) is data
    finally:
        audit_target_var.reset(token)
    assert target.failed is failed
