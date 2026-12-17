"""管理者だけが下書きと履歴を確認し、修正を公開する。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pr_backend_core.api import OffsetParams, offset_params
from starlette.concurrency import run_in_threadpool

from app.api.routes.knowledge_graph_builds import _run
from app.clients.graph_governance import changes, create_edge, governance
from app.clients.graph_quality import quality, sources
from app.clients.graph_rematch import Preview, inspect_rematch
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag.graph_reference_suggestions import ReferenceSuggestions, SuggestionInput, suggest
from app.schemas.common import ApiResponse
from app.schemas.graph_governance import (
    MAPPING_ACTOR,
    Changes,
    CreateEdge,
    Governance,
    ItemKey,
    PublishEdit,
    SaveEdit,
)
from app.schemas.graph_quality import Category, QualityPage, SourcePage
from app.security.user_names import user_display_names

router = APIRouter(prefix="/knowledge-bases/{knowledge_base_id}/graph/governance")


async def _names(response: ApiResponse[Governance]) -> ApiResponse[Governance]:
    if response.data and response.data.history:
        actors = {row.actor_uuid for row in response.data.history} - {MAPPING_ACTOR}
        names = await run_in_threadpool(user_display_names, list(actors)) if actors else {}
        for row in response.data.history:
            row.actor_display_name = (
                "AI" if row.actor_uuid == MAPPING_ACTOR else names.get(row.actor_uuid)
            )
    return response


@router.get("")
async def get_item(
    knowledge_base_id: str,
    item_id: ItemKey,
    paging: Annotated[OffsetParams, Depends(offset_params(default=50, max_limit=50))],
    expected_revision: Annotated[int | None, Query(ge=0)] = None,
) -> ApiResponse[Governance]:
    return await _names(
        await _run(
            knowledge_base_id,
            lambda jobs: governance(
                jobs, item_id, paging=paging, expected_revision=expected_revision
            ),
            write=True,
        )
    )


@router.post("")
async def save(knowledge_base_id: str, request: SaveEdit) -> ApiResponse[Governance]:
    return await _names(
        await _run(
            knowledge_base_id, lambda jobs: governance(jobs, request.item_id, request), write=True
        )
    )


@router.post("/reference-suggestions")
async def reference_suggestions(
    knowledge_base_id: str, request: SuggestionInput
) -> ApiResponse[ReferenceSuggestions]:
    return ApiResponse(
        data=await read_or_raise(
            lambda: suggest(knowledge_base_id, request),
            timeout_seconds=get_settings().db_read_timeout_seconds,
            log_label="graph_reference_suggestions",
        )
    )


@router.post("/edges")
async def register_edge(knowledge_base_id: str, request: CreateEdge) -> ApiResponse[Governance]:
    return await _names(
        await _run(knowledge_base_id, lambda jobs: create_edge(jobs, request), write=True)
    )


@router.post("/publish")
async def publish(knowledge_base_id: str, request: PublishEdit) -> ApiResponse[Governance]:
    return await _names(
        await _run(
            knowledge_base_id, lambda jobs: governance(jobs, request.item_id, request), write=True
        )
    )


@router.get("/changes")
async def list_changes(knowledge_base_id: str) -> ApiResponse[Changes]:
    return await _run(knowledge_base_id, changes, write=True)


@router.get("/rematch")
async def preview_previous(knowledge_base_id: str) -> ApiResponse[Preview]:
    return await _run(knowledge_base_id, inspect_rematch, write=True)


@router.get("/quality")
async def read_quality(
    knowledge_base_id: str,
    paging: Annotated[OffsetParams, Depends(offset_params(max_limit=100))],
    category: Category = "nodes",
) -> ApiResponse[QualityPage]:
    return await _run(
        knowledge_base_id,
        lambda jobs: quality(jobs, category, paging),
        write=True,
    )


@router.get("/quality/sources")
async def read_sources(
    knowledge_base_id: str,
    item_id: ItemKey,
    paging: Annotated[OffsetParams, Depends(offset_params(max_limit=50))],
) -> ApiResponse[SourcePage]:
    return await _run(
        knowledge_base_id,
        lambda jobs: sources(jobs, item_id, paging),
        write=True,
    )
