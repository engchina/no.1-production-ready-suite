"""管理者だけが下書きと履歴を確認し、修正を公開する。"""

from fastapi import APIRouter

from app.api.routes.knowledge_graph_builds import _run
from app.clients.graph_governance import changes, governance
from app.schemas.common import ApiResponse
from app.schemas.graph_governance import Changes, Governance, ItemKey, PublishEdit, SaveEdit

router = APIRouter(prefix="/knowledge-bases/{knowledge_base_id}/graph/governance")


@router.get("")
async def get_item(knowledge_base_id: str, item_id: ItemKey) -> ApiResponse[Governance]:
    return await _run(knowledge_base_id, lambda jobs: governance(jobs, item_id), write=True)


@router.post("")
async def save(knowledge_base_id: str, request: SaveEdit) -> ApiResponse[Governance]:
    return await _run(
        knowledge_base_id, lambda jobs: governance(jobs, request.item_id, request), write=True
    )


@router.post("/publish")
async def publish(knowledge_base_id: str, request: PublishEdit) -> ApiResponse[Governance]:
    return await _run(
        knowledge_base_id, lambda jobs: governance(jobs, request.item_id, request), write=True
    )


@router.get("/changes")
async def list_changes(knowledge_base_id: str) -> ApiResponse[Changes]:
    return await _run(knowledge_base_id, changes, write=True)
