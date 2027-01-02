"""Oracle schema catalog router."""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from pr_backend_core import ApiResponse
from pr_backend_core.api import CursorParams, InvalidCursorError, cursor_params

from app.api.problems import invalid_cursor_exception
from app.features.nl2sql.incremental_store import SchemaRefreshActiveJobConflict, object_page_etag
from app.features.nl2sql.models import (
    SchemaCatalog,
    SchemaCatalogHead,
    SchemaObjectDetail,
    SchemaObjectPage,
    SchemaOwnersData,
    SchemaRefreshActiveJobData,
    SchemaRefreshJob,
    SchemaRefreshMode,
    SchemaRefreshRequest,
)
from app.features.nl2sql.object_identity import catalog_match_key, normalize_object_part
from app.features.nl2sql.object_visibility import runtime_catalog_table
from app.features.nl2sql.profile_access import assert_profile_access, schema_scope_for_request
from app.features.nl2sql.service import SchemaRefreshFullRequired, nl2sql_service
from app.settings import get_settings

router = APIRouter(prefix="/schema", tags=["schema"])


def _scope(request: Request) -> set[str] | None:
    """この利用者が読める DB 構造の範囲。DB 構造を扱う管理者は None（全体）。"""

    return schema_scope_for_request(request, nl2sql_service)


def _scoped_job(job: SchemaRefreshJob, scope: set[str] | None) -> SchemaRefreshJob:
    """job の対象の名前を、利用者が読める範囲に絞る。"""

    if scope is None:
        return job
    return job.model_copy(
        update={
            field: [
                target
                for target in getattr(job, field)
                if catalog_match_key(target.owner, target.object_name) in scope
            ]
            for field in ("target_objects", "failed_objects")
        }
    )


@router.get("/owners", response_model=ApiResponse[SchemaOwnersData])
def owners(request: Request) -> ApiResponse[SchemaOwnersData]:
    """利用者が読める業務 schema の一覧を返す。"""

    scope = _scope(request)
    return ApiResponse(
        data=nl2sql_service.get_schema_owners()
        if scope is None
        else nl2sql_service.scoped_schema_owners(scope)
    )


@router.get("/catalog", response_model=ApiResponse[SchemaCatalog])
def catalog(request: Request, response: Response) -> ApiResponse[SchemaCatalog]:
    """NL2SQL の表/列選択 UI が利用する schema catalog を返す。"""
    response.headers["Deprecation"] = "true"
    response.headers["Sunset"] = "Wed, 30 Sep 2026 00:00:00 GMT"
    response.headers["Link"] = '</api/schema/objects>; rel="successor-version"'
    scope = _scope(request)
    source = nl2sql_service.get_catalog() if scope is None else nl2sql_service.scoped_catalog(scope)
    return ApiResponse(
        data=source.model_copy(update={"tables": [runtime_catalog_table(t) for t in source.tables]})
    )


@router.get("/catalog/head", response_model=ApiResponse[SchemaCatalogHead])
def catalog_head(
    request: Request,
    response: Response,
    if_none_match: Annotated[str | None, Header(alias="If-None-Match")] = None,
) -> ApiResponse[SchemaCatalogHead] | Response:
    """Catalog 全体を decode せず active metadata だけを返す。"""
    scope = _scope(request)
    head = (
        nl2sql_service.get_catalog_head()
        if scope is None
        else nl2sql_service.scoped_catalog_head(scope)
    )
    quoted_etag = f'"{head.etag}"'
    if head.etag and if_none_match == quoted_etag:
        return Response(status_code=304, headers={"ETag": quoted_etag})
    if head.etag:
        response.headers["ETag"] = quoted_etag
    return ApiResponse(data=head)


@router.get("/objects", response_model=ApiResponse[SchemaObjectPage])
def search_objects(
    request: Request,
    response: Response,
    paging: Annotated[CursorParams, Depends(cursor_params(max_limit=100))],
    q: str = "",
    owner: str = "",
    type: str = "",  # noqa: A002 - public query parameter name
    row_state: str = "",
    profile_id: str | None = None,
    include_counts: bool = True,
    if_none_match: Annotated[str | None, Header(alias="If-None-Match")] = None,
) -> ApiResponse[SchemaObjectPage] | Response:
    """Schema picker 用 keyset page。業務プロファイルを指定すると、その対象だけを返す。"""
    if profile_id:
        assert_profile_access(request, profile_id)
    if row_state not in {"", "all", "with_rows", "empty_rows", "unknown_rows"}:
        raise HTTPException(status_code=422, detail="row_state が不正です。")
    physical = get_settings().oracle_deepsec_enabled
    try:
        page = nl2sql_service.search_schema_objects(
            cursor=paging.cursor,
            limit=paging.limit,
            query=q,
            owner=owner,
            object_type=type,
            profile_id=profile_id,
            query_scope="physical" if physical else "all",
            row_state=row_state,
            include_counts=include_counts,
            scope=_scope(request),
        )
    except InvalidCursorError as exc:
        raise invalid_cursor_exception(exc) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if physical:
        page = page.model_copy(
            update={
                "items": [
                    item.model_copy(
                        update={"logical_name": item.object_name, "comment": "", "row_count": None}
                    )
                    for item in page.items
                ],
            }
        )
    quoted_etag = object_page_etag(page)
    if if_none_match == quoted_etag:
        return Response(status_code=304, headers={"ETag": quoted_etag})
    response.headers["ETag"] = quoted_etag
    return ApiResponse(data=page)


