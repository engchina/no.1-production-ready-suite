"""業務ガイド（SupportGuide。#1237・#7229）の API。

検索・回答プロファイルの知識の 1 つ。下書きを保存（楽観ロック）し、公開した版だけを回答に使う。
公開・前の版に戻す操作は、検証してから新しい版を作り、前の版は履歴に残る。公開の前に、下書きで
試しに答えられる（#1288。公開の版は変えない）。
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pr_backend_core.api import OffsetParams, empty_page, offset_params, paginate

from app.api.routes import search as search_route
from app.clients.oracle import OracleClient
from app.clients.support_guide_store import (
    SupportGuideConflictError,
    SupportGuideNotFoundError,
    SupportGuideStore,
    max_published_revisions,
)
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag.rate_limit import enforce_rate_limit
from app.rag.support_guide import reference_issues, validate_content
from app.rag.support_guide_runtime import GuidePreview
from app.schemas.common import ApiResponse, Page
from app.schemas.document import FileStatus
from app.schemas.search import SearchRequest
from app.schemas.search_answer_profile import SearchAnswerProfileDetail
from app.schemas.support_guide import (
    SupportGuideContent,
    SupportGuideCreateRequest,
    SupportGuideDetail,
    SupportGuideDocumentCandidate,
    SupportGuideDraftTryData,
    SupportGuideDraftTryRequest,
    SupportGuideDraftUpdate,
    SupportGuidePublishRequest,
    SupportGuideRevision,
    SupportGuideRollbackRequest,
    SupportGuideSummary,
)
from app.security.dependencies import current_principal

router = APIRouter()
_BASE = "/{search_answer_profile_id}/support-guides"
_GUIDE = _BASE + "/{guide_id}"


def _user(request: Request) -> str | None:
    try:
        return current_principal(request).display_name
    except Exception:  # noqa: BLE001 - 認証の無い開発の構成（local）では記録しない
        return None


async def _profile(
    oracle: OracleClient, search_answer_profile_id: str
) -> SearchAnswerProfileDetail:
    view = await oracle.get_search_answer_profile(search_answer_profile_id)
    if view is None:
        raise HTTPException(status_code=404, detail="検索・回答プロファイルが見つかりません。")
    return view


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="業務ガイドが見つかりません。")


def _conflict(error: SupportGuideConflictError, action: str = "保存") -> HTTPException:
    return HTTPException(
        status_code=409,
        detail=(
            "読み込んだ後にほかの人が業務ガイドを保存しました。"
            f"最新の内容（版 {error.current_revision}）を読み込み直してから{action}してください。"
        ),
    )


def _refused(message: str, issues: list[str]) -> HTTPException:
    """公開・試すを検証の問題で断る 422（1 つ目に要約、2 つ目以降に問題の文）。"""
    return HTTPException(status_code=422, detail=[message, *issues])


async def _publish_issues(
    oracle: OracleClient, profile: SearchAnswerProfileDetail, content: SupportGuideContent
) -> list[str]:
    """公開の前の検証（内容の整合と、参照する文書がプロファイルで使えるか）。"""
    knowledge_base_ids = set(profile.config.knowledge_base_ids)

    async def lookup(document_id: str) -> str | None:
        document = await oracle.get_document(document_id)
        if document is None:
            return "文書が見つかりません。"
        bases = {ref.id for ref in await oracle.list_document_knowledge_bases(document_id)}
        if not bases & knowledge_base_ids:
            return "このプロファイルのナレッジベースに含まれていません。"
        if document.status != FileStatus.INDEXED:
            return "索引が済んでいません。"
        return None

    return [*validate_content(content), *await reference_issues(content, lookup)]


async def _detail(
    store: SupportGuideStore, search_answer_profile_id: str, guide_id: str
) -> SupportGuideDetail:
    try:
        summary, draft = await store.get_guide(search_answer_profile_id, guide_id)
    except SupportGuideNotFoundError as error:
        raise _not_found() from error
    return SupportGuideDetail(
        **summary.model_dump(),
        draft=draft,
        revisions=await store.list_revisions(guide_id),
        max_published_revisions=max_published_revisions(),
    )


@router.get(
    "/{search_answer_profile_id}/document-candidates",
    response_model=ApiResponse[Page[SupportGuideDocumentCandidate]],
)
async def list_support_guide_document_candidates(
    search_answer_profile_id: str,
    paging: Annotated[OffsetParams, Depends(offset_params(max_limit=200))],
    q: str | None = Query(default=None, min_length=1, max_length=200),
) -> ApiResponse[Page[SupportGuideDocumentCandidate]]:
    """業務ガイドの資料に選べる文書（D-7644）。

    範囲はプロファイルのナレッジベースで、画面からは受け取らない。検索語・並び・利用者の
    データの範囲は文書の一覧（``GET /documents``）と同じ。
    """
    oracle = OracleClient()
    profile = await _profile(oracle, search_answer_profile_id)
    # 実在するナレッジベースの ID だけを渡す。空のまま渡すと、絞り込みなし（全文書）になる。
    knowledge_base_ids = [ref.id for ref in profile.knowledge_bases]
    if not knowledge_base_ids:
        return ApiResponse(data=empty_page(paging))
    scope = ",".join(knowledge_base_ids)

    async def _load() -> Page[SupportGuideDocumentCandidate]:
        documents = await oracle.list_documents(
            query=q, limit=paging.limit, offset=paging.offset, knowledge_base_id=scope
        )
        total = await oracle.count_documents(query=q, knowledge_base_id=scope)
        return paginate(
            [
                SupportGuideDocumentCandidate(
                    id=document.id,
                    file_name=document.file_name,
                    category_name=document.category_name,
                    uploaded_at=document.uploaded_at,
                    status=document.status,
                )
                for document in documents
            ],
            total=total,
            limit=paging.limit,
            offset=paging.offset,
        )

    page = await read_or_raise(
        _load,
        timeout_seconds=get_settings().db_read_timeout_seconds,
        log_label="support_guide_document_candidates",
    )
    return ApiResponse(data=page)


@router.get(_BASE, response_model=ApiResponse[list[SupportGuideSummary]])
async def list_support_guides(
    search_answer_profile_id: str,
) -> ApiResponse[list[SupportGuideSummary]]:
    """業務ガイドの一覧。"""
    oracle = OracleClient()
    await _profile(oracle, search_answer_profile_id)
    store = SupportGuideStore(oracle)
    return ApiResponse(data=await store.list_guides(search_answer_profile_id))


@router.post(_BASE, response_model=ApiResponse[SupportGuideDetail], status_code=201)
async def create_support_guide(
    request: Request, search_answer_profile_id: str, body: SupportGuideCreateRequest
) -> ApiResponse[SupportGuideDetail]:
    """下書きとして作る（公開は別の操作）。"""
    oracle = OracleClient()
    await _profile(oracle, search_answer_profile_id)
    store = SupportGuideStore(oracle)
    guide_id = await store.create_guide(search_answer_profile_id, body.draft, user=_user(request))
    return ApiResponse(data=await _detail(store, search_answer_profile_id, guide_id))


@router.get(_GUIDE, response_model=ApiResponse[SupportGuideDetail])
async def get_support_guide(
    search_answer_profile_id: str, guide_id: str
) -> ApiResponse[SupportGuideDetail]:
    """下書きと公開の履歴。"""
    oracle = OracleClient()
    await _profile(oracle, search_answer_profile_id)
    return ApiResponse(
        data=await _detail(SupportGuideStore(oracle), search_answer_profile_id, guide_id)
    )


@router.put(_GUIDE, response_model=ApiResponse[SupportGuideDetail])
async def save_support_guide_draft(
    request: Request, search_answer_profile_id: str, guide_id: str, body: SupportGuideDraftUpdate
) -> ApiResponse[SupportGuideDetail]:
    """下書きを保存する（`base_revision` が今の版と違えば 409）。公開の版は変わらない。"""
    oracle = OracleClient()
    await _profile(oracle, search_answer_profile_id)
    store = SupportGuideStore(oracle)
    try:
        await store.save_draft(
            search_answer_profile_id,
            guide_id,
            body.draft,
            base_revision=body.base_revision,
            user=_user(request),
        )
    except SupportGuideNotFoundError as error:
        raise _not_found() from error
    except SupportGuideConflictError as error:
        raise _conflict(error) from error
    return ApiResponse(data=await _detail(store, search_answer_profile_id, guide_id))


@router.post(_GUIDE + "/publish", response_model=ApiResponse[SupportGuideDetail])
async def publish_support_guide(
    request: Request, search_answer_profile_id: str, guide_id: str, body: SupportGuidePublishRequest
) -> ApiResponse[SupportGuideDetail]:
    """下書きを検証して新しい公開の版にする。検証に通らなければ 422（前の公開の版のまま）。"""
    oracle = OracleClient()
    profile = await _profile(oracle, search_answer_profile_id)
    store = SupportGuideStore(oracle)
    try:
        summary, draft = await store.get_guide(search_answer_profile_id, guide_id)
    except SupportGuideNotFoundError as error:
        raise _not_found() from error
    if summary.draft_revision != body.base_revision:
        raise _conflict(SupportGuideConflictError(summary.draft_revision))
    issues = await _publish_issues(oracle, profile, draft)
    if issues:
        raise _refused("次を直してから公開してください。", issues)
    try:
        await store.publish(
            search_answer_profile_id,
            guide_id,
            draft,
            base_revision=body.base_revision,
            user=_user(request),
        )
    except SupportGuideNotFoundError as error:
        raise _not_found() from error
    except SupportGuideConflictError as error:
        raise _conflict(error) from error
    return ApiResponse(data=await _detail(store, search_answer_profile_id, guide_id))


@router.post(_GUIDE + "/try", response_model=ApiResponse[SupportGuideDraftTryData])
async def try_support_guide_draft(
    http_request: Request,
    search_answer_profile_id: str,
    guide_id: str,
    body: SupportGuideDraftTryRequest,
) -> ApiResponse[SupportGuideDraftTryData]:
    """保存した下書きで試しに答える（#1288）。公開の版は変えない。

    権限は業務ガイドの管理と同じ（manifest）。検索・回答は通常の回答と同じ流れで、選択の時だけ
    このガイドの公開の版の代わりに下書きを使う。回答の記録には ``guide_preview`` を残し、利用者の
    回答の履歴・フィードバック・評価に混ぜない。読み込んだ下書きの版（``draft_revision``）が今の版と
    違えば 409、公開と同じ検証（内容と資料）に通らなければ 422。
    """
    enforce_rate_limit("search", http_request)
    oracle = OracleClient()
    profile = await _profile(oracle, search_answer_profile_id)
    store = SupportGuideStore(oracle)
    try:
        summary, draft = await store.get_guide(search_answer_profile_id, guide_id)
    except SupportGuideNotFoundError as error:
        raise _not_found() from error
    if summary.draft_revision != body.draft_revision:
        raise _conflict(SupportGuideConflictError(summary.draft_revision), "試")
    issues = await _publish_issues(oracle, profile, draft)
    if issues:
        raise _refused("次を直してから試してください。", issues)
    preview = GuidePreview(
        guide_id=guide_id,
        draft_revision=summary.draft_revision,
        content=draft,
        published_revision=summary.published_revision,
    )
    result = await search_route.run_guide_preview(
        SearchRequest(
            query=body.query,
            search_answer_profile_id=search_answer_profile_id,
        ),
        preview,
    )
    answer = result.diagnostics.answer or {}
    raw_guide = answer.get("guide")
    guide = dict(raw_guide) if isinstance(raw_guide, dict) else None
    envelope = answer.get("envelope")
    raw_clarifications = envelope.get("clarifications") if isinstance(envelope, dict) else None
    outcome = answer.get("outcome")
    guide_used = bool(guide and guide.get("guide_id") == guide_id and guide.get("draft") is True)
    return ApiResponse(
        data=SupportGuideDraftTryData(
            trace_id=result.trace_id,
            guide_id=guide_id,
            draft_revision=summary.draft_revision,
            published_revision=summary.published_revision,
            guide_used=guide_used,
            guide=guide,
            outcome=outcome if isinstance(outcome, str) else None,
            answer=result.answer,
            notice=result.notice,
            citations=result.citations,
            clarifications=[
                dict(item) for item in raw_clarifications or [] if isinstance(item, dict)
            ]
            if isinstance(raw_clarifications, list)
            else [],
            elapsed_ms=result.elapsed_ms,
        )
    )


@router.get(_GUIDE + "/revisions/{revision}", response_model=ApiResponse[SupportGuideRevision])
async def get_support_guide_revision(
    search_answer_profile_id: str, guide_id: str, revision: int
) -> ApiResponse[SupportGuideRevision]:
    """公開した版の内容。"""
    oracle = OracleClient()
    await _profile(oracle, search_answer_profile_id)
    store = SupportGuideStore(oracle)
    try:
        await store.get_guide(search_answer_profile_id, guide_id)
        return ApiResponse(data=await store.get_revision(guide_id, revision))
    except SupportGuideNotFoundError as error:
        raise _not_found() from error


@router.post(_GUIDE + "/rollback", response_model=ApiResponse[SupportGuideDetail])
async def rollback_support_guide(
    request: Request,
    search_answer_profile_id: str,
    guide_id: str,
    body: SupportGuideRollbackRequest,
) -> ApiResponse[SupportGuideDetail]:
    """古い公開の版を新しい版として公開し直す（下書きもその内容になる）。参照は今の状態で検証する。

    下書きを置き換えるので、読み込んだ下書きの版（``base_revision``）を照合し、違えば 409
    （ほかの人の保存した下書きを黙って失わない。#1278）。
    """
    oracle = OracleClient()
    profile = await _profile(oracle, search_answer_profile_id)
    store = SupportGuideStore(oracle)
    try:
        summary, _ = await store.get_guide(search_answer_profile_id, guide_id)
        target = await store.get_revision(guide_id, body.revision)
    except SupportGuideNotFoundError as error:
        raise _not_found() from error
    if summary.draft_revision != body.base_revision:
        raise _conflict(SupportGuideConflictError(summary.draft_revision), "戻")
    issues = await _publish_issues(oracle, profile, target.content)
    if issues:
        raise _refused("この版には戻せません。", issues)
    try:
        await store.publish(
            search_answer_profile_id,
            guide_id,
            target.content,
            base_revision=body.base_revision,
            user=_user(request),
            rollback_from=body.revision,
        )
    except SupportGuideNotFoundError as error:
        raise _not_found() from error
    except SupportGuideConflictError as error:
        raise _conflict(error, "戻") from error
    return ApiResponse(data=await _detail(store, search_answer_profile_id, guide_id))


@router.delete(_GUIDE, response_model=ApiResponse[None])
async def delete_support_guide(search_answer_profile_id: str, guide_id: str) -> ApiResponse[None]:
    """下書き・公開の版・履歴ごと消す（回答にも使わなくなる）。"""
    oracle = OracleClient()
    await _profile(oracle, search_answer_profile_id)
    try:
        await SupportGuideStore(oracle).delete_guide(search_answer_profile_id, guide_id)
    except SupportGuideNotFoundError as error:
        raise _not_found() from error
    return ApiResponse(data=None)
