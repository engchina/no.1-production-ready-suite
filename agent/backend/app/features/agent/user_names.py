"""集計・一覧に出す利用者の表示名（#772 / #774 / #1696）。

画面の利用者は表示名で出す（サイドナビのアカウント欄の 1 行目だけがログイン ID。#1696）。
構成のシステム管理者（認証テーブルに無い固定の UUID）は共通認証の `display_names` が
表示名「システム管理者」で補う。削除済みの利用者は「名前（削除済み）」で返し（D-7684）、名前の
残っていない人は省いて、画面は UUID・ログイン ID を出さずに「（削除済みのユーザー）」と出す。
名前を読めなかった人は省かず、読めなかったことが分かる文を返す（一時的な失敗で、今いる利用者を
削除済みと出さない。#7684）。
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from datetime import datetime

from pr_system_settings.auth.domain import USER_NAME_UNAVAILABLE_LABEL

from app.security.dependencies import local_debug_principal
from app.security.domain import LOCAL_DEBUG_USER_UUID
from app.security.service import get_security_service

logger = logging.getLogger(__name__)


def user_display_names(user_uuids: list[str]) -> dict[str, str]:
    """利用者の UUID → 表示名（ローカル利用者・構成のシステム管理者を含む）。"""
    names: dict[str, str] = {}
    if LOCAL_DEBUG_USER_UUID in user_uuids:
        names[LOCAL_DEBUG_USER_UUID] = local_debug_principal().display_name
    remaining = [uuid for uuid in user_uuids if uuid and uuid not in names]
    if not remaining:
        return names
    try:
        return names | get_security_service().display_names(remaining)
    except Exception:  # noqa: BLE001 - 名前は表示の補助。引けなくても集計は返す
        logger.warning("agent_user_names_unavailable", exc_info=True)
        return names | dict.fromkeys(remaining, USER_NAME_UNAVAILABLE_LABEL)


def login_display_names(
    records: Sequence[tuple[str, datetime | None]],
) -> dict[tuple[str, datetime | None], str]:
    """（ログイン ID, 記録の日時）→ 表示名（承認の判断者・版の公開者など、ログイン ID だけを記録した
    項目。#1696）。

    同じログイン ID で作り直した別の人と混ぜないように、記録の日時に使っていた人を引く（#7684）。
    local のローカル利用者・構成のシステム管理者を含む。名前の残っていない人と記号（`system`・
    `system:…`）は省く。
    """
    local = local_debug_principal()
    names = {record: local.display_name for record in records if record[0] == local.login_user_id}
    remaining = [
        record
        for record in records
        if record[0] and record not in names and record[0].partition(":")[0] != "system"
    ]
    if not remaining:
        return names
    try:
        return names | get_security_service().display_names_by_login(remaining)
    except Exception:  # noqa: BLE001 - 名前は表示の補助。引けなくても一覧は返す
        logger.warning("agent_login_names_unavailable", exc_info=True)
        return names | dict.fromkeys(remaining, USER_NAME_UNAVAILABLE_LABEL)
