"""検索・回答プロファイルの探索と KB 詳細の探索は権限も対象も分ける。"""

from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.api.routes.search import _run_search_with_timeout, _search_run_recorder
from app.clients.graph_authorized import get_profile_scope, load_authorized_graph
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag.graph_search import search_graph
from app.rag.pipeline import BASIC_FLOW
from app.rag.rate_limit import enforce_rate_limit
from app.schemas.common import ApiResponse
from app.schemas.graph_search import GraphSearchRequest, GraphSearchResult, Operation
from app.schemas.search import SearchRequest, SearchResponse
from app.security.dependencies import current_principal
from app.security.permissions import MENU_CHAT, MENU_GRAPH_SEARCH

router = APIRouter(prefix="/graph")
kb_router = APIRouter(prefix="/knowledge-bases/{knowledge_base_id}/graph")


class ScopeItem(BaseModel):
    id: str
    name: str


class AnswerInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    profile_id: str = Field(min_length=1, max_length=128)
    question: str = Field(min_length=1, max_length=4096)
    source_ids: list[Annotated[str, StringConstraints(pattern=r"^s_[0-9a-f]{64}$")]] = Field(
        min_length=1, max_length=200
    )


@router.post("/answer")
async def answer(http_request: Request, request: AnswerInput) -> ApiResponse[SearchResponse]:
    principal = current_principal(http_request)
    if not all(principal.has_permission(p) for p in (MENU_GRAPH_SEARCH, MENU_CHAT)):
        raise HTTPException(403, "Graph 検索とチャットの権限が必要です。")
    settings = get_settings()
    if not settings.rag_chat_enabled:
        raise HTTPException(404, "チャットは無効です。")
    enforce_rate_limit("search", http_request)
    keys = tuple(request.source_ids)
    if len(set(keys)) != len(keys) or len(keys) > settings.rag_search_top_k_default:
        raise HTTPException(422, "選んだ原文の件数を確認してください。")
    search = SearchRequest(
        query=request.question, search_answer_profile_id=request.profile_id, generate_answer=True
    )
    result = await _run_search_with_timeout(
        search, flow=BASIC_FLOW, run_recorder=_search_run_recorder(search), graph_sources=keys
    )
    return ApiResponse(data=result)


class GraphScope(BaseModel):
    answer_limit: int
    knowledge_bases: list[ScopeItem]


async def _read[T](operation: Callable[[OracleConnectionProtocol], T]) -> ApiResponse[T]:
    async def load() -> T:
        try:
            return await OracleClient()._run_transaction(operation)
        except KeyError as exc:
            raise HTTPException(404, "対象が見つかりません。") from exc

    return ApiResponse(
        data=await read_or_raise(
            load, timeout_seconds=get_settings().db_read_timeout_seconds, log_label="graph_search"
        )
    )


@router.get("/profiles/{profile_id}/scope")
async def profile_scope(profile_id: str) -> ApiResponse[GraphScope]:
    return await _read(
        lambda conn: GraphScope(
            answer_limit=get_settings().rag_search_top_k_default
            if get_settings().rag_chat_enabled
            else 0,
            knowledge_bases=[
                ScopeItem(id=key, name=name)
                for key, name in get_profile_scope(conn, profile_id).items()
            ],
        )
    )


def _resolve(
    conn: OracleConnectionProtocol, request: GraphSearchRequest, kb: str | None
) -> list[str]:
    if kb is not None:
        if request.profile_id is not None or request.kb_ids not in (None, [kb]):
            raise HTTPException(422, "ナレッジベースの指定が一致しません。")
        return [kb]
    if not request.profile_id:
        raise HTTPException(422, "検索・回答プロファイルを選択してください。")
    scope = get_profile_scope(conn, request.profile_id)
    if request.kb_ids is None:
        return list(scope)
    requested = set(request.kb_ids)
    if not requested.issubset(scope):
        raise KeyError
    return [key for key in scope if key in requested]


async def _explore(
    request: GraphSearchRequest, operation: Operation, kb: str | None = None
) -> ApiResponse[GraphSearchResult]:
    if operation == "search" and request.mode != "browse" and not request.question.strip():
        raise HTTPException(422, "質問またはエンティティ名を入力してください。")
    if operation == "neighbors" and not request.node_id:
        raise HTTPException(422, "起点を選択してください。")
    if operation == "paths" and not (request.source_id and request.target_id):
        raise HTTPException(422, "起点と終点を選択してください。")

    def run(conn: OracleConnectionProtocol) -> GraphSearchResult:
        keys = _resolve(conn, request, kb)
        graph = load_authorized_graph(conn, knowledge_base_ids=keys)
        result = search_graph(graph, request, operation=operation)
        # 複数 KB を読み出す間にプロファイルから外された場合は結果を破棄する。
        if keys != _resolve(conn, request, kb):
            raise KeyError
        return result

    return await _read(run)


@router.post("/search")
async def search(request: GraphSearchRequest) -> ApiResponse[GraphSearchResult]:
    return await _explore(request, "search")


@router.post("/neighbors")
async def neighbors(request: GraphSearchRequest) -> ApiResponse[GraphSearchResult]:
    return await _explore(request, "neighbors")


@router.post("/paths")
async def paths(request: GraphSearchRequest) -> ApiResponse[GraphSearchResult]:
    return await _explore(request, "paths")


@kb_router.post("/search")
async def kb_search(
    knowledge_base_id: str, request: GraphSearchRequest
) -> ApiResponse[GraphSearchResult]:
    return await _explore(request, "search", knowledge_base_id)


@kb_router.post("/neighbors")
async def kb_neighbors(
    knowledge_base_id: str, request: GraphSearchRequest
) -> ApiResponse[GraphSearchResult]:
    return await _explore(request, "neighbors", knowledge_base_id)


@kb_router.post("/paths")
async def kb_paths(
    knowledge_base_id: str, request: GraphSearchRequest
) -> ApiResponse[GraphSearchResult]:
    return await _explore(request, "paths", knowledge_base_id)