@router.get("/objects/{owner}/{object_name}", response_model=ApiResponse[SchemaObjectDetail])
def object_detail(
    owner: str,
    object_name: str,
    request: Request,
    response: Response,
    if_none_match: Annotated[str | None, Header(alias="If-None-Match")] = None,
) -> ApiResponse[SchemaObjectDetail] | Response:
    """選択 object の columns/constraints/dependency だけを返す。

    `owner` / `object_name` は Oracle の引用規則で解釈する（引用なしは大文字、
    `"Mixed_Case"` は大文字小文字を保持）。大文字の同名表と取り違えない（#563）。
    利用者が読める範囲の外の object は、無い object と同じ 404。
    """
    try:
        catalog_owner = normalize_object_part(owner)
        catalog_object_name = normalize_object_part(object_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    scope = _scope(request)
    detail = (
        nl2sql_service.get_schema_object(catalog_owner, catalog_object_name)
        if scope is None
        else nl2sql_service.scoped_schema_object(catalog_owner, catalog_object_name, scope)
    )
    if detail is None:
        raise HTTPException(status_code=404, detail="Schema object が見つかりません。")
    if get_settings().oracle_deepsec_enabled:
        detail = detail.model_copy(
            update={
                "table": runtime_catalog_table(detail.table),
                "etag": f"{detail.etag}-physical" if detail.etag else "",
            }
        )
    quoted_etag = f'"{detail.etag}"'
    if detail.etag and if_none_match == quoted_etag:
        return Response(status_code=304, headers={"ETag": quoted_etag})
    if detail.etag:
        response.headers["ETag"] = quoted_etag
    return ApiResponse(data=detail)


@router.post(
    "/refresh-jobs",
    response_model=ApiResponse[SchemaRefreshJob],
    status_code=status.HTTP_202_ACCEPTED,
)
def start_refresh_job(
    request: Request, payload: SchemaRefreshRequest | None = None
) -> ApiResponse[SchemaRefreshJob]:
    """既存の権限で永続jobを投入し、明示対象は別jobへの合流を拒否する。"""
    refresh = payload or SchemaRefreshRequest()
    scope = _scope(request)
    try:
        # 読める範囲の外の対象は、無い対象と同じく受け付けない。
        if scope is not None and any(
            catalog_match_key(target.owner, target.object_name) not in scope
            for target in refresh.target_objects
        ):
            raise SchemaRefreshFullRequired("schema_refresh_target_unresolved")
        job = nl2sql_service.start_schema_refresh_job(
            mode=refresh.mode,
            target_objects=refresh.target_objects,
            allow_coalesce=refresh.mode != SchemaRefreshMode.TARGETED,
        )
    except SchemaRefreshActiveJobConflict as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": exc.code,
                "message_ja": (
                    "DB 構造の再取得が進行中です。"
                    "完了を待ってから指定対象の再取得をお試しください。"
                ),
            },
        ) from exc
    except SchemaRefreshFullRequired as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": exc.reason_code,
                "message_ja": "指定対象を解決できませんでした。対象を確認してください。",
            },
        ) from exc
    return ApiResponse(data=_scoped_job(job, scope))


@router.get(
    "/refresh-jobs/active",
    response_model=ApiResponse[SchemaRefreshActiveJobData],
)
def active_refresh_job(request: Request) -> ApiResponse[SchemaRefreshActiveJobData]:
    """画面移動・再読込後も追跡できる実行中 job を返す。"""

    job = nl2sql_service.get_active_schema_refresh_job()
    return ApiResponse(
        data=SchemaRefreshActiveJobData(
            active_job=_scoped_job(job, _scope(request)) if job else None
        )
    )


@router.get("/refresh-jobs/{job_id}", response_model=ApiResponse[SchemaRefreshJob])
def refresh_job(job_id: str, request: Request) -> ApiResponse[SchemaRefreshJob]:
    job = nl2sql_service.get_schema_refresh_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Schema refresh job が見つかりません。")
    return ApiResponse(data=_scoped_job(job, _scope(request)))
