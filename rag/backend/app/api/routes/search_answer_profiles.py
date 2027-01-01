"""検索・回答プロファイル(Search Answer Profile)API。作成・一覧・詳細・更新・アーカイブ。

KB が「文書をどう加工して索引するか」を司るのに対し、検索・回答プロファイルは「どの KB 群を
どんな検索/生成方針・persona で束ねて回答するか」を司る利用者視点のエンティティ。
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pr_backend_core.api import ListSort, OffsetParams, offset_params, paginate, sort_params
from pr_backend_core.api.edit_version import require_if_match
from pr_backend_core.observability.audit_target import set_audit_target

from app.clients.oracle import OracleClient, SearchAnswerProfileNameConflictError
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag.language_pack_releases import pack_from_release
from app.rag.profile_language import inherited_profile_language, profile_language_fields
from app.rag.published_language import initialized_current_release
from app.rag.search_answer_profile_config import validate_profile_answer_model
from app.schemas.common import ApiResponse, Page
from app.schemas.search_answer_profile import (
    InheritedAnswerContactData,
    InheritedLanguagePackData,
    SearchAnswerProfileCreateRequest,
    SearchAnswerProfileDetail,
    SearchAnswerProfileStatus,
    SearchAnswerProfileSummary,
    SearchAnswerProfileUpdateRequest,
)
from app.schemas.settings import LanguagePackFieldData

router = APIRouter()


@router.get("", response_model=ApiResponse[Page[SearchAnswerProfileSummary]])
async def list_search_answer_profiles(
    paging: Annotated[OffsetParams, Depends(offset_params(max_limit=200))],
    sort: Annotated[
        ListSort | None,
        Depends(
            sort_params("name", "status", "knowledge_base_count", "updated_at", default="name")
        ),
    ],
    status: SearchAnswerProfileStatus | None = None,
    q: str | None = Query(default=None, min_length=1, max_length=200),
) -> ApiResponse[Page[SearchAnswerProfileSummary]]:
    """検索・回答プロファイル一覧を返す。読み取りの失敗は API の失敗にする（#4217）。"""
    oracle = OracleClient()
    settings = get_settings()

    async def _load() -> Page[SearchAnswerProfileSummary]:
        await oracle.ensure_default_search_answer_profile()
        items = await oracle.list_search_answer_profiles(
            status=status, query=q, limit=paging.limit, offset=paging.offset, sort=sort
        )
        total = await oracle.count_search_answer_profiles(status=status, query=q)
        return paginate(items, total=total, limit=paging.limit, offset=paging.offset)

    page = await read_or_raise(
        _load,
        timeout_seconds=settings.db_read_timeout_seconds,
        log_label="search_answer_profiles_list",
    )
    return ApiResponse(
        data=page,
    )


@router.post("", response_model=ApiResponse[SearchAnswerProfileDetail])
async def create_search_answer_profile(
    request: SearchAnswerProfileCreateRequest,
) -> ApiResponse[SearchAnswerProfileDetail]:
    """検索・回答プロファイルを作成する。"""
    validate_profile_answer_model(get_settings(), request.config)
    oracle = OracleClient()
    try:
        created = await oracle.create_search_answer_profile(
            name=request.name,
            description=request.description,
            config=request.config,
        )
    except SearchAnswerProfileNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    # 参照 KB 名を解決した詳細を返す。
    detail = await oracle.get_search_answer_profile(created.id)
    set_audit_target(target_id=created.id, name=created.name)
    return ApiResponse(data=detail or created)


@router.get("/answer-models", response_model=ApiResponse[list[dict[str, str]]])
async def profile_answer_models() -> ApiResponse[list[dict[str, str]]]:
    """回答設定の権限で読める、接続情報を含まない登録済みモデルの候補。"""
    from app.api.routes.search import registered_answer_model_choices

    return ApiResponse(data=registered_answer_model_choices(get_settings()))


