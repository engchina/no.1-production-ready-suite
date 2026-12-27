"""会話の共有（3 製品共通の `pr_system_settings.chat_sharing` に RAG の会話を渡す。D-7303）。

共有された人の閲覧は、この file の `GET /shared-chats/{conversation_id}` だけ。会話の API
（`routes/chat.py`）は、共有された人にも今までどおり 404 を返す。
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import Request
from pr_system_settings.chat_sharing.masking import SourceNames
from pr_system_settings.chat_sharing.records import ChatShare
from pr_system_settings.chat_sharing.router import build_chat_sharing_router
from pr_system_settings.chat_sharing.service import (
    ChatSharing,
    ShareSource,
    others_chat_forbidden,
    shared_chat_not_found,
)
from starlette.concurrency import run_in_threadpool

from app.api.routes import chat
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.rag.chat_branch import question_tree
from app.rag.personal_documents import used_personal_documents
from app.rag.request_context import shared_conversation_reader
from app.rag.saved_evidence import readable_document_ids, visible_citations
from app.rag.shared_chat import (
    shareable_citations,
    shareable_messages,
    shared_message,
    shared_title,
)
from app.schemas.chat import ConversationDetail
from app.schemas.common import ApiResponse
from app.security.dependencies import current_principal
from app.security.domain import as_principal
from app.security.permissions import CHAT_SHARE, MENU_CHAT
from app.security.service import get_security_service


class _RagChats:
    share_permission = CHAT_SHARE

    def can_open(self, principal: Any, target_id: str) -> bool:
        return principal.has_permission(MENU_CHAT) and as_principal(
            principal
        ).can_use_search_answer_profile(target_id)

    async def source(
        self, principal: Any, conversation_id: str, turn_id: str | None
    ) -> ShareSource | None:
        chat._require_chat_enabled(get_settings())
        oracle = OracleClient()
        conversation = await oracle.get_conversation(conversation_id)
        if conversation is None:
            return None
        if not chat._owned_by_caller(conversation):
            raise others_chat_forbidden()
        messages = await oracle.list_messages(conversation_id)
        tree = question_tree(messages)
        if turn_id is not None and turn_id not in tree:
            return None
        kept, last = shareable_messages(
            messages, turn_id or tree.leaf(conversation.active_message_id)
        )
        return ShareSource(
            target_id=conversation.search_answer_profile_id,
            title=shared_title(conversation.title, messages, kept[0].content if kept else ""),
            last_turn_id=last,
            # 会話のどこかで個人用の資料を使ったら共有しない（回答に中身が残る。D-7274）。
            blocked=(
                "personal_documents"
                if used_personal_documents(item.file_scope for item in messages)
                else None
            ),
        )

    async def existing(self, shares: Sequence[ChatShare]) -> set[str]:
        return await OracleClient().existing_conversation_ids(
            [item.conversation_id for item in shares]
        )


sharing = ChatSharing(lambda: get_security_service(), _RagChats())
router = build_chat_sharing_router(
    sharing=sharing,
    get_settings=lambda: get_settings(),
    current_principal=current_principal,
)


@router.get("/shared-chats/{conversation_id}", response_model=ApiResponse[ConversationDetail])
async def get_shared_chat(
    conversation_id: str, request: Request
) -> ApiResponse[ConversationDetail]:
    """共有された会話の、共有した時点までの質問と回答。

    根拠は見る人の今の権限で判定し、見られない根拠は件数だけを返す。添付・処理の経過・別の分岐・
    検索の範囲は返さない。
    """
    chat._require_chat_enabled(get_settings())
    share, owner = await run_in_threadpool(
        sharing.open, current_principal(request), conversation_id
    )
    oracle = OracleClient()
    with shared_conversation_reader(share.owner_user_uuid):
        conversation = await oracle.get_conversation(conversation_id)
        messages = await oracle.list_messages(conversation_id) if conversation else []
    if conversation is None or share.last_turn_id not in question_tree(messages):
        raise shared_chat_not_found()
    kept, _last = shareable_messages(messages, share.last_turn_id)
    if not kept or used_personal_documents(item.file_scope for item in kept):
        raise shared_chat_not_found()
    citations = {item.id: chat._saved_citations(item) for item in kept}
    readable = await readable_document_ids(oracle, list(citations.values()))
    shown = {
        key: shareable_citations(visible_citations(items, readable)[0])
        for key, items in citations.items()
    }
    names = SourceNames.of(
        (item.file_name for items in shown.values() for item in items),
        (
            item.file_name
            for key, items in citations.items()
            for item in items
            if item not in shown[key]
        ),
    )
    return ApiResponse(
        data=ConversationDetail(
            id=conversation.id,
            search_answer_profile_id=conversation.search_answer_profile_id,
            title=share.title,
            message_count=len(kept),
            created_at=conversation.created_at,
            updated_at=share.shared_at or conversation.updated_at,
            owned=False,
            actor_display_name=owner.display_name,
            messages=[
                shared_message(
                    chat._to_chat_message(item),
                    citations[item.id],
                    shown[item.id],
                    names,
                )
                for item in kept
            ],
        )
    )
