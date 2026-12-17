"""検索・回答プロファイルの探索と KB 詳細の探索は権限も対象も分ける。"""

import logging
from collections.abc import Callable
from time import monotonic, perf_counter
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.api.errors import (
    DatabaseReadFailedError,
    DatabaseReadTimeoutError,
    DatabaseUnavailableError,
)
from app.api.routes.search import _run_search_with_timeout, _search_run_recorder
from app.clients import graph_vectors
from app.clients.graph_adjacency import adjacency, pgq_available
from app.clients.graph_authorized import AuthorizedGraph, get_profile_scope, load_authorized_graph
from app.clients.graph_job_store import GraphJobs
from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.clients.oracle_run_history import RunHistoryStore
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag import graph_citation_plan, graph_recommend, graph_run_proof
from app.rag.graph_citations import CitationQuestion, CitationResult, ManualCitation, citations
from app.rag.graph_cross_kb_suggestions import Suggestions, suggest
from app.rag.graph_export import ExportChanged, ExportScope, fingerprints, select_export
from app.rag.graph_pages import page
from app.rag.graph_plan import capable, generate, policy_for
from app.rag.graph_references import ReferenceInput, ReferencePreview, preview_references
from app.rag.graph_search import _id, search_graph
from app.rag.input_guardrail import check_question_text
from app.rag.observability import new_trace_id
from app.rag.pipeline import BASIC_FLOW
from app.rag.rate_limit import enforce_rate_limit
from app.rag.request_context import current_audit_request_context
from app.rag.run_history import RunRecorder
from app.schemas.common import ApiResponse
from app.schemas.graph_search import (
    GraphDisplayResult,
    GraphSearchRequest,
    GraphSearchResult,
    Operation,
)
from app.schemas.history import GraphDiagnostics
from app.schemas.search import SearchRequest, SearchResponse
from app.security.dependencies import current_principal
from app.security.permissions import MENU_CHAT, MENU_GRAPH_SEARCH, MENU_HISTORY

router = APIRouter(prefix="/graph")
kb_router = APIRouter(prefix="/knowledge-bases/{knowledge_base_id}/graph")


class ScopeItem(BaseModel):
    citation_select_ai: bool = False
    select_ai: bool = False
    id: str
    name: str


class AnswerInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    profile_id: str = Field(min_length=1, max_length=128)
    question: str = Field(min_length=1, max_length=4096)
    source_ids: list[Annotated[str, StringConstraints(pattern=r"^s_[0-9a-f]{64}$")]] = Field(
        min_length=1, max_length=200
    )


