"""会話の共有の API（3 製品共通。D-7303）。

- `/chat-shares/*`: 持ち主が、相手を選ぶ・取り消す・見せる範囲を進める。製品の manifest で
  「チャットの共有」の権限を求め、他人の会話は 404（system_admin は、見えるので 403）。
- `/shared-chats`: 自分に共有された会話の一覧。中身は製品の `/shared-chats/{conversation_id}`。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from pr_backend_core import ApiResponse
from pr_backend_core.api import OffsetParams, offset_params, paginate
from pr_backend_core.chat_history_window import (
    ChatHistoryPage,
    chat_history_cutoff,
    chat_history_days,
)
from pr_backend_core.observability.audit_target import set_audit_target
from pr_backend_core.timezones import UtcDatetime
from pydantic import BaseModel, ConfigDict, Field, field_validator
from starlette.concurrency import run_in_threadpool

from ..auth.domain import Principal
from ..auth.errors import SecurityApiError
from ..auth.visibility import can_access_user_data, can_add_user_content
from .records import MAX_SHARED_USERS, ChatShare, ChatShareLimitExceeded
from .service import (
    ChatSharing,
    ShareBlocked,
    ShareSource,
    others_chat_forbidden,
    shared_chat_not_found,
)

MAX_PAGE_SIZE = 100
KEYWORD_MIN_CHARS = 2
_BLOCKED_MESSAGES: dict[ShareBlocked, tuple[int, str]] = {
    "personal_documents": (409, "個人用の資料を使った会話は共有できません。"),
    "no_answer": (409, "終わった回答がない会話は共有できません。"),
    "unavailable": (
        503,
        "個人用の資料を使ったかを確認できません。時間をおいてもう一度お試しください。",
    ),
}


class SharePerson(BaseModel):
    user_uuid: str
    display_name: str
    login_user_id: str
    affiliation: str


class ShareCandidates(BaseModel):
    items: list[SharePerson]
    # 候補がほかにもある（件数は返さない）。
    has_more: bool


class ShareState(BaseModel):
    users: list[SharePerson]
    max_users: int = MAX_SHARED_USERS
    shared_at: UtcDatetime | None
    # 共有した後に、画面に出している分岐の往復が増えた・変わった。
    has_updates: bool
    blocked: ShareBlocked | None


class SharedChatItem(BaseModel):
    conversation_id: str
    title: str
    owner_name: str
    shared_at: UtcDatetime | None


class _TurnRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # 画面に出している分岐の最後の往復。
    turn_id: str = Field(min_length=1, max_length=128)


class ShareUsersRequest(_TurnRequest):
    user_uuids: list[str] = Field(min_length=1, max_length=MAX_SHARED_USERS)

    @field_validator("user_uuids")
    @classmethod
    def _ids(cls, value: list[str]) -> list[str]:
        if any(not item or len(item) > 36 for item in value):
            raise ValueError("相手を選び直してください。")
        return list(dict.fromkeys(value))


def build_chat_sharing_router(
    *,
    sharing: ChatSharing,
    get_settings: Callable[[], object],
    current_principal: Callable[[Request], Principal],
) -> APIRouter:
    router = APIRouter(tags=["chat-sharing"])
    prefix = "/chat-shares/{conversation_id}"

    async def owned(principal: Principal, conversation_id: str, turn_id: str | None) -> ShareSource:
        source = await sharing.product.source(principal, conversation_id, turn_id)
        if source is None:
            raise shared_chat_not_found()
        return source

    def people(user_uuids: list[str]) -> list[SharePerson]:
        identities = sharing.service.display_identities(user_uuids)
        return [
            SharePerson(
                user_uuid=uuid,
                display_name=identities[uuid].display_name,
                login_user_id=identities[uuid].login_user_id,
                affiliation=identities[uuid].affiliation,
            )
            for uuid in user_uuids
            if uuid in identities
        ]

    def blocked_reason(source: ShareSource) -> ShareBlocked | None:
        return source.blocked or (None if source.last_turn_id else "no_answer")

    def state(conversation_id: str, source: ShareSource) -> ShareState:
        store = sharing.service.chat_shares
        users = people(store.user_uuids(conversation_id))
        share = store.get(conversation_id) if users else None
        return ShareState(
            users=users,
            shared_at=None if share is None else share.shared_at,
            has_updates=share is not None
            and source.last_turn_id is not None
            and share.last_turn_id != source.last_turn_id,
            blocked=blocked_reason(source),
        )

    def shareable(principal: Principal, conversation_id: str, source: ShareSource) -> ChatShare:
        blocked = blocked_reason(source)
        if blocked is not None:
            status, message = _BLOCKED_MESSAGES[blocked]
            raise SecurityApiError(
                status,
                message,
                code=f"CHAT_SHARE_{blocked.upper()}",
                retryable=blocked == "unavailable",
            )
        return ChatShare(
            conversation_id=conversation_id,
            owner_user_uuid=principal.user_uuid,
            target_id=source.target_id,
            title=source.title[:200],
            last_turn_id=source.last_turn_id or "",
        )

    @router.get(prefix, response_model=ApiResponse[ShareState])
    async def get_chat_share(
        conversation_id: str,
        request: Request,
        turn_id: Annotated[str | None, Query(max_length=128)] = None,
    ) -> ApiResponse[ShareState]:
        source = await owned(current_principal(request), conversation_id, turn_id)
        return ApiResponse(data=await run_in_threadpool(state, conversation_id, source))

    @router.get(f"{prefix}/candidates", response_model=ApiResponse[ShareCandidates])
    async def search_chat_share_candidates(
        conversation_id: str,
        request: Request,
        keyword: Annotated[str, Query(max_length=100)],
    ) -> ApiResponse[ShareCandidates]:
        principal = current_principal(request)
        source = await owned(principal, conversation_id, None)
        # 1 文字や空白だけで、全員の一覧を取れる形にしない。
        if len("".join(keyword.split())) < KEYWORD_MIN_CHARS:
            return ApiResponse(data=ShareCandidates(items=[], has_more=False))
        found, has_more = await run_in_threadpool(
            sharing.candidates, principal, conversation_id, source, keyword
        )
        return ApiResponse(
            data=ShareCandidates(
                items=[
                    SharePerson(
                        user_uuid=item.user_uuid,
                        display_name=item.display_name,
                        login_user_id=item.login_user_id,
                        affiliation=item.affiliation,
                    )
                    for item in found
                ],
                has_more=has_more,
            )
        )

    @router.post(f"{prefix}/users", response_model=ApiResponse[ShareState])
    async def share_chat(
        conversation_id: str, payload: ShareUsersRequest, request: Request
    ) -> ApiResponse[ShareState]:
        principal = current_principal(request)
        # 監査ログには、会話と相手の ID だけを残す（会話の名前・本文は残さない）。
        set_audit_target(target_id=conversation_id, name=", ".join(payload.user_uuids))
        source = await owned(principal, conversation_id, payload.turn_id)
        share = shareable(principal, conversation_id, source)

        def add() -> ShareState:
            sharing.assert_receivable(principal, source, payload.user_uuids)
            try:
                sharing.service.chat_shares.add(share, payload.user_uuids)
            except ChatShareLimitExceeded as exc:
                raise SecurityApiError(
                    409,
                    f"1 つの会話を見せられるのは {MAX_SHARED_USERS} 人までです。",
                    code="CHAT_SHARE_LIMIT_EXCEEDED",
                ) from exc
            return state(conversation_id, source)

        return ApiResponse(data=await run_in_threadpool(add))

    @router.post(f"{prefix}/refresh", response_model=ApiResponse[ShareState])
    async def refresh_chat_share(
        conversation_id: str, payload: _TurnRequest, request: Request
    ) -> ApiResponse[ShareState]:
        principal = current_principal(request)
        set_audit_target(target_id=conversation_id)
        source = await owned(principal, conversation_id, payload.turn_id)
        share = shareable(principal, conversation_id, source)

        def refresh() -> ShareState:
            if not sharing.service.chat_shares.refresh(share):
                raise SecurityApiError(
                    409, "この会話は共有されていません。", code="CHAT_SHARE_NOT_FOUND"
                )
            return state(conversation_id, source)

        return ApiResponse(data=await run_in_threadpool(refresh))

    @router.delete(f"{prefix}/users/{{user_uuid}}", response_model=ApiResponse[bool])
    async def revoke_chat_share(
        conversation_id: str, user_uuid: str, request: Request
    ) -> ApiResponse[bool]:
        """1 人の共有を取り消す（すぐ見えなくなる）。もう無ければ何もしない。"""
        principal = current_principal(request)
        set_audit_target(target_id=conversation_id, name=user_uuid)

        def revoke() -> bool:
            store = sharing.service.chat_shares
            share = store.get(conversation_id)
            # 会話の中身は読まない。対象のプロファイルの権限を失っても、取り消しはできる。
            if share is None or not can_access_user_data(principal, share.owner_user_uuid):
                raise shared_chat_not_found()
            if not can_add_user_content(principal, share.owner_user_uuid):
                raise others_chat_forbidden()
            return store.remove(conversation_id, user_uuid)

        return ApiResponse(data=await run_in_threadpool(revoke))

    @router.get("/shared-chats", response_model=ApiResponse[ChatHistoryPage[SharedChatItem]])
    async def list_shared_chats(
        request: Request,
        paging: Annotated[
            OffsetParams, Depends(offset_params(default=MAX_PAGE_SIZE, max_limit=MAX_PAGE_SIZE))
        ],
    ) -> ApiResponse[ChatHistoryPage[SharedChatItem]]:
        """自分に共有された会話（新しい共有が先）。期間は自分の会話の履歴と同じ。"""
        principal = current_principal(request)
        days = chat_history_days(get_settings())
        shares = await run_in_threadpool(sharing.received, principal, chat_history_cutoff(days))
        existing = await sharing.product.existing(shares) if shares else set()
        # ponytail: 見せてよいかは製品の権限で決まるので、1 人分を読んでから分ける。1 人が受け取る
        # 共有が数千件になったら、SQL のページングに移す。
        shares = [item for item in shares if item.conversation_id in existing]
        page = shares[paging.offset : paging.offset + paging.limit]
        names = await run_in_threadpool(
            sharing.service.display_identities, sorted({item.owner_user_uuid for item in page})
        )
        items = [
            SharedChatItem(
                conversation_id=item.conversation_id,
                title=item.title,
                owner_name=names[item.owner_user_uuid].display_name
                if item.owner_user_uuid in names
                else "",
                shared_at=item.shared_at,
            )
            for item in page
        ]
        return ApiResponse(
            data=ChatHistoryPage[SharedChatItem].from_page(
                paginate(items, total=len(shares), limit=paging.limit, offset=paging.offset),
                history_days=days,
            )
        )

    return router