@router.get("/inherited-contact", response_model=ApiResponse[InheritedAnswerContactData])
async def inherited_answer_contact() -> ApiResponse[InheritedAnswerContactData]:
    """プロファイルの窓口の上書きが空のときに継承する、システム設定の窓口（読み取りだけ。#2683）。

    回答の注意書きの設定 API（``/settings/answer-notice``）は運用設定の権限なので、プロファイルの
    画面の権限で窓口だけを読む。値は回答に使うものと同じ（``current_answer_notice``）。
    ``/{search_answer_profile_id}`` より先に登録する（id と取り違えない）。
    """
    from app.rag.answer_notice import inherited_answer_notice_contact

    enabled, contact = inherited_answer_notice_contact()
    return ApiResponse(data=InheritedAnswerContactData(enabled=enabled, contact=contact))


@router.get("/inherited-language-pack", response_model=ApiResponse[InheritedLanguagePackData])
async def inherited_language_pack() -> ApiResponse[InheritedLanguagePackData]:
    """プロファイルの言語資源の上書きの欄が継承する、公開中の値（読み取りだけ。#7637）。

    言語資源の設定 API（``/settings/language-pack``）は言語資源の設定の権限なので、プロファイルの
    画面の権限で、上書きできる項目の値だけを読む。値は回答に使うものと同じ
    （``inherited_profile_language``）。
    """
    pack = inherited_profile_language(pack_from_release(await initialized_current_release()))
    sections = pack.to_dict()
    fields = profile_language_fields()
    values: dict[str, dict[str, object]] = {}
    for spec in fields:
        values.setdefault(spec.section, {})[spec.key] = sections[spec.section][spec.key]
    return ApiResponse(
        data=InheritedLanguagePackData(
            fields=[LanguagePackFieldData.from_spec(spec) for spec in fields], values=values
        )
    )


@router.get("/{search_answer_profile_id}", response_model=ApiResponse[SearchAnswerProfileDetail])
async def get_search_answer_profile(
    search_answer_profile_id: str,
) -> ApiResponse[SearchAnswerProfileDetail]:
    """検索・回答プロファイル詳細を返す。"""
    detail = await OracleClient().get_search_answer_profile(search_answer_profile_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="検索・回答プロファイルが見つかりません。")
    return ApiResponse(data=detail)


@router.patch("/{search_answer_profile_id}", response_model=ApiResponse[SearchAnswerProfileDetail])
async def update_search_answer_profile(
    search_answer_profile_id: str,
    request: SearchAnswerProfileUpdateRequest,
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
) -> ApiResponse[SearchAnswerProfileDetail]:
    """検索・回答プロファイルを更新する。"""
    if request.config is not None:
        validate_profile_answer_model(get_settings(), request.config)
    expected_etag = require_if_match(if_match)
    update_fields = set(request.model_fields_set)
    oracle = OracleClient()
    try:
        await oracle.update_search_answer_profile(
            search_answer_profile_id,
            name=request.name,
            description=request.description,
            config=request.config,
            update_fields=update_fields,
            expected_etag=expected_etag,
        )
    except KeyError as exc:
        raise HTTPException(
            status_code=404, detail="検索・回答プロファイルが見つかりません。"
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    detail = await oracle.get_search_answer_profile(search_answer_profile_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="検索・回答プロファイルが見つかりません。")
    set_audit_target(name=detail.name)
    return ApiResponse(data=detail)


@router.post(
    "/{search_answer_profile_id}/archive", response_model=ApiResponse[SearchAnswerProfileDetail]
)
async def archive_search_answer_profile(
    search_answer_profile_id: str,
) -> ApiResponse[SearchAnswerProfileDetail]:
    """検索・回答プロファイルをアーカイブする。参照 KB・文書は変更しない。"""
    try:
        await OracleClient().archive_search_answer_profile(search_answer_profile_id)
    except KeyError as exc:
        raise HTTPException(
            status_code=404, detail="検索・回答プロファイルが見つかりません。"
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    detail = await OracleClient().get_search_answer_profile(search_answer_profile_id)
    if detail is not None:
        set_audit_target(name=detail.name)
    return ApiResponse(data=detail)
