"""Wiki の構築の開始と状態。本文は返さず、KB の見え方で状態だけを返す。"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, status
from pr_backend_core.api import OffsetParams, offset_params, paginate

from app.clients.oracle import OracleClient
from app.clients.wiki_store import WikiStore
from app.rag.request_context import DOCUMENT_ID_PATTERN
from app.rag.wiki_jobs import wiki_jobs
from app.schemas.common import ApiResponse
from app.schemas.wiki import KnowledgeBaseWikiData, KnowledgeBaseWikiDocument

router = APIRouter()
# 文書ごとの状態の一覧のページ（画面の既定 25 件・選択肢 10/25/50/100）。
Paging = Annotated[OffsetParams, Depends(offset_params(default=25, max_limit=100))]


@router.get("/{knowledge_base_id}/wiki", response_model=ApiResponse[KnowledgeBaseWikiData])
async def get_wiki_status(
    knowledge_base_id: str, paging: Paging
) -> ApiResponse[KnowledgeBaseWikiData]:
    oracle = OracleClient()
    if await oracle.get_knowledge_base_config(knowledge_base_id) is None:
        raise HTTPException(status_code=404, detail="ナレッジベースが見つかりません。")
    store = WikiStore(oracle)
    filters = {"knowledge_base_id": knowledge_base_id}
    counts = await store.status_counts(filters)
    rows = await store.document_statuses(filters, limit=paging.limit, offset=paging.offset)
    documents = paginate(
        [KnowledgeBaseWikiDocument.model_validate(row) for row in rows],
        total=sum(counts.values()),
        limit=paging.limit,
        offset=paging.offset,
    )
    return ApiResponse(data=KnowledgeBaseWikiData(counts=counts, documents=documents))


async def _build(
    knowledge_base_id: str, document_id: str | None, paging: OffsetParams
) -> ApiResponse[KnowledgeBaseWikiData]:
    # 保存領域の読み取りを先に確かめ、保存の後で未更新の schema に気付かないようにする。
    await get_wiki_status(knowledge_base_id, paging)
    store = WikiStore(OracleClient())
    if document_id is not None and document_id not in await store.document_ids(
        {"knowledge_base_id": knowledge_base_id, "document_id": document_id}
    ):
        raise HTTPException(status_code=404, detail="資料が見つかりません。")
    try:
        queued = await store.queue_build(knowledge_base_id, document_id)
    except KeyError as error:
        raise HTTPException(status_code=404, detail="ナレッジベースが見つかりません。") from error
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    wiki_jobs.notify()
    # 待機へ入れた後の状態を返し、画面が押す前の件数で上書きしないようにする。
    result = await get_wiki_status(knowledge_base_id, paging)
    if result.data is not None:
        result.data.queued_count = queued
    return result


@router.post(
    "/{knowledge_base_id}/wiki/build",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[KnowledgeBaseWikiData],
)
async def build_wiki(knowledge_base_id: str, paging: Paging) -> ApiResponse[KnowledgeBaseWikiData]:
    """所属文書のうち、未構築・要更新・失敗の文書の構築を始める（#7162）。"""
    return await _build(knowledge_base_id, None, paging)


@router.post(
    "/{knowledge_base_id}/wiki/documents/{document_id}/build",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[KnowledgeBaseWikiData],
)
async def build_document_wiki(
    knowledge_base_id: str,
    document_id: Annotated[str, Path(pattern=DOCUMENT_ID_PATTERN.pattern)],
    paging: Paging,
) -> ApiResponse[KnowledgeBaseWikiData]:
    """指定した 1 文書だけの構築を始める。"""
    return await _build(knowledge_base_id, document_id, paging)
