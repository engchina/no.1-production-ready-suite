"""KB の管理者による Graph の全件構築確認、履歴、取り消し。"""

from collections.abc import Callable
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pr_backend_core.api import OffsetParams, offset_params
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from app.api.errors import GraphReviewOutdatedError
from app.clients.graph_build_inputs import ReviewOutdated
from app.clients.graph_delete import delete_graph
from app.clients.graph_dispatch import prepare, reconcile
from app.clients.graph_draft_review import DraftReview
from app.clients.graph_hidden import HiddenReview
from app.clients.graph_inspection import inspect_build
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_overview import overview
from app.clients.oracle import OracleClient
from app.rag.graph_dispatch import cleanup, publish_review, schedule
from app.rag.graph_retention import reclaim
from app.schemas.common import ApiResponse, Page
from app.schemas.graph_inspection import GraphInspection
from app.schemas.graph_jobs import (
    BuildConfirmation,
    FullBuild,
    GraphBuild,
    GraphDeletion,
    GraphEstimate,
)
from app.schemas.graph_overview import GraphOverview
from app.security.user_names import user_display_names

router = APIRouter(prefix="/{knowledge_base_id}/graph")


async def _run[T](
    kb_id: str,
    operation: Callable[[GraphJobs], T],
    *,
    write: bool = False,
    explain_review: bool = False,
) -> ApiResponse[T]:
    try:
        result = await OracleClient()._run_transaction(
            lambda conn: operation(GraphJobs(conn, kb_id, write=write))
        )
    except KeyError as exc:
        raise HTTPException(404, "ナレッジベースまたは構築履歴が見つかりません。") from exc
    except (HiddenReview, DraftReview):
        raise
    except BuildConflict as exc:
        if explain_review and isinstance(exc, ReviewOutdated):
            raise GraphReviewOutdatedError from exc
        raise HTTPException(
            409, "構築を進められません。最新の対象と状態を確認してください。"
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
    paging: Annotated[OffsetParams, Depends(offset_params(default=20, max_limit=100))],
) -> ApiResponse[Page[GraphBuild]]:
    response = await _run(knowledge_base_id, lambda jobs: jobs.history(paging.limit, paging.offset))
    if response.data:
        await _display_names(response.data.items)
    return response


@router.get("/builds/{build_id}")
async def read_build(knowledge_base_id: str, build_id: str) -> ApiResponse[GraphBuild]:
    return await _run(knowledge_base_id, lambda jobs: jobs.get(build_id))


@router.get("/builds/{build_id}/inspection")
async def inspect_candidate(knowledge_base_id: str, build_id: str) -> ApiResponse[GraphInspection]:
    return await _run(
        knowledge_base_id, lambda jobs: inspect_build(jobs, build_id), explain_review=True
    )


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


class RestoreConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    acknowledge_drafts: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    restore_unmatched: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class HiddenReviewRequired(BaseModel):
    state: Literal["REVIEW"] = "REVIEW"
    build_id: str
    restore_confirmation: str | None = None
    draft_confirmation: str | None = None
    incomplete: bool
    all_hidden: bool


@router.post("/builds/{build_id}/publish")
async def publish_build(
    knowledge_base_id: str, build_id: str, confirmation: RestoreConfirmation | None = None
) -> ApiResponse[GraphBuild | HiddenReviewRequired]:
    token = confirmation.restore_unmatched if confirmation else None
    drafts = confirmation.acknowledge_drafts if confirmation else None
    try:
        response = await _run(
            knowledge_base_id,
            lambda jobs: publish_review(jobs, build_id, token, drafts),
            write=True,
            explain_review=not (token or drafts),
        )
    except (HiddenReview, DraftReview) as exc:
        if token or drafts:
            raise HTTPException(
                409, "確認後に状態が変わりました。もう一度公開内容を確認してください。"
            ) from exc
        if isinstance(exc, DraftReview):
            risk = exc.hidden
            return ApiResponse(
                data=HiddenReviewRequired(
                    build_id=build_id,
                    draft_confirmation=exc.token,
                    restore_confirmation=risk.confirmation if risk else None,
                    incomplete=risk.incomplete if risk else False,
                    all_hidden=risk.all_hidden if risk else False,
                )
            )
        return ApiResponse(
            data=HiddenReviewRequired(
                build_id=build_id,
                restore_confirmation=exc.confirmation,
                incomplete=exc.incomplete,
                all_hidden=exc.all_hidden,
            )
        )
    return ApiResponse(data=response.data)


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
