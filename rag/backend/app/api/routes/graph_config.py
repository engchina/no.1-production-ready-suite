"""KB 管理者の Graph 設定。保存では構築を開始しない。"""

import json
from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.routing import APIRoute
from starlette.types import Message

from app.clients.graph_config_store import (
    ArchivedKnowledgeBase,
    GraphConfigConflict,
    GraphConfigStore,
)
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag.graph_build_config import _unique_fields
from app.schemas.common import ApiResponse
from app.schemas.graph_config import GraphConfigData, GraphConfigUpdate, GraphSettings
from app.schemas.graph_transfer import GraphTransferPreview, GraphTransferRequest, export_settings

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


_MAX_TRANSFER_BYTES = 1024 * 1024


@router.get("/{knowledge_base_id}/graph/config/export")
async def export_graph_config(knowledge_base_id: str) -> ApiResponse[GraphSettings]:
    current = await get_graph_config(knowledge_base_id)
    if current.data is None:
        raise HTTPException(404, "ナレッジベースが見つかりません。")
    return ApiResponse(data=export_settings(current.data))


class _TransferRoute(APIRoute):
    """JSON 解析前に、Content-Length がない送信も含めて受信量を制限する。"""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def bounded(request: Request) -> Response:
            total = 0

            async def receive() -> Message:
                nonlocal total
                message = await request.receive()
                total += len(message.get("body", b""))
                if total > _MAX_TRANSFER_BYTES:
                    raise HTTPException(413, "設定のサイズが上限を超えています。")
                return message

            limited = Request(request.scope, receive=receive)
            try:
                json.loads(await limited.body(), object_pairs_hook=_unique_fields)
            except (ValueError, RecursionError) as exc:
                raise HTTPException(422, "設定の項目名と形式を確認してください。") from exc
            return await handler(limited)

        return bounded


async def preview_graph_config(
    knowledge_base_id: str, payload: GraphTransferRequest
) -> ApiResponse[GraphTransferPreview]:
    try:
        result = await GraphConfigStore(OracleClient()).preview(knowledge_base_id, payload)
    except ArchivedKnowledgeBase as exc:
        raise HTTPException(409, "アーカイブ済みナレッジベースは変更できません。") from exc
    if result is None:
        raise HTTPException(404, "ナレッジベースが見つかりません。")
    return ApiResponse(data=result)


router.add_api_route(
    "/{knowledge_base_id}/graph/config/preview",
    preview_graph_config,
    methods=["POST"],
    route_class_override=_TransferRoute,
)
