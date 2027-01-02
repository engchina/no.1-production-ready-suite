"""検索・回答プロファイルの探索と KB 詳細の探索は権限も対象も分ける。"""

from collections.abc import Callable, Mapping
from dataclasses import replace
from time import perf_counter

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from app.api.errors import CodedApiError
from app.clients.graph_authorized import (
    AuthorizedGraph,
    classified_documents,
    get_profile_scope,
    load_authorized_graph,
)
from app.clients.graph_credential import credential_problem
from app.clients.graph_job_store import GraphJobs
from app.clients.graph_query import GraphRebuildRequired
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.clients.oracle_run_history import RunHistoryStore
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag import graph_run_proof
from app.rag.file_review import ensure_selection_within_limit
from app.rag.graph_answer import _current, graph_evidence, readable
from app.rag.graph_lookup import (
    QUESTION_TIMEOUT_SECONDS,
    REBUILD_REQUIRED,
    Found,
    Named,
    Overview,
    find,
    named,
    overview,
    reach,
    same_build,
    selected,
)
from app.rag.graph_search import SearchLimits, _id, search_graph
from app.rag.input_guardrail import check_question_text
from app.rag.observability import new_trace_id
from app.rag.run_history import RunRecorder
from app.schemas.common import ApiResponse
from app.schemas.file_scope import FileCount
from app.schemas.graph_search import (
    GraphDisplayResult,
    GraphNameRequest,
    GraphSearchRequest,
    GraphSearchResult,
    GraphStop,
    Operation,
    SourceLabel,
)
from app.schemas.history import GraphDiagnostics
from app.security.dependencies import current_principal
from app.security.permissions import MENU_GRAPH_SEARCH, MENU_HISTORY

# 質問で探す原文の数と、画面に一度に出す原文の数。
_QUESTION_SOURCES = 50
_MAX_SOURCES = 100
# 画面は件数で切らず、エンティティ（経路では経路）の数だけで続きに分ける（D-7176）。
_MANY = 20_000
_DISPLAY_LIMITS = SearchLimits(fanout=_MANY, visits=_MANY, evidence=_MANY, edges=_MANY, paths=_MANY)
# 続きを出せる打ち切り。ほかの打ち切りは、読み切れなかったと知らせる。
_PAGED: dict[Operation, GraphStop] = {"search": "seeds", "neighbors": "nodes", "paths": "paths"}

router = APIRouter(prefix="/graph")
kb_router = APIRouter(prefix="/knowledge-bases/{knowledge_base_id}/graph")


class ScopeItem(BaseModel):
    id: str
    name: str


class GraphScope(BaseModel):
    knowledge_bases: list[ScopeItem]
    # 絞り込みで一度に選べるファイルの数（`RAG_FILE_REVIEW_MAX_FILES`。#7187）。
    file_limit: int


class GraphCredentialError(CodedApiError):
    """Graph の認証情報が無いか使えないため、質問を検索できない（503）。"""

    code = "GRAPH_CREDENTIAL_UNAVAILABLE"

    def __init__(self) -> None:
        super().__init__(503, "Graph の認証情報を使えないため、質問を検索できません。")


async def _read[T](
    operation: Callable[[OracleConnectionProtocol], T], timeout: float | None = None
) -> ApiResponse[T]:
    async def load() -> T:
        try:
            return await OracleClient()._run_transaction(operation)
        except KeyError as exc:
            raise HTTPException(404, "対象が見つかりません。") from exc
        except GraphRebuildRequired as exc:
            raise HTTPException(409, REBUILD_REQUIRED) from exc

    return ApiResponse(
        data=await read_or_raise(
            load,
            timeout_seconds=timeout or get_settings().db_read_timeout_seconds,
            log_label="graph_search",
        )
    )


