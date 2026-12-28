"""更新系の API が、監査ログの操作の名前を持つこと（#7231）。"""

from __future__ import annotations

from pr_system_settings.audit_log.events import unnamed_routes

from app.main import app
from app.security.audit_events import AUDIT_EVENTS
from app.security.permissions import PERMISSION_BY_CODE


def test_every_changing_api_has_an_audit_event() -> None:
    """回答の書き方の操作（D-7343）も、この一覧で確かめる。"""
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
