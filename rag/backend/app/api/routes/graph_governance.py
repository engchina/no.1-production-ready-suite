"""管理者だけが下書きと履歴を確認し、修正を公開する。"""

from fastapi import APIRouter
from starlette.concurrency import run_in_threadpool

from app.api.routes.knowledge_graph_builds import _run
from app.clients.graph_governance import changes, create_edge, governance
from app.clients.graph_rematch import Preview, rematch
from app.schemas.common import ApiResponse
from app.schemas.graph_governance import (
    Changes,
    CreateEdge,
    Governance,
    ItemKey,
    PublishEdit,
    SaveEdit,
)
from app.security.user_names import user_display_names

router = APIRouter(prefix="/knowledge-bases/{knowledge_base_id}/graph/governance")


async def _names(response: ApiResponse[Governance]) -> ApiResponse[Governance]:
    if response.data and response.data.history:
        names = await run_in_threadpool(
            user_display_names, list({row.actor_uuid for row in response.data.history})
        )
        for row in response.data.history:
            row.actor_display_name = names.get(row.actor_uuid)
    return response


@router.get("")
async def get_item(knowledge_base_id: str, item_id: ItemKey) -> ApiResponse[Governance]:
    return await _names(
        await _run(knowledge_base_id, lambda jobs: governance(jobs, item_id), write=True)
    )


@router.post("")
async def save(knowledge_base_id: str, request: SaveEdit) -> ApiResponse[Governance]:
    return await _names(
        await _run(
            knowledge_base_id, lambda jobs: governance(jobs, request.item_id, request), write=True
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
    return await _run(knowledge_base_id, rematch, write=True)
