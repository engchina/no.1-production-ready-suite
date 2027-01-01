"""検索・回答プロファイル単位の知識 API(登録済み Q&A・用語・同義語)。"""

import asyncio
from typing import Annotated

from fastapi import APIRouter, File, Form, Header, HTTPException, Response, UploadFile
from pr_backend_core.api.edit_version import require_if_match
from rag_engine.knowledge.approved_faq import ApprovedFaqImportRow

from app.clients.oracle import OracleClient
from app.config import get_settings
from app.rag.evaluation_excel import XLSX_MEDIA_TYPE
from app.rag.search_answer_profile_knowledge import (
    APPROVED_FAQ_PREVIEW_ROWS,
    APPROVED_FAQ_TEMPLATE_FILE_NAME,
    ApprovedFaqMutation,
    add_approved_faq,
    approved_faq_enabled,
    approved_faq_template_xlsx,
    delete_approved_faq,
    edit_runtime_knowledge,
    import_approved_faq,
    load_approved_faq,
    load_runtime_knowledge_payload,
    read_approved_faq_excel,
    runtime_term_etag,
    runtime_terms,
    save_approved_faq_settings,
)
from app.schemas.common import ApiResponse
from app.schemas.search_answer_profile import SearchAnswerProfileDetail
from app.schemas.search_answer_profile_knowledge import (
    ApprovedFaqAddRequest,
    ApprovedFaqDeleteRequest,
    ApprovedFaqImportPreviewData,
    ApprovedFaqImportRowData,
    ApprovedFaqListData,
    ApprovedFaqMutationData,
    ApprovedFaqRecordData,
    ApprovedFaqSettingsRequest,
    RuntimeKnowledgeData,
    RuntimeKnowledgeEditRequest,
)

router = APIRouter()
MAX_FAQ_EXCEL_BYTES = 10 * 1024 * 1024


async def _require_search_answer_profile(
    oracle: OracleClient, search_answer_profile_id: str
) -> SearchAnswerProfileDetail:
    view = await oracle.get_search_answer_profile(search_answer_profile_id)
    if view is None:
        raise HTTPException(status_code=404, detail="検索・回答プロファイルが見つかりません。")
    return view


# --- 登録済みQ&A（質問と回答。#5107）---------------------------------------------


async def _faq_list_data(
    oracle: OracleClient, search_answer_profile_id: str
) -> ApprovedFaqListData:
    """FAQ の一覧・提示の設定と、候補の一致度の下限・件数（全体設定。画面の説明に出す）。"""
    payload, records = await load_approved_faq(oracle, search_answer_profile_id)
    settings = get_settings()
    return ApprovedFaqListData(
        search_answer_profile_id=search_answer_profile_id,
        records=[
            ApprovedFaqRecordData(
                id=record.id, question=record.question, answer=record.approved_answer
            )
            for record in records
        ],
        enabled=approved_faq_enabled(payload),
        min_score=settings.rag_approved_faq_min_score,
        max_suggestions=settings.rag_approved_faq_max_suggestions,
    )


async def _faq_mutation_data(
    oracle: OracleClient, search_answer_profile_id: str, mutation: ApprovedFaqMutation
) -> ApprovedFaqMutationData:
    listed = await _faq_list_data(oracle, search_answer_profile_id)
    return ApprovedFaqMutationData(
        **listed.model_dump(),
        inserted_count=mutation.inserted_count,
        deleted_count=mutation.deleted_count,
    )


@router.get(
    "/{search_answer_profile_id}/approved-faq",
    response_model=ApiResponse[ApprovedFaqListData],
)
async def get_approved_faq(search_answer_profile_id: str) -> ApiResponse[ApprovedFaqListData]:
    """検索・回答プロファイルの登録済みQ&A（質問と回答）の一覧と提示の設定を返す。"""
    oracle = OracleClient()
    await _require_search_answer_profile(oracle, search_answer_profile_id)
    return ApiResponse(data=await _faq_list_data(oracle, search_answer_profile_id))


@router.put(
    "/{search_answer_profile_id}/approved-faq/settings",
    response_model=ApiResponse[ApprovedFaqListData],
)
async def put_approved_faq_settings(
    search_answer_profile_id: str, request: ApprovedFaqSettingsRequest
) -> ApiResponse[ApprovedFaqListData]:
    """プロファイルごとの FAQ の設定（回答の前に候補を提示するか）を保存する(#684)。"""
    oracle = OracleClient()
    await _require_search_answer_profile(oracle, search_answer_profile_id)
    await save_approved_faq_settings(oracle, search_answer_profile_id, enabled=request.enabled)
    return await get_approved_faq(search_answer_profile_id)


