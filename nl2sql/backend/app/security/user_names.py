"""一覧に出す利用者の表示名（RAG・Agent の `user_names` と同じ）。

画面の利用者は表示名で出し、UUID・ログイン ID は出さない（#1696）。構成のシステム管理者
（認証テーブルに無い固定の UUID）は、共通認証の `display_names` が補う。
削除済みの利用者は「名前（削除済み）」で返す（D-7684）。名前の残っていない人は省く。
名前を読めなかった人は省かず、読めなかったことが分かる文を返す（#7684）。
"""

from __future__ import annotations

import logging

from pr_system_settings.auth.domain import USER_NAME_UNAVAILABLE_LABEL

from app.security.dependencies import LOCAL_DEBUG_USER_UUID, local_debug_principal
from app.security.service import get_security_service

logger = logging.getLogger(__name__)


def user_display_names(user_uuids: list[str]) -> dict[str, str]:
    """利用者の UUID → 表示名（読めなくても一覧は返す）。"""
    names: dict[str, str] = {}
    if LOCAL_DEBUG_USER_UUID in user_uuids:
        names[LOCAL_DEBUG_USER_UUID] = local_debug_principal().display_name
    remaining = [uuid for uuid in user_uuids if uuid and uuid not in names]
    if not remaining:
        return names
    try:
        return names | get_security_service().display_names(remaining)
    except Exception:
        logger.warning("nl2sql_user_names_unavailable", exc_info=True)
        return names | dict.fromkeys(remaining, USER_NAME_UNAVAILABLE_LABEL)
