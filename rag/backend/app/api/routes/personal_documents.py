"""個人用の資料の API（利用者が自分だけの資料を登録・一覧・削除する。#7274）。

見える範囲は、権限の表（`app.security.permissions` の `PERSONAL_DOCUMENT_*_ROUTES`）が決め、
文書の読み書きは共通の処理（`OracleClient`・`documents`）をそのまま使う。この router の API の
context は個人用だけ（`PersonalScope.only`）なので、共通の資料は見えず、変えられない。

- 本人は自分の資料だけ。system_admin は全員の資料の表示と削除だけ（登録・取り込みのやり直しは
  本人の範囲の表なので、他人の資料は 404）。
- 監査ログ・通常のログには、ファイル名を残さない（`PERSONAL_DOCUMENT_LABEL`）。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from pr_backend_core.api import DEFAULT_PAGE_LIMIT, OffsetParams, offset_params, paginate
from pr_backend_core.observability.audit_target import set_audit_target
from starlette.concurrency import run_in_threadpool

from app.api.routes import documents as shared
from app.clients.oracle import OracleClient, personal_knowledge_base_id
from app.config import get_settings
from app.rag.extracted_text_duplicate import DUPLICATE_CONTENT_SKIP_REASON
from app.rag.personal_documents import (
    PERSONAL_DOCUMENT_LABEL,
    PersonalDocumentLimitError,
    PersonalDocumentLimits,
)
from app.rag.rate_limit import enforce_rate_limit
from app.rag.request_context import current_audit_request_context
from app.schemas.common import ApiResponse, Page
from app.schemas.document import (
    DocumentDeleteResult,
    DocumentListSort,
    DocumentSummary,
    FileStatus,
    IngestionJob,
    IngestionJobStatus,
)
from app.schemas.personal_document import (
    PersonalDocumentDetail,
    PersonalDocumentItem,
    PersonalDocumentUsageData,
    PersonalUploadResult,
)
from app.security.service import get_security_service
from app.security.user_names import existing_user_names

logger = logging.getLogger(__name__)

router = APIRouter()

_NOT_FOUND_MESSAGE = "ドキュメントが見つかりません。"


async def _owner_names(oracle: OracleClient) -> dict[str, tuple[str, bool]]:
    """持ち主の UUID → （表示名, 削除済みか）。全員の資料を見る system_admin のときだけ引く。

    削除済みかは、今いる利用者に無いことだけで決める。名前が残っていない人の表示名は空（D-7684）。
    """
    if not current_audit_request_context().personal.all_owners:
        return {}
    owners = await oracle.personal_document_owners()
    existing = await run_in_threadpool(existing_user_names, owners)
    deleted = [owner for owner in owners if owner not in existing]
    kept = (
        await run_in_threadpool(get_security_service().deleted_user_names, deleted)
        if deleted
        else {}
    )
    return {
        **{owner: (name, False) for owner, name in existing.items()},
        **{owner: (kept.get(owner, ""), True) for owner in deleted},
    }


def _owner_fields(
    document: DocumentSummary, names: dict[str, tuple[str, bool]]
) -> dict[str, object]:
    owner = document.owner_user_uuid
    if owner is None or owner not in names:
        return {}
    name, deleted = names[owner]
    return {
        "owned": owner == current_audit_request_context().user_uuid,
        "owner_display_name": name,
        "owner_deleted": deleted,
    }


@router.get("", response_model=ApiResponse[Page[PersonalDocumentItem]])
async def list_personal_documents(
    paging: Annotated[
        OffsetParams, Depends(offset_params(default=DEFAULT_PAGE_LIMIT, max_limit=100))
    ],
    q: str | None = Query(default=None, min_length=1, max_length=200),
    status: FileStatus | None = None,
    owner: Literal["all", "deleted"] = "all",
    sort: DocumentListSort = DocumentListSort.FILE_NAME,
    order: Literal["asc", "desc"] = "asc",
) -> ApiResponse[Page[PersonalDocumentItem]]:
    """個人用の資料の一覧（名前の順）。``owner=deleted`` は、持ち主が削除済みの資料だけ。"""
    oracle = OracleClient()
    names = await _owner_names(oracle)
    knowledge_base_id: str | None = None
    if owner == "deleted":
        deleted = [uuid for uuid, (_, is_deleted) in names.items() if is_deleted]
        if not deleted:
            return ApiResponse(data=paginate([], total=0, limit=paging.limit, offset=paging.offset))
        knowledge_base_id = ",".join(personal_knowledge_base_id(uuid) for uuid in deleted)
    documents = await oracle.list_documents(
        status=status,
        query=q,
        limit=paging.limit,
        offset=paging.offset,
        knowledge_base_id=knowledge_base_id,
        sort=sort,
        descending=order == "desc",
    )
    documents = await shared._attach_queue_waits(oracle, documents, get_settings())
    total = await oracle.count_documents(
        status=status, query=q, knowledge_base_id=knowledge_base_id
    )
    items = [
        PersonalDocumentItem.model_validate(
            {**document.model_dump(), **_owner_fields(document, names)}
        )
        for document in documents
    ]
    return ApiResponse(data=paginate(items, total=total, limit=paging.limit, offset=paging.offset))


@router.get("/usage", response_model=ApiResponse[PersonalDocumentUsageData])
async def get_personal_document_usage() -> ApiResponse[PersonalDocumentUsageData]:
    """本人の個人用の資料の件数・大きさと上限（登録の画面と、検索の切り替えの表示に使う）。"""
    usage = await OracleClient().personal_document_usage()
    limits = PersonalDocumentLimits.from_settings(get_settings())
    return ApiResponse(
        data=PersonalDocumentUsageData(
            files=usage.files,
            total_bytes=usage.total_bytes,
            searchable_files=usage.searchable_files,
            max_files=limits.max_files,
            max_bytes=limits.max_bytes,
        )
    )


@router.post("", response_model=ApiResponse[PersonalUploadResult])
async def upload_personal_documents(
    http_request: Request, files: Annotated[list[UploadFile], File(...)]
) -> ApiResponse[PersonalUploadResult]:
    """個人用の資料を登録し、既定の処理の設定ですぐに取り込みを始める。

    上限を超える登録は、どのファイルも保存する前に止める（409）。
    """
    enforce_rate_limit("upload", http_request)
    set_audit_target(name=PERSONAL_DOCUMENT_LABEL)
    shared.ensure_upload_batch_within_limits(files)
    limits = PersonalDocumentLimits.from_settings(get_settings())
    try:
        limits.check(
            await OracleClient().personal_document_usage(),
            added_files=len(files),
            added_bytes=sum(file.size or 0 for file in files),
        )
    except PersonalDocumentLimitError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    result = await shared.store_upload_batch(files, personal_limits=limits)
    if result.items:
        set_audit_target(target_id=",".join(item.id for item in result.items)[:1000])
    duplicates = not_started = 0
    for item in result.items:
        # 登録は済んでいるので、始められない資料があっても続ける（一覧からやり直せる）。
        [outcome] = await asyncio.gather(
            shared._enqueue_ingestion_job_for_document(item.id, force=False),
            return_exceptions=True,
        )
        if isinstance(outcome, BaseException):
            not_started += 1
            logger.warning(
                "personal_document_ingestion_start_failed",
                extra={"document_id": item.id, "error_type": type(outcome).__name__},
            )
        elif outcome.skip_reason == DUPLICATE_CONTENT_SKIP_REASON:
            duplicates += 1
        elif outcome.status == IngestionJobStatus.SKIPPED:
            not_started += 1
    return ApiResponse(
        data=PersonalUploadResult(
            **result.model_dump(), duplicate_count=duplicates, not_started_count=not_started
        )
    )


@router.get("/{document_id}", response_model=ApiResponse[PersonalDocumentDetail])
async def get_personal_document(document_id: str) -> ApiResponse[PersonalDocumentDetail]:
    """個人用の資料 1 件。"""
    oracle = OracleClient()
    detail = await oracle.get_document(document_id)
    if detail is None:
        raise HTTPException(status_code=404, detail=_NOT_FOUND_MESSAGE)
    detail = await shared._attach_duplicate_source(detail, oracle)
    names = await _owner_names(oracle)
    recipe = await oracle.ensure_default_document_recipe(document_id)
    return ApiResponse(
        data=PersonalDocumentDetail.model_validate(
            {
                **detail.model_dump(),
                **_owner_fields(detail, names),
                "status": recipe.get("status") or detail.status,
                "error_message": recipe.get("error_message") or detail.error_message,
            }
        )
    )


@router.post("/{document_id}/ingestion", response_model=ApiResponse[IngestionJob])
async def start_personal_document_ingestion(document_id: str) -> ApiResponse[IngestionJob]:
    """取り込みを始められなかった・失敗した資料を、もう一度取り込む（本人だけ）。"""
    set_audit_target(name=PERSONAL_DOCUMENT_LABEL)
    return ApiResponse(
        data=await shared._enqueue_ingestion_job_for_document(document_id, force=False)
    )


@router.delete("/{document_id}", response_model=ApiResponse[DocumentDeleteResult])
async def delete_personal_document(document_id: str) -> ApiResponse[DocumentDeleteResult]:
    """個人用の資料を、原本・検索の索引とあわせて削除する（本人と system_admin）。"""
    set_audit_target(name=PERSONAL_DOCUMENT_LABEL)
    return await shared.delete_document(document_id)
