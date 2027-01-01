"""更新の API は、編集を始めたときの版を求める（D-7584・#7588）。

ここに載せるのは、版を求めない更新の API と、その理由だけ。
"""

from __future__ import annotations

from pr_system_settings.edit_version_coverage import assert_updates_require_version

from app.main import app

_ONE_VALUE = "1 つの値だけを変える"
_OWN_DATA = "本人だけのデータ"
_NO_SCREEN = "画面から呼んでいない"

UPDATES_WITHOUT_VERSION = {
    "PATCH /api/nl2sql/db-admin-chat/conversations/{conversation_id}": _ONE_VALUE,
    "PUT /api/nl2sql/db-admin-chat/conversations/{conversation_id}/turns/{turn_id}/plan": _OWN_DATA,
    "PUT /api/nl2sql/metadata-inputs/sampling-rules": _ONE_VALUE,
    "PATCH /api/nl2sql/select-ai/db-profiles/{profile_name}": _NO_SCREEN,
    "PATCH /api/security/deepsec/config": _ONE_VALUE,
}


def test_updates_require_the_edited_version() -> None:
    assert_updates_require_version(app.openapi(), UPDATES_WITHOUT_VERSION)
