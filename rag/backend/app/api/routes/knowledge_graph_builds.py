"""KB の管理者による Graph の全件構築確認、履歴、取り消し。"""

from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pr_backend_core.api import OffsetParams, offset_params
from starlette.concurrency import run_in_threadpool

from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.oracle import OracleClient
from app.schemas.common import ApiResponse, Page
from app.schemas.graph_jobs import BuildConfirmation, FullBuild, GraphBuild, GraphEstimate
from app.security.user_names import user_display_names

router = APIRouter(prefix="/{knowledge_base_id}/graph")


async def _run[T](
    kb_id: str, operation: Callable[[GraphJobs], T], *, write: bool = False
) -> ApiResponse[T]:
    try:
        result = await OracleClient()._run_transaction(
            lambda conn: operation(GraphJobs(conn, kb_id, write=write))
        )
    except KeyError as exc:
        raise HTTPException(404, "ナレッジベースまたは構築履歴が見つかりません。") from exc
    except BuildConflict as exc:
        raise HTTPException(
            409, "構築を進められません。最新の対象と状態を確認してください。"
        ) from exc
    return ApiResponse(data=result)


@router.post("/estimates")
async def estimate_build(knowledge_base_id: str, request: FullBuild) -> ApiResponse[GraphEstimate]:
    return await _run(knowledge_base_id, lambda jobs: jobs.preview())


async def _display_names(items: list[GraphBuild]) -> None:
    if not items:
        return
    names = await run_in_threadpool(user_display_names, list({item.actor_uuid for item in items}))
    for item in items:
        item.actor_display_name = names.get(item.actor_uuid)


@router.get("/builds")
async def list_builds(
    knowledge_base_id: str,
    paging: Annotated[OffsetParams, Depends(offset_params(default=20, max_limit=100))],
) -> ApiResponse[Page[GraphBuild]]:
    response = await _run(knowledge_base_id, lambda jobs: jobs.history(paging.limit, paging.offset))
    if response.data:
        await _display_names(response.data.items)
    return response


@router.get("/builds/{build_id}")
async def read_build(knowledge_base_id: str, build_id: str) -> ApiResponse[GraphBuild]:
    response = await _run(knowledge_base_id, lambda jobs: jobs.get(build_id))
    if response.data:
        await _display_names([response.data])
    return response


@router.post("/builds")
async def start_build(
    knowledge_base_id: str, request: BuildConfirmation
) -> ApiResponse[GraphBuild]:
    # worker と予算の確認を接続するまでは、新規の受付を許可しない。
    return await _run(knowledge_base_id, lambda jobs: jobs.enqueue(request), write=True)


@router.post("/builds/{build_id}/cancel")
async def cancel_build(knowledge_base_id: str, build_id: str) -> ApiResponse[GraphBuild]:
    return await _run(knowledge_base_id, lambda jobs: jobs.cancel(build_id), write=True)
