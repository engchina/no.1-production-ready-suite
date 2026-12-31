"""一覧に出す利用者の表示名（RAG・Agent の `user_names` と同じ）。

画面の利用者は表示名で出し、UUID・ログイン ID は出さない（#1696）。構成のシステム管理者
（認証テーブルに無い固定の UUID）は、共通認証の `display_identities` が補う。
"""

from __future__ import annotations

import logging

from app.security.dependencies import LOCAL_DEBUG_USER_UUID, local_debug_principal
from app.security.service import get_security_service

logger = logging.getLogger(__name__)


def user_display_names(user_uuids: list[str]) -> dict[str, str]:
    """利用者の UUID → 表示名。引けない利用者は省く（名前は表示の補助。引けなくても一覧は返す）。"""
    names: dict[str, str] = {}
    if LOCAL_DEBUG_USER_UUID in user_uuids:
        names[LOCAL_DEBUG_USER_UUID] = local_debug_principal().display_name
    remaining = [uuid for uuid in user_uuids if uuid and uuid not in names]
    if not remaining:
        return names
    try:
        identities = get_security_service().display_identities(remaining)
    except Exception:
        logger.warning("nl2sql_user_names_unavailable", exc_info=True)
        return names
    for uuid, identity in identities.items():
        names[uuid] = identity.display_name or identity.login_user_id
    return names