@router.get("/profiles/{profile_id}/scope")
async def profile_scope(profile_id: str) -> ApiResponse[GraphScope]:
    def load(conn: OracleConnectionProtocol) -> GraphScope:
        scope = get_profile_scope(conn, profile_id)
        return GraphScope(
            knowledge_bases=[ScopeItem(id=key, name=name) for key, name in scope.items()],
            file_limit=get_settings().rag_file_review_max_files,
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
    only: Mapping[str, set[int]] | None = None,
) -> None:
    # 探索中の所属解除・原文の差し替え・公開版の変更は KB の一覧だけでは分からない。
    # 経路や順位にも影響するため、変わった項目だけを取り除かず結果全体を破棄する。
    if snapshot != load_authorized_graph(conn, knowledge_base_ids=keys, only=only):
        raise KeyError
    if keys != _resolve(conn, request, kb):
        raise KeyError


async def _explore(
    request: GraphSearchRequest, operation: Operation, kb: str | None = None
) -> ApiResponse[GraphDisplayResult]:
    response = await _retrieve(request, operation, kb)
    return ApiResponse(
        data=GraphDisplayResult(
            **dict(response.data),
            source_labels=response.data._source_labels,
            unbuilt_kb_ids=response.data._unbuilt,
            total=response.data._total,
            next_limit=response.data._next_limit,
            files=response.data._files,
            max_nodes=get_settings().graph_display_max_nodes,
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
        raise HTTPException(422, "質問を入力してください。")
    if operation == "search" and request.mode != "browse":
        checked = await check_question_text(request.question, get_settings())
        if checked.backend_degraded:
            raise HTTPException(503, "質問の安全チェックを完了できませんでした。")
        if not checked.allowed or not checked.sanitized_text.strip():
            raise HTTPException(422, "質問の内容を確認してください。")
        request = request.model_copy(update={"question": checked.sanitized_text})
    if (request.document_ids or request.filters) and operation != "search":
        raise HTTPException(422, "隣と経路は、ファイルと分類で絞れません。")
    request = request.model_copy(update={"document_ids": list(dict.fromkeys(request.document_ids))})
    ensure_selection_within_limit(len(request.document_ids))
    if operation == "neighbors" and not request.node_id:
        raise HTTPException(422, "起点を選択してください。")
    if operation == "paths" and not (request.source_id and request.target_id):
        raise HTTPException(422, "起点と終点を選択してください。")

    if operation != "search" or request.mode == "browse":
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
        recorder.graph_proof = graph_run_proof.capture(result, request.kb_ids)
        recorder.conditions = {
            "mode": request.mode,
            "files": len(request.document_ids),
            "filters": request.filters,
            "strategy": result.strategy,
            "nodes": len(result.nodes),
            "edges": len(result.edges),
            "evidence": len(result.evidence),
            "paths": len(result.paths),
            "max_hops": max((len(path.edges) for path in result.paths), default=0),
            "partial": result.partial,
            "unbuilt": bool(result._unbuilt),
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
    # 詳細は閲覧画面だけに添える。順位と回答には渡さない。
    result._unbuilt = list(graph.unbuilt)
    if graph.partial or result.partial:
        return result
    if not getattr(graph, "labels", None):
        return result
    # 同じ原文でも KB と公開版をまたいで名称を流用しない。結果に無い出典は渡さない。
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
    display = result.model_copy()
    display._source_labels = labels
    return display


def _diagnostics(result: GraphSearchResult) -> GraphDiagnostics:
    # 表示する各実体・関係からの参照を数える。KB と版をまたいで同一視しない。
    refs = [ref for item in (*result.nodes, *result.edges) for ref in item.evidence_ids]
    return GraphDiagnostics(
        seeds=result._seed_count,
        duplicate_refs=len(refs) - len(set(refs)),
        stops=sorted(result._stops),
        generation_calls=0,
        embedding_calls=result._embedding_calls,
    )


def _with_sources(
    conn: OracleConnectionProtocol, keys: list[str], found: Found, result: GraphSearchResult
) -> GraphSearchResult:
    """関数が返した原文のうち今も読めるものを、近い順に足す。"""
    everywhere = {hit.document_id for hit in found.everywhere}
    # 件数は選ぶ前の当たりで数え、選択で変えない。そこに無いファイルだけ、絞った結果で数える。
    counted = {
        *found.everywhere,
        *(hit for hit in found.sources if hit.document_id not in everywhere),
    }
    hits = dict.fromkeys([*found.everywhere, *found.sources])
    current = _current(conn, [hit.chunk_id for hit in hits], {"knowledge_base_id": ",".join(keys)})
    files: dict[str, FileCount] = {}
    for hit in hits:
        if hit in counted and (chunk := readable(current, hit)):
            file = files.setdefault(
                hit.document_id, FileCount(id=hit.document_id, name=chunk.file_name, count=0)
            )
            file.count += 1
    result._files = list(files.values())
    evidence = {ref.id: ref for ref in result.evidence}
    order: list[str] = []
    for hit, head in found.sources.items():
        chunk = readable(current, hit)
        if chunk is None or len(order) >= _MAX_SOURCES:
            continue
        ref = graph_evidence(head, chunk)
        order.append(ref.id)
        evidence.setdefault(ref.id, ref)
        # 一部の KB を読めないと `_details` は名前を付けない。原文の一覧は全件に付ける。
        index = chunk.metadata.get("chunk_index")
        result._source_labels.setdefault(
            ref.id,
            SourceLabel(
                file_name=chunk.file_name, chunk_index=index if isinstance(index, int) else None
            ),
        )
    return result.model_copy(update={"evidence": list(evidence.values()), "sources": order})


def _browse(
    conn: OracleConnectionProtocol,
    request: GraphSearchRequest,
    operation: Operation,
    kb: str | None,
    keys: list[str],
) -> GraphSearchResult:
    """全体の表示・隣・経路。続きは、件数を増やした同じ要求で今の権限から読み直す（D-7176）。"""
    settings = get_settings()
    step, most = settings.graph_display_expand_nodes, settings.graph_display_max_nodes
    first = settings.graph_display_initial_nodes if operation == "search" else step
    limit = min(request.limit if "limit" in request.model_fields_set else first, most)

    def read() -> tuple[dict[str, set[int]], Overview | None, bool, AuthorizedGraph]:
        whole, truncated = None, False
        if operation == "search":
            whole = overview(
                conn,
                keys,
                limit,
                set(request.document_ids),
                classified_documents(conn, request.filters),
            )
            only = whole.only
        else:
            start = request.node_id if operation == "neighbors" else request.source_id
            only, truncated = reach(
                conn,
                keys,
                start or "",
                direction=request.direction,
                hops=request.max_hops,
                end=request.target_id if operation == "paths" else None,
                filters={},
            )
        graph = load_authorized_graph(conn, knowledge_base_ids=keys, only=only)
        return only, whole, truncated, graph

    only, whole, truncated, graph = same_build(
        conn, keys, read, lost=lambda value: operation != "search" and not value[0]
    )
    # 隣は起点を除いて数える。経路は経路の数で分け、エンティティは図の上限まで入れる。
    nodes = most if operation == "paths" else limit + int(operation == "neighbors")
    limits = replace(_DISPLAY_LIMITS, paths=limit) if operation == "paths" else _DISPLAY_LIMITS
    result = search_graph(
        graph,
        request.model_copy(update={"limit": nodes}),
        operation=operation,
        limits=limits,
        order=whole.order if whole else None,
    )
    _verify_snapshot(conn, request, kb, keys, graph, only)
    result = _details(graph, result)
    paged = _PAGED[operation]
    result.truncated = truncated or bool(result._stops - {paged})
    waiting = whole.waiting if whole else 0
    if result._total is not None:
        result._total += waiting
    if whole:
        result._files = whole.files
    if limit < most and (waiting or paged in result._stops):
        result._next_limit = min(limit + step, most)
    return result


async def _execute_search(
    request: GraphSearchRequest, operation: Operation, kb: str | None
) -> ApiResponse[GraphSearchResult]:
    question = operation == "search" and request.mode == "question"

    def run(conn: OracleConnectionProtocol) -> GraphSearchResult:
        keys = _resolve(conn, request, kb)
        if not question:
            return _browse(conn, request, operation, kb, keys)
        sources = request.limit if "limit" in request.model_fields_set else _QUESTION_SOURCES
        calls = 0

        def read() -> tuple[Found, AuthorizedGraph]:
            nonlocal calls
            found = find(
                conn,
                keys,
                request.question,
                limit=min(sources, _MAX_SOURCES),
                filters={"knowledge_base_id": ",".join(keys)},
                entity_filters={},
                documents=set(request.document_ids),
                classified=classified_documents(conn, request.filters),
            )
            calls += found.calls
            return found, load_authorized_graph(conn, knowledge_base_ids=keys, only=found.only)

        found, graph = same_build(conn, keys, read)
        # 関数が選んだ関連の高いものだけを出し、隣で埋めない。
        shown = request.model_copy(update={"limit": get_settings().graph_display_max_nodes})
        result = _details(
            graph, search_graph(graph, shown, limits=_DISPLAY_LIMITS, found=found.nodes(graph))
        )
        result = _with_sources(conn, keys, found, result)
        if found.error:
            if not result.nodes and not result.sources:
                if credential_problem(conn, found.error):
                    raise GraphCredentialError from found.error
                raise found.error
            result = result.model_copy(update={"partial": True})
        result._embedding_calls = calls
        _verify_snapshot(conn, request, kb, keys, graph, found.only)
        return result

    return await _read(run, QUESTION_TIMEOUT_SECONDS if question else None)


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
    # 質問の検索は「Graph 検索」の画面だけに置く（D-7176）。
    if request.mode != "browse":
        raise HTTPException(422, "ナレッジベースの Graph では、質問の検索を使えません。")
    return await _explore(request, "search", knowledge_base_id)


@kb_router.post("/find")
async def kb_find(
    knowledge_base_id: str, request: GraphNameRequest
) -> ApiResponse[GraphDisplayResult]:
    settings = get_settings()
    step, most = settings.graph_display_expand_nodes, settings.graph_display_max_nodes
    limit = min(request.limit or step, most)
    scope = GraphSearchRequest(mode="browse")

    def run(conn: OracleConnectionProtocol) -> GraphDisplayResult:
        keys = _resolve(conn, scope, knowledge_base_id)

        def read() -> tuple[Named, AuthorizedGraph]:
            found = named(conn, knowledge_base_id, request.name, limit, most)
            return found, load_authorized_graph(conn, knowledge_base_ids=keys, only=found.only)

        found, graph = same_build(conn, keys, read)
        shown = scope.model_copy(update={"limit": _MANY})
        result = search_graph(graph, shown, limits=_DISPLAY_LIMITS, order=found.order)
        # 関係を返さない相手は出さない。読めない関係があることが分かってしまう。
        keep = found.matched | {end for edge in result.edges for end in (edge.source, edge.target)}
        result.nodes = [node for node in result.nodes if node.id in keep]
        refs = {ref for item in (*result.nodes, *result.edges) for ref in item.evidence_ids}
        result.evidence = [ref for ref in result.evidence if ref.id in refs]
        result = _details(graph, result)
        _verify_snapshot(conn, scope, knowledge_base_id, keys, graph, found.only)
        hits = [node.id for node in result.nodes if node.id in found.matched]
        return GraphDisplayResult(
            **dict(result),
            source_labels=result._source_labels,
            unbuilt_kb_ids=result._unbuilt,
            total=len(hits) + found.waiting,
            next_limit=min(limit + step, most) if found.waiting and limit < most else None,
            max_nodes=most,
            hits=hits,
        )

    return await _read(run)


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
        only = selected(conn, keys, proof.items)
        graph = load_authorized_graph(conn, knowledge_base_ids=keys, only=only)
        result = graph_run_proof.restore(graph, proof)
        _verify_snapshot(conn, request, None, keys, graph, only)
        return result

    return await _read(run)
