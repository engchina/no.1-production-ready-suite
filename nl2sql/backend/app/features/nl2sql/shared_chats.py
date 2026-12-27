"""会話の共有（3 製品共通の `pr_system_settings.chat_sharing` に NL2SQL の会話を渡す。D-7303）。

共有された人の閲覧は、この file の `GET /shared-chats/{conversation_id}` だけ。会話・ジョブの API
（`router.py`）は、共有された人にも今までどおり 404 を返す。DB 管理チャットは対象にしない
（データベースを変える管理の道具で、見る人の権限で中身を出し分けられない）。
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import Request
from pr_backend_core import ApiResponse
from pr_system_settings.chat_sharing.records import ChatShare
from pr_system_settings.chat_sharing.router import build_chat_sharing_router
from pr_system_settings.chat_sharing.service import (
    SHARED_FAILED_ANSWER,
    SHARED_STOPPED_ANSWER,
    ChatSharing,
    ShareSource,
    others_chat_forbidden,
    shared_chat_not_found,
)
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from app.features.nl2sql.models import JobData, JobStatus, SqlChatData
from app.features.nl2sql.service import JOB_CANCELLED_ERROR_CODE, nl2sql_service
from app.security.dependencies import current_principal
from app.security.permissions import CHAT_SHARE_PERMISSION
from app.security.service import get_security_service
from app.settings import get_settings


class SharedSqlTurn(BaseModel):
    """共有された人に返す 1 往復。SQL の結果の行・実行の要約・経過・添付・失敗の理由は持たない。"""

    job_id: str
    question: str
    explanation: str = ""
    sql: str = ""
    # 答えられなかった・止めた回答の、定型の文。
    note: str = ""
    notice: str | None = None
    created_at: str


class SharedSqlChat(BaseModel):
    """共有された会話の、共有した時点までの質問・説明・SQL。"""

    id: str
    title: str
    profile_id: str
    actor_display_name: str
    turns: list[SharedSqlTurn]


def shareable_turns(turns: Sequence[JobData]) -> list[JobData]:
    """分岐（古い順）の、終わったターンだけ。SQL を作ったターンが 1 つも無ければ空。"""
    kept: list[JobData] = []
    for turn in turns:
        if turn.status not in {JobStatus.DONE, JobStatus.ERROR}:
            break
        kept.append(turn)
    return kept if any(_answered(turn) for turn in kept) else []


def _answered(turn: JobData) -> bool:
    return turn.status == JobStatus.DONE and turn.result is not None


def _question(turn: JobData) -> str:
    return turn.question or (turn.result.original_question if turn.result else "")


def shared_turn(turn: JobData) -> SharedSqlTurn:
    base = SharedSqlTurn(job_id=turn.job_id, question=_question(turn), created_at=turn.created_at)
    if turn.result is None or not _answered(turn):
        stopped = turn.error_code == JOB_CANCELLED_ERROR_CODE
        note = SHARED_STOPPED_ANSWER if stopped else SHARED_FAILED_ANSWER
        return base.model_copy(update={"note": note})
    return base.model_copy(
        update={
            "explanation": turn.result.explanation,
            "sql": turn.result.generated_sql.strip(),
            "notice": turn.result.notice,
        }
    )


def _load(
    conversation_id: str, user_uuid: str, turn_id: str | None, *, all_users: bool = False
) -> SqlChatData | None:
    """`turn_id` までの分岐（無ければ最後に使った分岐）。会話・ターンが無ければ None。"""
    try:
        data = nl2sql_service.get_sql_chat(
            conversation_id, actor=user_uuid, all_users=all_users, job_id=turn_id
        )
    except PermissionError:
        return None
    if data is None or turn_id is None:
        return data
    ids = [turn.job_id for turn in data.turns]
    if turn_id not in ids:
        return None
    return data.model_copy(update={"turns": data.turns[: ids.index(turn_id) + 1]})


class _SqlChats:
    share_permission = CHAT_SHARE_PERMISSION

    def can_open(self, principal: Any, target_id: str) -> bool:
        return bool(principal.has_permission("menu.chat") and principal.can_use_profile(target_id))

    async def source(
        self, principal: Any, conversation_id: str, turn_id: str | None
    ) -> ShareSource | None:
        data = await run_in_threadpool(
            _load,
            conversation_id,
            principal.user_uuid,
            turn_id,
            all_users=principal.is_system_admin,
        )
        if data is None:
            return None
        if data.conversation.actor_user_uuid != principal.user_uuid:
            raise others_chat_forbidden()
        kept = shareable_turns(data.turns)
        return ShareSource(
            target_id=data.conversation.profile_id,
            # 自動の名前は最初の質問で、見せない分岐の質問のことがある。見せる範囲から作り直す。
            title=data.conversation.custom_title or (_question(kept[0])[:120] if kept else ""),
            last_turn_id=kept[-1].job_id if kept else None,
        )

    async def existing(self, shares: Sequence[ChatShare]) -> set[str]:
        return await run_in_threadpool(
            nl2sql_service.existing_sql_chats, [item.conversation_id for item in shares]
        )


sharing = ChatSharing(lambda: get_security_service(), _SqlChats())
router = build_chat_sharing_router(
    sharing=sharing,
    get_settings=lambda: get_settings(),
    current_principal=current_principal,
)


@router.get("/shared-chats/{conversation_id}", response_model=ApiResponse[SharedSqlChat])
def get_shared_chat(conversation_id: str, request: Request) -> ApiResponse[SharedSqlChat]:
    """共有された会話の、共有した時点までの質問・説明・SQL。"""
    share, owner = sharing.open(current_principal(request), conversation_id)
    data = _load(conversation_id, share.owner_user_uuid, share.last_turn_id)
    turns = shareable_turns(data.turns) if data is not None else []
    if data is None or not turns or data.conversation.profile_id != share.target_id:
        raise shared_chat_not_found()
    return ApiResponse(
        data=SharedSqlChat(
            id=conversation_id,
            title=share.title,
            profile_id=share.target_id,
            actor_display_name=owner.display_name,
            turns=[shared_turn(turn) for turn in turns],
        )
    )
