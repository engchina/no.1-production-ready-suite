"""KB 管理者の Graph 設定。保存では構築を開始しない。"""

from fastapi import APIRouter, HTTPException

from app.clients.graph_config_store import (
    ArchivedKnowledgeBase,
    GraphConfigConflict,
    GraphConfigStore,
)
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.schemas.common import ApiResponse
from app.schemas.graph_config import GraphConfigData, GraphConfigUpdate

router = APIRouter()


def _response(data: GraphConfigData | None) -> ApiResponse[GraphConfigData]:
    if data is None:
        raise HTTPException(404, "ナレッジベースが見つかりません。")
    return ApiResponse(data=data)


@router.get("/{knowledge_base_id}/graph/config")
async def get_graph_config(knowledge_base_id: str) -> ApiResponse[GraphConfigData]:
    store = GraphConfigStore(OracleClient())
    return _response(
        await read_or_raise(
            lambda: store.get(knowledge_base_id),
            timeout_seconds=get_settings().db_read_timeout_seconds,
            log_label="kb_graph_config",
        )
    )


@router.put("/{knowledge_base_id}/graph/config")
async def update_graph_config(
    knowledge_base_id: str, update: GraphConfigUpdate
) -> ApiResponse[GraphConfigData]:
    try:
        return _response(await GraphConfigStore(OracleClient()).save(knowledge_base_id, update))
    except GraphConfigConflict as exc:
        raise HTTPException(
            409, "Graph の設定が変更されました。最新の設定を読み直してください。"
        ) from exc
    except ArchivedKnowledgeBase as exc:
        raise HTTPException(409, "アーカイブ済みナレッジベースは変更できません。") from exc
    except PermissionError as exc:
        raise HTTPException(403, "この設定を変更する権限がありません。") from exc