@router.post("/references")
async def references(
    http_request: Request, request: ReferenceInput
) -> ApiResponse[ReferencePreview]:
    enforce_rate_limit("search", http_request)
    return ApiResponse(
        data=await read_or_raise(
            lambda: preview_references(request),
            timeout_seconds=get_settings().db_read_timeout_seconds,
            log_label="graph_references",
        )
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


def _recommend_access(http_request: Request) -> bool:
    principal = current_principal(http_request)
    return all(principal.has_permission(p) for p in (MENU_GRAPH_SEARCH, MENU_CHAT))


def _require_recommend_access(http_request: Request) -> None:
    if not _recommend_access(http_request) or not get_settings().rag_chat_enabled:
        raise HTTPException(403, "Graph 検索とチャットの権限が必要です。")
    if not get_settings().graph_recommend_hourly_calls:
        raise HTTPException(404, "原文による候補の推薦は無効です。")
    enforce_rate_limit("search", http_request)


@router.post("/citations/recommend/preview")
async def recommend_preview(
    http_request: Request, request: graph_recommend.Selection
) -> ApiResponse[graph_recommend.Preview]:
    _require_recommend_access(http_request)
    return ApiResponse(
        data=await read_or_raise(
            lambda: graph_recommend.preview(request),
            timeout_seconds=get_settings().db_read_timeout_seconds,
            log_label="graph_recommend_preview",
        )
    )


@router.post("/citations/recommend")
async def recommend_sources(
    http_request: Request, request: graph_recommend.Confirmation
) -> ApiResponse[graph_recommend.Recommendation]:
    _require_recommend_access(http_request)
    return ApiResponse(data=await graph_recommend.recommend(request))


class GraphScope(BaseModel):
    source_recommendation: bool = False
    citation_select_ai: bool = False
    vector: bool = False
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
async def profile_scope(profile_id: str, http_request: Request) -> ApiResponse[GraphScope]:
    def load(conn: OracleConnectionProtocol) -> GraphScope:
        scope = get_profile_scope(conn, profile_id)
        enabled = graph_citation_plan.capable_scope(conn, profile_id, list(scope))
        settings = get_settings()
        return GraphScope(
            source_recommendation=bool(scope)
            and settings.graph_recommend_hourly_calls > 0
            and _recommend_access(http_request)
            and graph_recommend.enabled(conn),
            citation_select_ai=bool(enabled) and enabled == scope.keys(),
            vector=settings.graph_vector_enabled,
            answer_limit=settings.rag_search_top_k_default if settings.rag_chat_enabled else 0,
            knowledge_bases=[
                ScopeItem(
                    id=key,
                    name=name,
                    select_ai=capable(conn, key),
                    citation_select_ai=enabled == {key},
                )
                for key, name in scope.items()
            ],
        )

    return await _read(load)


def _resolve(
    conn: OracleConnectionProtocol, request: GraphSearchRequest, kb: str | None
) -> list[str]:
    if kb is not None:
        if request.profile_id is not None or request.kb_ids not in (None, [kb]):
            raise HTTPException(422, "ナレッジベースの指定が一致しません。")
        # 公開版がない KB と、読取中にアーカイブされた KB を区別する。
        if not GraphJobs(conn, kb).active:
            raise KeyError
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


def _verify_snapshot(
    conn: OracleConnectionProtocol,
    request: GraphSearchRequest,
    kb: str | None,
    keys: list[str],
    snapshot: AuthorizedGraph,
) -> None:
    # 探索中の所属解除・原文の差し替え・公開版の変更は KB の一覧だけでは分からない。
    # 経路や順位にも影響するため、変わった項目だけを取り除かず結果全体を破棄する。
    if snapshot != load_authorized_graph(conn, knowledge_base_ids=keys):
        raise KeyError
    if keys != _resolve(conn, request, kb):
        raise KeyError


class AliasDocument(BaseModel):
    id: str
    name: str


class AliasDocuments(BaseModel):
    items: list[AliasDocument]
    partial: bool


def _alias_documents(
    conn: OracleConnectionProtocol, request: GraphSearchRequest, kb: str | None
) -> AliasDocuments:
    keys = _resolve(conn, request, kb)
    if len(keys) != 1:
        raise KeyError
    graph = load_authorized_graph(conn, knowledge_base_ids=keys)
    names: dict[str, str] = {}
    for node in graph.nodes:
        local = {doc for doc, _ in node.document_aliases}
        for source in node.evidence:
            if source.document_id in local:
                names[source.document_id] = source.document_name or source.document_id
    _verify_snapshot(conn, request, kb, keys, graph)
    return AliasDocuments(
        items=[
            AliasDocument(id=k, name=v) for k, v in sorted(names.items(), key=lambda pair: pair[1])
        ],
        partial=graph.partial,
    )


@router.get("/alias-documents")
async def alias_documents(
    profile_id: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)
    ],
    kb_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)],
) -> ApiResponse[AliasDocuments]:
    request = GraphSearchRequest(profile_id=profile_id, kb_ids=[kb_id])
    return await _read(lambda conn: _alias_documents(conn, request, None))


@kb_router.get("/alias-documents")
async def kb_alias_documents(knowledge_base_id: str) -> ApiResponse[AliasDocuments]:
    return await _read(lambda conn: _alias_documents(conn, GraphSearchRequest(), knowledge_base_id))


