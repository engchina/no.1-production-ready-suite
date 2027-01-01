"""更新の API は、編集を始めたときの版を求める（D-7584・#7588）。

ここに載せるのは、版を求めない更新の API と、その理由だけ。
"""

from __future__ import annotations

from pr_system_settings.edit_version_coverage import assert_updates_require_version

from app.main import app

_OWN_DATA = "本人だけのデータ"
_ONE_VALUE = "1 つの値だけを変える"
_NO_SCREEN = "画面から呼んでいない"
_LATER_REVIEW = "#7588 の NL2SQL の PR で、同じ管理者の評価とそろえて版を求める"

UPDATES_WITHOUT_VERSION = {
    "PUT /api/runs/{run_id}/feedback": _OWN_DATA,
    "PATCH /api/threads/{thread_id}": _ONE_VALUE,
    "PUT /api/settings/chat-attachments": _ONE_VALUE,
    "PATCH /api/settings/trace-policy": _NO_SCREEN,
    "PUT /api/runs/{run_id}/admin-review": _LATER_REVIEW,
}


def test_updates_require_the_edited_version() -> None:
    assert_updates_require_version(app.openapi(), UPDATES_WITHOUT_VERSION)
