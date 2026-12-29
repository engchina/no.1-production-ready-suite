"""会話の共有の判定（3 製品共通。D-7303）。会話の中身は `ChatShareProduct` の製品が返す。"""

from __future__ import annotations

import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol

from ..auth.domain import Principal
from ..auth.errors import SecurityApiError
from ..auth.service import AuthService
from ..auth.visibility import (
    OTHERS_CONTENT_FORBIDDEN_CODE,
    OTHERS_CONTENT_FORBIDDEN_STATUS,
    OWNER_NOT_FOUND_STATUS,
    can_view_shared_chat,
)
from .records import ChatShare

logger = logging.getLogger(__name__)

# 共有・人の追加・更新ができない理由。`unavailable` は、個人用の資料を使ったかを確かめられない。
type ShareBlocked = Literal["personal_documents", "no_answer", "unavailable"]

# 共有した会話に出す、答えられなかった回答の文。失敗の理由・詳細は持ち主だけが見る。
SHARED_FAILED_ANSWER = "回答を作成できませんでした。"
SHARED_STOPPED_ANSWER = "回答の作成を停止しました。"

CANDIDATE_LIMIT = 20
# 1 回の検索で権限を確かめる人数。超えた分は、語を足して絞り込んでもらう。
CANDIDATE_SCAN_LIMIT = 200


@dataclass(frozen=True, slots=True)
class ShareSource:
    """持ち主が共有しようとしている会話の、今の状態。"""

    target_id: str
    title: str
    # 画面に出している分岐の、終わった最後の往復。無ければ None。
    last_turn_id: str | None
    blocked: ShareBlocked | None = None


class ChatShareProduct(Protocol):
    """製品が渡す、会話と権限の読み取り。"""

    @property
    def share_permission(self) -> str: ...
    def can_open(self, principal: Any, target_id: str) -> bool:
        """チャットの権限と、会話の対象（プロファイル・業務 Agent）の権限があるか。"""

    async def source(
        self, principal: Any, conversation_id: str, turn_id: str | None
    ) -> ShareSource | None:
        """自分の会話の、`turn_id` を含む分岐の状態。自分の会話でない・無い往復なら None。

        system_admin が開いた他人の会話は `others_chat_forbidden` を送出する。
        """

    async def existing(self, shares: Sequence[ChatShare]) -> set[str]:
        """今もある（削除されていない）会話の ID。"""


def shared_chat_not_found() -> SecurityApiError:
    return SecurityApiError(
        OWNER_NOT_FOUND_STATUS, "会話が見つかりません。", code="SHARED_CHAT_NOT_FOUND"
    )


def others_chat_forbidden() -> SecurityApiError:
    """system_admin には他人の会話が見えるが、共有を変えられるのは持ち主だけ（D-3244 の規則）。"""
    return SecurityApiError(
        OTHERS_CONTENT_FORBIDDEN_STATUS,
        "他の利用者の会話の共有は変更できません。",
        code=OTHERS_CONTENT_FORBIDDEN_CODE,
    )


class ChatSharing:
    """共有の印と、見える条件。"""

    def __init__(self, get_service: Callable[[], AuthService], product: ChatShareProduct) -> None:
        self._get_service = get_service
        self.product = product

    @property
    def service(self) -> AuthService:
        return self._get_service()

    def _owner(self, user_uuid: str) -> Principal | None:
        """持ち主の今の権限。無効・削除済み・一時パスワードのままなら None。"""
        try:
            owner = self.service.principal_for_worker(user_uuid)
        except SecurityApiError as exc:
            if exc.status_code == 403:
                return None
            raise
        # OAuth が有効なときは `principal_for_worker` が通すので、ここでも確かめる（#6022）。
        return None if owner.force_password_change else owner

    def _visible(self, viewer: Principal, owner: Principal | None, share: ChatShare) -> bool:
        return can_view_shared_chat(
            viewer,
            owner,
            share_permission=self.product.share_permission,
            can_open=lambda principal: self.product.can_open(principal, share.target_id),
        )

    def open(self, viewer: Principal, conversation_id: str) -> tuple[ChatShare, Principal]:
        """共有された会話の印と持ち主。見せてはいけなければ 404（読むたびに呼ぶ）。"""
        share = self.service.chat_shares.shared_with(viewer.user_uuid, conversation_id)
        owner = None if share is None else self._owner(share.owner_user_uuid)
        if share is None or owner is None or not self._visible(viewer, owner, share):
            raise shared_chat_not_found()
        return share, owner

    def received(self, viewer: Principal, since: datetime | None) -> list[ChatShare]:
        """共有された会話のうち、今も見せてよいもの（会話があるかは呼び出し側が確かめる）。"""
        shares = self.service.chat_shares.received(viewer.user_uuid, since)
        owners = {uuid: self._owner(uuid) for uuid in {item.owner_user_uuid for item in shares}}
        return [
            item for item in shares if self._visible(viewer, owners[item.owner_user_uuid], item)
        ]

    def _can_receive(self, principal: Principal, source: ShareSource, owner: Principal) -> bool:
        return principal.user_uuid != owner.user_uuid and self.product.can_open(
            principal, source.target_id
        )

    def candidates(
        self, owner: Principal, conversation_id: str, source: ShareSource, keyword: str
    ) -> tuple[list[Principal], bool]:
        """この会話を見せられる人（まだ見られない人だけ）と、続きがあるか。"""
        shared = set(self.service.chat_shares.user_uuids(conversation_id))
        found = self.service.search_active_principals(keyword, limit=CANDIDATE_SCAN_LIMIT)
        people = [
            item
            for item in found
            if item.user_uuid not in shared and self._can_receive(item, source, owner)
        ]
        truncated = len(people) > CANDIDATE_LIMIT or len(found) >= CANDIDATE_SCAN_LIMIT
        return people[:CANDIDATE_LIMIT], truncated

    def assert_receivable(
        self, owner: Principal, source: ShareSource, user_uuids: Sequence[str]
    ) -> None:
        """選んだ人が、今も有効で、この会話の対象を使えるか（画面の候補だけに頼らない）。"""
        for user_uuid in user_uuids:
            user = self.service.store.get_user(user_uuid)
            receiver = (
                self.service.principal_for_user(user)
                if user is not None and user.status == "ACTIVE"
                else None
            )
            if receiver is None or not self._can_receive(receiver, source, owner):
                raise SecurityApiError(
                    409,
                    "この会話を見せられない相手が含まれています。もう一度選んでください。",
                    code="CHAT_SHARE_USER_UNAVAILABLE",
                )


def forget_chat_share(get_service: Callable[[], AuthService], conversation_id: str) -> None:
    """会話を削除した後に、共有の印も消す。

    失敗しても会話の削除は成功のまま（見る側は、会話が無いことで 404 になる）。
    """
    try:
        get_service().chat_shares.delete(conversation_id)
    except SecurityApiError as exc:
        logger.warning("chat_share_delete_failed", extra={"error_code": exc.code})
