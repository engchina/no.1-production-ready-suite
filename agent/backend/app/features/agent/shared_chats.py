"""会話の共有（3 製品共通の `pr_system_settings.chat_sharing` に Agent の会話を渡す。D-7303）。

共有された人の閲覧は、この file の `GET /shared-chats/{conversation_id}*` だけ。会話・Run の API
（`router.py`）は、共有された人にも今までどおり 404 を返す。
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from functools import partial
from typing import Annotated, Any

from fastapi import HTTPException, Query, Request, Response
from pr_backend_core import ApiResponse
from pr_system_settings.chat_sharing.records import ChatShare
from pr_system_settings.chat_sharing.router import build_chat_sharing_router
from pr_system_settings.chat_sharing.service import (
    ChatSharing,
    ShareBlocked,
    ShareSource,
    others_chat_forbidden,
    shared_chat_not_found,
)
from starlette.concurrency import run_in_threadpool

import app.settings as app_settings
from app.features.agent.evidence_access import unreadable_documents
from app.features.agent.rag_figures import (
    RunFigureUrlData,
    RunFigureUrlError,
    RunSourcePreviewData,
    _rag_service_client,
    issue_run_figure_url,
    issue_run_source_preview,
)
from app.features.agent.router import _evidence_artifacts, principal_agent_ids
from app.features.agent.runtime import (
    RunState,
    ThreadData,
    ThreadNotFoundError,
    automatic_thread_title,
    runtime_repository,
)
from app.features.agent.shared_chat import (
    SharedThreadView,
    saved_evidence,
    shareable_runs,
    shared_evidence_document_ids,
    shared_run,
)
from app.features.agent.tools import ExternalToolError
from app.security.dependencies import current_principal
from app.security.domain import as_principal
from app.security.permissions import CHAT_SHARE, MENU_CHAT
from app.security.service import get_security_service

logger = logging.getLogger(__name__)

PERSONAL_USAGE_TOOL = "rag_personal_document_usage"
PERSONAL_USAGE_PURPOSE = "chat_share"

type DocumentId = Annotated[str, Query(min_length=1, max_length=128)]
type ChunkId = Annotated[str, Query(min_length=1, max_length=512)]


def _personal_documents_blocked(runs: Sequence[RunState]) -> ShareBlocked | None:
    """会話で RAG を使った人が、個人用の資料を登録したことがあれば共有しない（D-7274 の判定）。

    Agent の記録からは、道具が読んだ資料が個人用だったかを後から確かめられない（消した資料も
    ある）。RAG に確かめられないときも共有しない。
    """
    users = {run.created_by_user_uuid or run.thread_owner_user_uuid: run for run in runs}
    for user_uuid, run in users.items():
        if not user_uuid:
            return "unavailable"
        try:
            client, trace_id = _rag_service_client(run, user_uuid, PERSONAL_USAGE_PURPOSE)
            output = client.call_tool(PERSONAL_USAGE_TOOL, {}, idempotent=True, trace_id=trace_id)
        except (RunFigureUrlError, ExternalToolError) as exc:
            logger.warning(
                "agent_chat_share_personal_check_failed",
                extra={"run_id": run.id, "error_type": type(exc).__name__},
            )
            return "unavailable"
        registered = output.get("registered")
        if registered is not False:
            return "personal_documents" if registered is True else "unavailable"
    return None


class _AgentChats:
    share_permission = CHAT_SHARE

    def can_open(self, principal: Any, target_id: str) -> bool:
        if not principal.has_permission(MENU_CHAT):
            return False
        allowed = principal_agent_ids(as_principal(principal))
        return allowed is None or target_id in allowed

    async def source(
        self, principal: Any, conversation_id: str, turn_id: str | None
    ) -> ShareSource | None:
        try:
            thread = await run_in_threadpool(
                runtime_repository.get_thread,
                conversation_id,
                user_uuid=principal.user_uuid,
                all_users=principal.is_system_admin,
                run_id=turn_id,
            )
            facts = await run_in_threadpool(runtime_repository.thread_share_facts, conversation_id)
        except ThreadNotFoundError:
            return None
        if thread.owner_user_uuid != principal.user_uuid:
            raise others_chat_forbidden()
        ids = [run.id for run in thread.runs]
        # 業務 Agent の「試す」（下書き）の会話は共有しない。
        if facts.draft or (turn_id is not None and turn_id not in ids):
            return None
        kept = shareable_runs(thread.runs[: ids.index(turn_id) + 1] if turn_id else thread.runs)
        return ShareSource(
            target_id=thread.agent_id,
            title=facts.custom_title or (automatic_thread_title(kept[0]) if kept else ""),
            last_turn_id=kept[-1].id if kept else None,
            blocked=await run_in_threadpool(_personal_documents_blocked, facts.rag_runs),
        )

    async def existing(self, shares: Sequence[ChatShare]) -> set[str]:
        return await run_in_threadpool(
            runtime_repository.existing_thread_ids, [item.conversation_id for item in shares]
        )


sharing = ChatSharing(lambda: get_security_service(), _AgentChats())
router = build_chat_sharing_router(
    sharing=sharing,
    get_settings=lambda: app_settings.get_settings(),
    current_principal=current_principal,
)


async def _shared_thread(
    conversation_id: str, request: Request
) -> tuple[ChatShare, str, ThreadData, list[RunState]]:
    """共有の印・持ち主の名前・会話・共有した範囲の Run。見せてはいけなければ 404。"""
    share, owner = await run_in_threadpool(
        sharing.open, current_principal(request), conversation_id
    )
    try:
        thread = await run_in_threadpool(
            runtime_repository.get_thread,
            conversation_id,
            user_uuid=share.owner_user_uuid,
            run_id=share.last_turn_id,
        )
    except ThreadNotFoundError:
        raise shared_chat_not_found() from None
    ids = [run.id for run in thread.runs]
    if thread.agent_id != share.target_id or share.last_turn_id not in ids:
        raise shared_chat_not_found()
    kept = shareable_runs(thread.runs[: ids.index(share.last_turn_id) + 1])
    if not kept:
        raise shared_chat_not_found()
    return share, owner.display_name, thread, kept


@router.get("/shared-chats/{conversation_id}", response_model=ApiResponse[SharedThreadView])
async def get_shared_chat(conversation_id: str, request: Request) -> ApiResponse[SharedThreadView]:
    """共有された会話の、共有した時点までの質問と回答。

    根拠は見る人として RAG に確かめ、見られない根拠は件数だけを返す。
    """
    share, owner_name, thread, runs = await _shared_thread(conversation_id, request)
    evidence = [saved_evidence(run, await _evidence_artifacts(run)) for run in runs]
    unreadable = await run_in_threadpool(
        unreadable_documents,
        runs[0],
        current_principal(request).user_uuid,
        shared_evidence_document_ids(evidence),
    )
    return ApiResponse(
        data=SharedThreadView(
            thread_id=thread.thread_id,
            agent_id=thread.agent_id,
            title=share.title,
            runs=[
                shared_run(run, item, unreadable) for run, item in zip(runs, evidence, strict=True)
            ],
            owned=False,
            actor_display_name=owner_name,
        )
    )


async def _shared_evidence_run(
    conversation_id: str, run_id: str, request: Request, response: Response
) -> RunState:
    _share, _owner, _thread, runs = await _shared_thread(conversation_id, request)
    run = next((item for item in runs if item.id == run_id), None)
    if run is None:
        raise shared_chat_not_found()
    # URL はトークンを含むので、ブラウザ・中継の cache に残さない。
    response.headers["Cache-Control"] = "private, no-store"
    return run


@router.get(
    "/shared-chats/{conversation_id}/runs/{run_id}/figure-url",
    response_model=ApiResponse[RunFigureUrlData],
)
async def get_shared_figure_url(
    conversation_id: str,
    run_id: str,
    request: Request,
    response: Response,
    document_id: DocumentId,
    chunk_id: ChunkId,
) -> ApiResponse[RunFigureUrlData]:
    """共有された会話の根拠の図（見る人として RAG に作らせる）。"""
    run = await _shared_evidence_run(conversation_id, run_id, request, response)
    return await _issued(issue_run_figure_url, run, request, document_id, chunk_id)


@router.get(
    "/shared-chats/{conversation_id}/runs/{run_id}/source-preview",
    response_model=ApiResponse[RunSourcePreviewData],
)
async def get_shared_source_preview(
    conversation_id: str,
    run_id: str,
    request: Request,
    response: Response,
    document_id: DocumentId,
    chunk_id: ChunkId,
) -> ApiResponse[RunSourcePreviewData]:
    """共有された会話の根拠の原文（見る人として RAG に作らせる）。"""
    run = await _shared_evidence_run(conversation_id, run_id, request, response)
    return await _issued(issue_run_source_preview, run, request, document_id, chunk_id)


async def _issued(
    issue: Any, run: RunState, request: Request, document_id: str, chunk_id: str
) -> ApiResponse[Any]:
    artifacts = await _evidence_artifacts(run)
    try:
        data = await run_in_threadpool(
            partial(
                issue,
                run,
                artifacts,
                document_id=document_id,
                chunk_id=chunk_id,
                viewer_user_uuid=current_principal(request).user_uuid,
            )
        )
    except RunFigureUrlError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from None
    return ApiResponse(data=data)