@router.post(
    "/{search_answer_profile_id}/approved-faq",
    response_model=ApiResponse[ApprovedFaqMutationData],
)
async def post_approved_faq(
    search_answer_profile_id: str, request: ApprovedFaqAddRequest
) -> ApiResponse[ApprovedFaqMutationData]:
    """FAQ を 1 件追加する(同じ質問は追加しない)。"""
    oracle = OracleClient()
    await _require_search_answer_profile(oracle, search_answer_profile_id)
    try:
        mutation = await add_approved_faq(
            oracle, search_answer_profile_id, question=request.question, answer=request.answer
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return ApiResponse(data=await _faq_mutation_data(oracle, search_answer_profile_id, mutation))


@router.post(
    "/{search_answer_profile_id}/approved-faq/delete",
    response_model=ApiResponse[ApprovedFaqMutationData],
)
async def delete_search_answer_profile_approved_faq(
    search_answer_profile_id: str, request: ApprovedFaqDeleteRequest
) -> ApiResponse[ApprovedFaqMutationData]:
    """ID を指定して FAQ を削除する。"""
    oracle = OracleClient()
    await _require_search_answer_profile(oracle, search_answer_profile_id)
    try:
        mutation = await delete_approved_faq(oracle, search_answer_profile_id, request.ids)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return ApiResponse(data=await _faq_mutation_data(oracle, search_answer_profile_id, mutation))


async def _excel_rows(file: UploadFile) -> list[ApprovedFaqImportRow]:
    content = await file.read()
    if len(content) > MAX_FAQ_EXCEL_BYTES:
        raise HTTPException(status_code=413, detail="Excel ファイルが大きすぎます(上限 10MB)。")
    try:
        return await asyncio.to_thread(read_approved_faq_excel, content, file.filename or "")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/{search_answer_profile_id}/approved-faq/import/template")
async def download_approved_faq_template(search_answer_profile_id: str) -> Response:
    """FAQ の取込のテンプレート(QUESTION・ANSWER の 2 列の見出しだけの Excel)。"""
    await _require_search_answer_profile(OracleClient(), search_answer_profile_id)
    content = await asyncio.to_thread(approved_faq_template_xlsx)
    return Response(
        content=content,
        media_type=XLSX_MEDIA_TYPE,
        headers={
            "Content-Disposition": f'attachment; filename="{APPROVED_FAQ_TEMPLATE_FILE_NAME}"'
        },
    )


@router.post(
    "/{search_answer_profile_id}/approved-faq/import/preview",
    response_model=ApiResponse[ApprovedFaqImportPreviewData],
)
async def preview_approved_faq_import(
    search_answer_profile_id: str, file: Annotated[UploadFile, File()]
) -> ApiResponse[ApprovedFaqImportPreviewData]:
    """Excel(QUESTION / ANSWER 列だけを読む)の取込内容を先頭 10 件だけ返す(保存しない)。"""
    await _require_search_answer_profile(OracleClient(), search_answer_profile_id)
    rows = await _excel_rows(file)
    return ApiResponse(
        data=ApprovedFaqImportPreviewData(
            total=len(rows),
            rows=[
                ApprovedFaqImportRowData(
                    question=row.question, answer=row.approved_answer, row=row.row
                )
                for row in rows[:APPROVED_FAQ_PREVIEW_ROWS]
            ],
        )
    )


@router.post(
    "/{search_answer_profile_id}/approved-faq/import",
    response_model=ApiResponse[ApprovedFaqMutationData],
)
async def import_search_answer_profile_approved_faq(
    search_answer_profile_id: str,
    file: Annotated[UploadFile, File()],
    mode: Annotated[str, Form()] = "INSERT",
) -> ApiResponse[ApprovedFaqMutationData]:
    """Excel から FAQ を取り込む。INSERT は同じ質問をスキップ、DELETE_THEN_INSERT は置き換え。"""
    oracle = OracleClient()
    await _require_search_answer_profile(oracle, search_answer_profile_id)
    rows = await _excel_rows(file)
    try:
        mutation = await import_approved_faq(oracle, search_answer_profile_id, rows, mode=mode)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return ApiResponse(data=await _faq_mutation_data(oracle, search_answer_profile_id, mutation))


# --- 用語・同義語(runtime knowledge)-------------------------------------------


def _runtime_knowledge_data(
    search_answer_profile_id: str, payload: dict[str, object]
) -> RuntimeKnowledgeData:
    return RuntimeKnowledgeData.model_validate(
        {
            "search_answer_profile_id": search_answer_profile_id,
            "terms": [{**term, "etag": runtime_term_etag(term)} for term in runtime_terms(payload)],
        }
    )


@router.get(
    "/{search_answer_profile_id}/runtime-knowledge",
    response_model=ApiResponse[RuntimeKnowledgeData],
)
async def get_runtime_knowledge(search_answer_profile_id: str) -> ApiResponse[RuntimeKnowledgeData]:
    """検索・回答プロファイルの用語・同義語を返す。"""
    oracle = OracleClient()
    await _require_search_answer_profile(oracle, search_answer_profile_id)
    payload = await load_runtime_knowledge_payload(oracle, search_answer_profile_id)
    return ApiResponse(data=_runtime_knowledge_data(search_answer_profile_id, payload))


@router.post(
    "/{search_answer_profile_id}/runtime-knowledge/edit",
    response_model=ApiResponse[RuntimeKnowledgeData],
)
async def post_runtime_knowledge_edit(
    search_answer_profile_id: str,
    request: RuntimeKnowledgeEditRequest,
    if_match: Annotated[str | None, Header()] = None,
) -> ApiResponse[RuntimeKnowledgeData]:
    """用語を 1 行追加・更新・削除する。更新・削除は、編集を始めたときの版を求める（#7588）。"""
    expected_etag = require_if_match(if_match) if request.selected else None
    oracle = OracleClient()
    await _require_search_answer_profile(oracle, search_answer_profile_id)
    try:
        payload = await edit_runtime_knowledge(
            oracle,
            search_answer_profile_id,
            selected=request.selected,
            name=request.name,
            labels=request.labels,
            content=request.content,
            source=request.source,
            enabled=request.enabled,
            delete=request.delete,
            expected_etag=expected_etag,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return ApiResponse(data=_runtime_knowledge_data(search_answer_profile_id, payload))
