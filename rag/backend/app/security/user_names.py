"""一覧に出す利用者の表示名（実行履歴 #1890。Agent の `user_names` と同じ）。

画面の利用者は表示名で出し、UUID・ログイン ID は出さない（#1696）。構成のシステム管理者
（認証テーブルに無い固定の UUID）は、共通認証の `display_identities` が
表示名「システム管理者」で補う。
削除済みの利用者は省き、画面は「（削除済みのユーザー）」と出す。名前を読めなかった人は省かず、
読めなかったことが分かる文を返す（#7684）。
"""

from __future__ import annotations

import logging

from pr_system_settings.auth.domain import USER_NAME_UNAVAILABLE_LABEL

from app.security.dependencies import local_debug_principal
from app.security.domain import LOCAL_DEBUG_USER_UUID
from app.security.service import get_security_service

logger = logging.getLogger(__name__)


def existing_user_names(user_uuids: list[str]) -> dict[str, str]:
    """今もいる利用者の UUID → 表示名。ここに無い利用者は削除済み（#7274）。

    ``user_display_names`` と違い、認証テーブルを読めないときは例外のままにする（利用者がいるのに
    「削除済み」と出して、資料を消させないため）。
    """
    names: dict[str, str] = {}
    if LOCAL_DEBUG_USER_UUID in user_uuids:
        names[LOCAL_DEBUG_USER_UUID] = local_debug_principal().display_name
    remaining = [uuid for uuid in user_uuids if uuid and uuid not in names]
    if remaining:
        for uuid, identity in get_security_service().display_identities(remaining).items():
            names[uuid] = identity.display_name or identity.login_user_id
    return names


def user_display_names(user_uuids: list[str]) -> dict[str, str]:
    """利用者の UUID → 表示名（ローカル利用者・構成のシステム管理者を含む）。削除済みの人は省く。"""
    names: dict[str, str] = {}
    if LOCAL_DEBUG_USER_UUID in user_uuids:
        names[LOCAL_DEBUG_USER_UUID] = local_debug_principal().display_name
    remaining = [uuid for uuid in user_uuids if uuid and uuid not in names]
    if not remaining:
        return names
    try:
        identities = get_security_service().display_identities(remaining)
    except Exception:  # noqa: BLE001 - 名前は表示の補助。引けなくても一覧は返す
        logger.warning("rag_user_names_unavailable", exc_info=True)
        return names | dict.fromkeys(remaining, USER_NAME_UNAVAILABLE_LABEL)
    for uuid, identity in identities.items():
        names[uuid] = identity.display_name or identity.login_user_id
    return names