async def _explore(
    request: GraphSearchRequest, operation: Operation, kb: str | None = None
) -> ApiResponse[GraphDisplayResult]:
    if request.prefer_new_evidence and operation != "neighbors":
        raise HTTPException(422, "別の原文を優先できるのは近傍探索だけです。")
    if (request.select_ai_start_id is None) != (request.select_ai_start_token is None):
        raise HTTPException(422, "表示した候補から起点を選び直してください。")
    if request.select_ai_start_id is not None and (
        kb is not None
        or operation != "search"
        or request.mode != "question"
        or request.strategy != "select_ai"
        or not request.profile_id
        or not request.kb_ids
        or len(request.kb_ids) != 1
        or request.cursor
        or request.source_id
        or request.target_id
        or request.node_id
    ):
        raise HTTPException(
            422, "起点を選ぶには一つのナレッジベースで Select AI の質問を実行してください。"
        )
    if request.alias_document_id:
        if kb and request.kb_ids is None:
            request = request.model_copy(update={"kb_ids": [kb]})
        if not request.kb_ids or len(request.kb_ids) != 1:
            raise HTTPException(422, "文書内の別名を使うにはナレッジベースを一つ指定してください。")
    started = monotonic()
    response = await _retrieve(request, operation, kb)
    if response.data is not None:
        response.data.fingerprints = fingerprints(response.data)
        response.data.elapsed_ms = int((monotonic() - started) * 1000)
    return ApiResponse(
        data=GraphDisplayResult(
            **dict(response.data),
            source_labels=response.data._source_labels,
            select_ai_start_ids=response.data._select_ai_start_ids,
            select_ai_start_token=response.data._select_ai_start_token,
        )
        if response.data is not None
        else None,
        error_messages=response.error_messages,
        warning_messages=response.warning_messages,
    )


