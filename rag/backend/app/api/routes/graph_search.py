"""検索・回答プロファイルの探索と KB 詳細の探索は権限も対象も分ける。"""

from collections.abc import Callable
from time import perf_counter

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.clients.graph_authorized import get_profile_scope, load_authorized_graph
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.clients.oracle_run_history import RunHistoryStore
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag.graph_search import search_graph
from app.rag.input_guardrail import check_question_text
from app.rag.observability import new_trace_id
from app.rag.run_history import RunRecorder
from app.schemas.common import ApiResponse
from app.schemas.graph_search import GraphSearchRequest, GraphSearchResult, Operation

router = APIRouter(prefix="/graph")
kb_router = APIRouter(prefix="/knowledge-bases/{knowledge_base_id}/graph")


class ScopeItem(BaseModel):
    id: str
    name: str


class GraphScope(BaseModel):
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
            knowledge_bases=[
                ScopeItem(id=key, name=name)
                for key, name in get_profile_scope(conn, profile_id).items()
            ]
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
    if operation == "search" and request.mode != "browse":
        checked = await check_question_text(request.question, get_settings())
        if checked.backend_degraded:
            raise HTTPException(503, "質問の安全チェックを完了できませんでした。")
        if not checked.allowed or not checked.sanitized_text.strip():
            raise HTTPException(422, "質問の内容を確認してください。")
        request = request.model_copy(update={"question": checked.sanitized_text})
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

    if operation != "search" or request.mode == "browse":
        return await _read(run)

    # 質問の安全確認を通した検索だけを記録する。図を開く、展開するなどの操作は含めない。
    started = perf_counter()
    run_id = new_trace_id()
    recorder = RunRecorder(
        surface="graph", settings=get_settings(), store=RunHistoryStore(OracleClient())
    )
    try:
        response = await _read(run)
    except HTTPException as exc:
        # 存在を伏せたプロファイルの ID は履歴に持ち込まない。
        if exc.status_code >= 500:
            await recorder.record(
                run_id=run_id,
                question=request.question,
                search_answer_profile_id=None,
                answer_generated=False,
                status="error",
                error=exc,
                elapsed_ms=(perf_counter() - started) * 1000,
            )
        raise
    result = response.data
    if result is not None:
        recorder.conditions = {
            "mode": request.mode,
            "strategy": result.strategy,
            "nodes": len(result.nodes),
            "edges": len(result.edges),
            "evidence": len(result.evidence),
            "paths": len(result.paths),
            "max_hops": max((len(path.edges) for path in result.paths), default=0),
            "partial": result.partial,
            "truncated": result.truncated,
        }
        await recorder.record(
            run_id=run_id,
            question=request.question,
            search_answer_profile_id=request.profile_id,
            answer_generated=False,
            status="success",
            elapsed_ms=(perf_counter() - started) * 1000,
        )
    return response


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
