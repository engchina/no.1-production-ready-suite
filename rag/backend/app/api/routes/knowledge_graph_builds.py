"""KB の管理者による Graph の全件構築確認、履歴、取り消し。"""

from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pr_backend_core.api import OffsetParams, offset_params
from starlette.concurrency import run_in_threadpool

from app.clients.graph_delete import delete_graph
from app.clients.graph_dispatch import prepare, reconcile
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_overview import overview
from app.clients.oracle import OracleClient
from app.rag.graph_dispatch import cleanup, schedule
from app.rag.graph_retention import reclaim
from app.schemas.common import ApiResponse, Page
from app.schemas.graph_jobs import (
    Blocked,
    BuildConfirmation,
    FullBuild,
    GraphBuild,
    GraphDeletion,
    GraphEstimate,
)
from app.schemas.graph_overview import GraphOverview
from app.security.user_names import user_display_names

router = APIRouter(prefix="/{knowledge_base_id}/graph")

# 断る理由を伝えられるもの（#7614）。ほかは、対象か状態が変わったとして扱う。
_CONFLICTS: dict[Blocked | None, str] = {
    "BUSY": "Graph を構築中か反映中です。終わってからやり直してください。",
    "CONCURRENCY_LIMIT": (
        "ほかの構築が動いていて、同時実行数の上限に達しています。終わってからやり直してください。"
    ),
}


async def _run[T](
    kb_id: str,
    operation: Callable[[GraphJobs], T],
    *,
    write: bool = False,
) -> ApiResponse[T]:
    try:
        result = await OracleClient()._run_transaction(
            lambda conn: operation(GraphJobs(conn, kb_id, write=write))
        )
    except KeyError as exc:
        raise HTTPException(404, "ナレッジベースまたは構築履歴が見つかりません。") from exc
    except BuildConflict as exc:
        raise HTTPException(
            409,
            _CONFLICTS.get(
                exc.reason, "構築を進められません。最新の対象と状態を確認してください。"
            ),
        ) from exc
    if isinstance(result, GraphBuild):
        await _display_names([result])
    return ApiResponse(data=result)


@router.post("/estimates")
async def estimate_build(knowledge_base_id: str, request: FullBuild) -> ApiResponse[GraphEstimate]:
    result = await _run(knowledge_base_id, reconcile, write=True)
    assert result.data is not None
    estimate, pending = result.data
    if pending:
        await cleanup(knowledge_base_id, pending)
    return ApiResponse(data=estimate)


async def _display_names(items: list[GraphBuild]) -> None:
    if not items:
        return
    names = await run_in_threadpool(user_display_names, list({item.actor_uuid for item in items}))
    for item in items:
        item.actor_display_name = names.get(item.actor_uuid)


@router.get("/builds")
async def list_builds(
    knowledge_base_id: str,
    paging: Annotated[OffsetParams, Depends(offset_params(max_limit=100))],
) -> ApiResponse[Page[GraphBuild]]:
    response = await _run(knowledge_base_id, lambda jobs: jobs.history(paging.limit, paging.offset))
    if response.data:
        await _display_names(response.data.items)
    return response


@router.get("/builds/{build_id}")
async def read_build(knowledge_base_id: str, build_id: str) -> ApiResponse[GraphBuild]:
    return await _run(knowledge_base_id, lambda jobs: jobs.get(build_id))


@router.post("/builds")
async def start_build(
    knowledge_base_id: str, request: BuildConfirmation
) -> ApiResponse[GraphBuild]:
    result = await _run(knowledge_base_id, lambda jobs: prepare(jobs, request), write=True)
    assert result.data is not None
    build, policy = result.data
    if policy is not None:
        schedule(knowledge_base_id, build, policy)
    return ApiResponse(data=build)


@router.post("/builds/{build_id}/cancel")
async def cancel_build(knowledge_base_id: str, build_id: str) -> ApiResponse[GraphBuild]:
    result = await _run(knowledge_base_id, lambda jobs: jobs.cancel(build_id), write=True)
    if result.data and result.data.state == "CANCELLED" and result.data.started_at:
        await cleanup(knowledge_base_id, build_id)
    return result


@router.delete("")
async def delete_knowledge_graph(knowledge_base_id: str) -> ApiResponse[GraphDeletion]:
    result = await _run(knowledge_base_id, delete_graph, write=True)
    return ApiResponse(data=GraphDeletion(remaining=await reclaim(result.data or [])))


@router.get("/overview")
async def graph_overview(knowledge_base_id: str) -> ApiResponse[GraphOverview]:
    return await _run(knowledge_base_id, overview)