async def _retrieve(
    request: GraphSearchRequest, operation: Operation, kb: str | None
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

    if operation != "search" or request.mode == "browse" or request.cursor:
        return await _execute_search(request, operation, kb)

    # 質問の安全確認を通した検索だけを記録する。図を開く、展開するなどの操作は含めない。
    started = perf_counter()
    run_id = new_trace_id()
    recorder = RunRecorder(
        surface="graph", settings=get_settings(), store=RunHistoryStore(OracleClient())
    )
    try:
        response = await _execute_search(request, operation, kb)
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
        if kb is None and request.profile_id:
            recorder.graph_proof = graph_run_proof.capture(result, request.kb_ids)
        recorder.conditions = {
            "mode": request.mode,
            "strategy": result.strategy,
            "requested_strategy": request.strategy,
            "fallback_reason": result.fallback_reason,
            "nodes": len(result.nodes),
            "edges": len(result.edges),
            "evidence": len(result.evidence),
            "paths": len(result.paths),
            "max_hops": max((len(path.edges) for path in result.paths), default=0),
            "partial": result.partial,
            "truncated": result.truncated,
            "diagnostics": _diagnostics(result).model_dump(),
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


def _details(graph: AuthorizedGraph, result: GraphSearchResult) -> GraphSearchResult:
    # 詳細は閲覧画面だけに添える。順位、回答、エクスポートには渡さない。
    if graph.partial or result.partial:
        return result
    visible = {row.id: row for row in (*result.nodes, *result.edges)}
    sources = {ref.id for ref in result.evidence}
    ranges = {}
    for kind, items in (("n", graph.nodes), ("e", graph.edges)):
        for item in items:
            span = getattr(item, "description_range", None)
            if span is None:
                continue
            key = _id(item, kind, item.item_id)
            row = visible.get(key)
            if row and span.source_id in row.evidence_ids and span.source_id in sources:
                ranges[key] = span
    assessments = {}
    edges = {row.id: row for row in result.edges}
    for edge in graph.edges:
        detail = getattr(edge, "assessment", None)
        if detail is None:
            continue
        key = _id(edge, "e", edge.item_id)
        link = edges.get(key)
        if (
            not link
            or link.same_identity
            or link.source != _id(edge, "n", edge.source_id)
            or link.target != _id(edge, "n", edge.target_id)
        ):
            continue
        if detail.condition is None or (
            detail.condition.source_id in link.evidence_ids
            and detail.condition.source_id in sources
        ):
            assessments[key] = detail
    display = result.model_copy(update={"description_ranges": ranges, "assessments": assessments})
    if not getattr(graph, "labels", None):
        return display
    # 同じ原文でも KB と公開版をまたいで名称を流用しない。ページ外の出典は渡さない。
    evidence = {ref.id: ref for ref in result.evidence}
    labels = {}
    for entry in (*graph.nodes, *graph.edges):
        for source in entry.evidence:
            ids = (source.document_id, source.chunk_set_id, source.chunk_id)
            key = _id(entry, "s", *ids)
            ref = evidence.get(key)
            identity = (entry.knowledge_base_id, entry.build_id, *ids)
            label = graph.labels.get(identity)
            if (
                label
                and ref
                and (ref.kb_id, ref.build_id, ref.document_id, ref.chunk_set_id, ref.chunk_id)
                == identity
                and ref.text == source.text
                and tuple(ref.element_ids) == source.element_ids
            ):
                labels[key] = label
    display._source_labels = labels
    return display


def _diagnostics(result: GraphSearchResult) -> GraphDiagnostics:
    # 先頭ページに表示する各実体・関係からの参照を数える。KB と版をまたいで同一視しない。
    refs = [ref for item in (*result.nodes, *result.edges) for ref in item.evidence_ids]
    return GraphDiagnostics(
        seeds=result._seed_count,
        duplicate_refs=len(refs) - len(set(refs)),
        stops=sorted(result._stops),
        generation_calls=result._generation_calls,
        embedding_calls=result._embedding_calls,
    )


async def _execute_search(
    request: GraphSearchRequest, operation: Operation, kb: str | None
) -> ApiResponse[GraphSearchResult]:
    if request.cursor and request.strategy in ("vector", "hybrid", "select_ai"):
        raise HTTPException(422, "この検索方法では続きを取得できません。")
    if request.strategy in ("vector", "hybrid"):
        if kb is not None or operation != "search" or request.mode != "question":
            raise HTTPException(422, "検索・回答プロファイルの質問で指定してください。")
        return await _semantic(request)
    if request.strategy == "select_ai":
        if kb is not None or operation != "search" or request.mode != "question":
            raise HTTPException(422, "検索・回答プロファイルの質問で指定してください。")
        return await _plan(request)

    def run(conn: OracleConnectionProtocol) -> GraphSearchResult:
        keys = _resolve(conn, request, kb)
        graph = load_authorized_graph(conn, knowledge_base_ids=keys)
        snapshot = graph
        fixed = request.strategy in ("sql", "pgq")
        if fixed:
            if operation != "search" or request.mode == "browse":
                raise HTTPException(422, "質問またはエンティティの検索で指定してください。")
            if request.strategy == "pgq" and not pgq_available(conn):
                raise HTTPException(503, "SQL/PGQ を利用できません。検索方法を変更してください。")
            graph = adjacency(conn, graph, "pgq" if request.strategy == "pgq" else "sql")
        result = page(
            graph, request, operation, keys, secret=get_settings().app_service_token_secret
        )
        if fixed:
            result = result.model_copy(update={"strategy": request.strategy})
        _verify_snapshot(conn, request, kb, keys, snapshot)
        return _details(snapshot, result)

    return await _read(run)


@router.post("/search")
async def search(request: GraphSearchRequest) -> ApiResponse[GraphDisplayResult]:
    return await _explore(request, "search")


@router.post("/neighbors")
async def neighbors(request: GraphSearchRequest) -> ApiResponse[GraphDisplayResult]:
    return await _explore(request, "neighbors")


@router.post("/paths")
async def paths(request: GraphSearchRequest) -> ApiResponse[GraphDisplayResult]:
    return await _explore(request, "paths")


@kb_router.post("/search")
async def kb_search(
    knowledge_base_id: str, request: GraphSearchRequest
) -> ApiResponse[GraphDisplayResult]:
    return await _explore(request, "search", knowledge_base_id)


@kb_router.post("/neighbors")
async def kb_neighbors(
    knowledge_base_id: str, request: GraphSearchRequest
) -> ApiResponse[GraphDisplayResult]:
    return await _explore(request, "neighbors", knowledge_base_id)


@kb_router.post("/paths")
async def kb_paths(
    knowledge_base_id: str, request: GraphSearchRequest
) -> ApiResponse[GraphDisplayResult]:
    return await _explore(request, "paths", knowledge_base_id)


async def _plan(request: GraphSearchRequest) -> ApiResponse[GraphSearchResult]:
    def load(conn: OracleConnectionProtocol) -> tuple[list[str], AuthorizedGraph]:
        keys = _resolve(conn, request, None)
        graph = load_authorized_graph(conn, knowledge_base_ids=keys)
        if keys != _resolve(conn, request, None):
            raise KeyError
        return keys, graph

    snapshot = await _read(load)
    assert snapshot.data is not None
    keys, graph = snapshot.data
    policy = policy_for(keys)
    failure = "unavailable" if policy else "disabled"
    try:
        outcome = (
            await generate(
                graph, request, policy, still_current=lambda conn: load(conn) == (keys, graph)
            )
            if policy
            else None
        )
    except TimeoutError:
        outcome = None
        failure = "timeout"

    def finalize(conn: OracleConnectionProtocol) -> GraphSearchResult:
        # モデルを待つ間に所属・原文・公開版が変わった場合は、古い結果を返さない。
        current_keys, current = load(conn)
        if current_keys != keys or current != graph or policy != policy_for(current_keys):
            reason = "changed"
        elif outcome is not None:
            result = _details(current, outcome.result)
            if outcome.fallback_reason:
                return result.model_copy(update={"fallback_reason": outcome.fallback_reason})
            return result.model_copy(update={"strategy": "select_ai"})
        else:
            reason = failure
        result = search_graph(current, request).model_copy(update={"fallback_reason": reason})
        _verify_snapshot(conn, request, None, current_keys, current)
        return _details(current, result)

    response = await _read(finalize)
    if response.data is not None:
        # 専用スレッドの結果が返らなければ予約の有無から呼出回数を推測しない。
        response.data._generation_calls = (
            outcome.model_calls if outcome is not None else (None if policy else 0)
        )
    return response


async def _semantic(request: GraphSearchRequest) -> ApiResponse[GraphSearchResult]:
    settings = get_settings()
    model = settings.oci_genai_embedding_model.strip()

    def load(
        conn: OracleConnectionProtocol,
    ) -> tuple[list[str], AuthorizedGraph, tuple[graph_vectors.VectorSource, ...]]:
        keys = _resolve(conn, request, None)
        graph = load_authorized_graph(conn, knowledge_base_ids=keys)
        targets = graph_vectors.sources(conn, graph, model) if settings.graph_vector_enabled else ()
        if keys != _resolve(conn, request, None):
            raise KeyError
        return keys, graph, targets

    initial = await _read(load)
    assert initial.data is not None
    keys, graph, targets = initial.data
    vector: list[float] = []
    calls: int | None = 0
    if targets:
        try:
            client = OciGenAiClient(settings)
            vector = (await client.embed([request.question], input_type="SEARCH_QUERY"))[0]
            calls = client.embedding_requests
        except Exception:
            # タイムアウトした SDK の処理はまだ継続していることがある。
            calls = None
            vector = []

    def fallback(conn: OracleConnectionProtocol) -> GraphSearchResult:
        # ベクトル表の読取に失敗した接続の結果を再利用しない。
        allowed = _resolve(conn, request, None)
        visible = load_authorized_graph(conn, knowledge_base_ids=allowed)
        result = search_graph(visible, request).model_copy(
            update={"fallback_reason": "vector_read"}
        )
        _verify_snapshot(conn, request, None, allowed, visible)
        return _details(visible, result)

    def finalize(conn: OracleConnectionProtocol) -> GraphSearchResult:
        current_keys, current, live = load(conn)
        if not get_settings().graph_vector_enabled:
            reason = "disabled"
        elif (
            current_keys != keys
            or current != graph
            or targets != live
            or model != get_settings().oci_genai_embedding_model.strip()
        ):
            reason = "changed"
        elif not targets:
            reason = "incompatible"
        elif not vector:
            reason = "embedding"
        else:
            try:
                ranking = graph_vectors.ranks(
                    conn,
                    current,
                    targets,
                    vector,
                    dimension=settings.oci_genai_embedding_dim,
                    minimum=settings.rag_min_similarity,
                    limit=settings.rag_retrieval_query_limit,
                    weights=settings.rag_rrf_method_ratio,
                    k=settings.rag_rrf_k,
                )
            except (ValueError, OverflowError):
                reason = "incompatible"
            else:
                result = search_graph(current, request, ranking=ranking)
                _verify_snapshot(conn, request, None, current_keys, current)
                return _details(current, result)
        result = search_graph(current, request).model_copy(update={"fallback_reason": reason})
        _verify_snapshot(conn, request, None, current_keys, current)
        return _details(current, result)

    try:
        response = await _read(finalize)
    except (DatabaseReadFailedError, DatabaseReadTimeoutError, DatabaseUnavailableError):
        response = await _read(fallback)
    if response.data is not None:
        response.data._embedding_calls = calls
    return response


async def _export(body: ExportScope, kb: str | None = None) -> ApiResponse[GraphSearchResult]:
    request = GraphSearchRequest(profile_id=body.profile_id, kb_ids=body.kb_ids)

    def run(conn: OracleConnectionProtocol) -> GraphSearchResult:
        keys = _resolve(conn, request, kb)
        graph = load_authorized_graph(conn, knowledge_base_ids=keys)
        try:
            result = select_export(graph, body)
        except ExportChanged as exc:
            raise HTTPException(409, "表示している図を読み直してください。") from exc
        _verify_snapshot(conn, request, kb, keys, graph)
        return result

    success = False
    try:
        response = await _read(run)
        success = True
        return response
    finally:
        context = current_audit_request_context()
        logging.getLogger(__name__).info(
            "graph_export request_id=%s user_id_hash=%s scope=%s format=%s count=%d authorized=%s",
            context.request_id,
            context.user_id_hash,
            "kb" if kb else "profile",
            body.format,
            len(body.items),
            success,
        )


@router.get("/runs/{run_id}/evidence")
async def graph_run_evidence(http_request: Request, run_id: str) -> ApiResponse[GraphSearchResult]:
    principal = current_principal(http_request)
    if not all(principal.has_permission(p) for p in (MENU_HISTORY, MENU_GRAPH_SEARCH)):
        raise HTTPException(403, "実行履歴と Graph 検索の権限が必要です。")
    row = await RunHistoryStore(OracleClient()).get_run(run_id)
    missing = HTTPException(404, "現在の閲覧範囲では検索時の根拠を確認できません。")
    if not row or row.get("surface") != "graph" or row.get("status") != "success":
        raise missing
    profile = row.get("search_answer_profile_id")
    stages = row.get("stages_json")
    if (
        not isinstance(profile, str)
        or not profile
        or not isinstance(stages, dict)
        or not stages.get("graph_proof")
    ):
        raise missing

    def run(conn: OracleConnectionProtocol) -> GraphSearchResult:
        proof = graph_run_proof.parse(stages["graph_proof"])
        keys = proof.select(list(get_profile_scope(conn, profile)))
        if not keys:
            raise KeyError
        request = GraphSearchRequest(
            profile_id=profile, kb_ids=keys if proof.selected is not None else None
        )
        graph = load_authorized_graph(conn, knowledge_base_ids=keys)
        result = graph_run_proof.restore(graph, proof)
        _verify_snapshot(conn, request, None, keys, graph)
        return result

    return await _read(run)


@router.post("/export")
async def export_graph(request: ExportScope) -> ApiResponse[GraphSearchResult]:
    return await _export(request)


@kb_router.post("/export")
async def export_kb_graph(
    knowledge_base_id: str, request: ExportScope
) -> ApiResponse[GraphSearchResult]:
    return await _export(request, knowledge_base_id)


@router.post("/citations")
async def search_citations(
    http_request: Request, request: ManualCitation | CitationQuestion
) -> ApiResponse[CitationResult]:
    enforce_rate_limit("search", http_request)
    settings = get_settings()
    timeout = settings.db_read_timeout_seconds
    if isinstance(request, CitationQuestion):
        timeout += settings.graph_select_ai_timeout_seconds
    return ApiResponse(
        data=await read_or_raise(
            lambda: citations(request), timeout_seconds=timeout, log_label="graph_citations"
        )
    )


@router.post("/citations/suggestions")
async def cross_kb_suggestions(
    http_request: Request, request: ManualCitation
) -> ApiResponse[Suggestions]:
    enforce_rate_limit("search", http_request)
    return ApiResponse(
        data=await read_or_raise(
            lambda: suggest(request),
            timeout_seconds=get_settings().db_read_timeout_seconds,
            log_label="graph_cross_kb_suggestions",
        )
    )
