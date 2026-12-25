"""プロファイルと KB の Wiki から同じ公開済みの索引・原文を読む。

検索ボタンの 1 回（``GET …/search/stream``）だけを実行履歴に Wiki 検索として残す（#6128）。処理の
経過は RAG 検索と同じ仕組みで記録し、配信の最初に実行の id を送る（#6247）。ページ送り・図の操作・
図内検索の読み出し（``GET …/search``）は残さない。
"""

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from time import perf_counter
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pr_backend_core.graph_display import GRAPH_DISPLAY_NODES_LIMIT
from pr_backend_core.observability.tracing import operation_trace

from app.clients.oracle import OracleClient
from app.clients.oracle_run_history import RunHistoryStore
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.rag.answer_failure import describe_answer_failure
from app.rag.file_review import ensure_selection_within_limit
from app.rag.observability import new_trace_id
from app.rag.request_context import current_audit_request_context
from app.rag.run_history import RunRecorder
from app.rag.trace_bodies import capture_trace_bodies, trace_body_capture
from app.rag.trace_store import (
    AnswerTrace,
    TraceSnapshot,
    operation_trace_parent,
    run_trace_snapshot,
    trace_snapshot,
)
from app.rag.wiki_explorer import WikiExplorer
from app.rag.wiki_models import WikiRelation
from app.schemas.common import ApiResponse
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.schemas.search import RetrievedChunk
from app.schemas.wiki_graph import (
    GraphDisplay,
    WikiConnectionQuery,
    WikiDocumentGraph,
    WikiGraphDocumentCount,
    WikiGraphLocation,
    WikiGraphOverview,
    WikiGraphTreePage,
    WikiNeighborhood,
    WikiNeighborhoodQuery,
    WikiOriginal,
    WikiRelationGroups,
    WikiSearchHits,
    WikiSearchScope,
    WikiUnitConnections,
)

logger = logging.getLogger(__name__)
STREAM_ERROR_MESSAGE = "Wiki の検索中にエラーが発生しました。"

profile_router = APIRouter()
Offset = Annotated[int, Query(ge=0)]
PageSize = Annotated[int, Query(ge=1, le=100)]
# 図に足す数。画面は共通の設定（`PLATFORM_GRAPH_DISPLAY_*`）の値を `scope` で受け取って送る。
FigureSize = Annotated[int, Query(ge=1, le=GRAPH_DISPLAY_NODES_LIMIT)]
# 関係は単位ごとに 1 回で取り切る（画面でページ送り・絞り込みをする。#5916）。
RelationPageSize = Annotated[int, Query(ge=1, le=500)]
# 単位・章節の ID（sha256 の 16 進）。
NodeId = Annotated[str, Query(min_length=64, max_length=64, pattern="^[a-f0-9]+$")]
# 検索を絞るファイル（同じ名前のパラメーターを繰り返す。#7187）。
Documents = Annotated[list[Annotated[str, Query(min_length=1, max_length=128)]] | None, Query()]
ScopeDependency = Callable[..., Awaitable[WikiExplorer]]
# 実行履歴に残す上位の原文の数（#6128）。
RECORDED_HITS = 10


def _documents(values: list[str] | None) -> list[str]:
    documents = list(dict.fromkeys(values or ()))
    ensure_selection_within_limit(len(documents))
    return documents


async def _read[T](load: Callable[[], Awaitable[T]]) -> T:
    async def read_visible() -> T:
        try:
            return await load()
        except KeyError as exc:
            raise HTTPException(404, "対象が見つかりません。") from exc

    return await read_or_raise(
        read_visible,
        timeout_seconds=get_settings().db_read_timeout_seconds,
        log_label="wiki_explorer",
    )


@profile_router.get("/profiles-for-kb/{kb_id}")
async def chat_profiles(kb_id: str) -> ApiResponse[list[KnowledgeBaseRef]]:
    rows = await _read(OracleClient().search_answer_profile_targets)
    return ApiResponse(
        data=[
            KnowledgeBaseRef(id=row.id, name=row.name)
            for row in rows
            if any(k.id == kb_id for k in row.knowledge_bases)
        ]
    )


async def profile_scope(scope_id: str, kb: str | None = None) -> WikiExplorer:
    return await _read(lambda: WikiExplorer.for_profile(OracleClient(), scope_id, kb))


async def kb_scope(scope_id: str) -> WikiExplorer:
    oracle = OracleClient()
    kb = await _read(lambda: oracle.knowledge_base_ref(scope_id))
    if kb is None:
        raise HTTPException(404, "ナレッジベースが見つかりません。")
    return WikiExplorer(oracle, [kb], get_settings())


@profile_router.get("/runs/{run_id}/trace")
async def run_trace(run_id: str) -> ApiResponse[TraceSnapshot]:
    """Wiki 検索の実行（配信の `run` の trace_id）の処理の経過（RAG 検索と同じ。#6247）。

    実行履歴の行があれば、その見え方で開いて読む。まだ無い（実行中）ときは、表を実行の id で引く
    （system_admin 以外は自分が実行した span だけ）。
    """
    oracle = OracleClient()
    row = await RunHistoryStore(oracle).get_run(run_id)
    if row is not None:
        return ApiResponse(data=await run_trace_snapshot(oracle, row))
    return ApiResponse(
        data=await trace_snapshot(None, target_id=run_id, terminal=None, lookup_operation_id=run_id)
    )


@capture_trace_bodies
async def _recorded_search(
    scope: WikiExplorer,
    question: str,
    offset: int,
    limit: int,
    run_id: str,
    documents: Sequence[str] = (),
) -> WikiSearchHits:
    """検索して、実行履歴に Wiki 検索の 1 件を残す（#6128）。記録の失敗は検索を止めない。

    残すのは質問・プロファイル・KB の範囲・該当件数・所要時間・状態・処理の経過（共通の span の表の
    trace id と利用量。#6247）と、上位の原文（unit id・題名・ファイル名）。原文は保存した根拠と同じ
    形（``chunk_id`` に unit id）で持ち、詳細は見る人の今の権限で文書を確かめ直す。図の状態は残さ
    ない。
    """
    trace = AnswerTrace(run_id, owner_user_uuid=current_audit_request_context().user_uuid)
    trace.run_id = run_id
    recorder = RunRecorder(
        surface="wiki",
        settings=scope.settings,
        store=RunHistoryStore(scope.oracle),
        conditions={
            "knowledge_bases": [kb.model_dump() for kb in scope.knowledge_bases],
            "files": len(documents),
        },
        trace_source=trace.record,
        usage_source=trace.model_usage,
    )
    started_at = perf_counter()
    with (
        trace_body_capture(),
        # 画面の要求の HTTP の span（ブラウザの traceparent）を親にせず、新しい trace を始める
        # （RAG 検索と同じ）。
        operation_trace_parent() as links,
        operation_trace(
            "rag.wiki_search", operation_id=run_id, listener=trace.listener(), links=links
        ),
    ):
        try:
            hits = await scope.search(question, offset, limit, documents=documents)
        except Exception as exc:
            # 実行を確定して（root の span を閉じる）、失敗の実行として残す。
            await recorder.record(
                run_id=run_id,
                question=question,
                search_answer_profile_id=scope.profile_id,
                answer_generated=False,
                status="error",
                elapsed_ms=(perf_counter() - started_at) * 1000,
                error=exc,
            )
            raise
        recorder.conditions = {**(recorder.conditions or {}), "total": hits.total}
        await recorder.record(
            run_id=run_id,
            question=question,
            search_answer_profile_id=scope.profile_id,
            answer_generated=False,
            status="success",
            elapsed_ms=(perf_counter() - started_at) * 1000,
            citations=[
                # ponytail: 順位は並び順で持つ（score は使わない）。
                RetrievedChunk(
                    document_id=hit.document_id,
                    chunk_id=hit.id,
                    text=hit.label,
                    score=0.0,
                    file_name=hit.document_name,
                )
                for hit in hits.items[:RECORDED_HITS]
            ],
        )
    return hits.model_copy(update={"run_id": run_id})


def _sse_event(event: str, data: object) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


async def _search_events(
    scope: WikiExplorer, question: str, offset: int, limit: int, documents: Sequence[str] = ()
) -> AsyncIterator[str]:
    """最初に実行の id（`run`）を送り、結果（`result`）か失敗（`error`）で終える。

    処理の経過は配信では送らず、画面が `GET /wiki-search/runs/{trace_id}/trace` で読む（RAG 検索の
    配信と同じ分け方。#6247）。
    """
    run_id = new_trace_id()
    yield _sse_event("run", {"trace_id": run_id})
    try:
        hits = await _recorded_search(scope, question, offset, limit, run_id, documents)
    except HTTPException as exc:
        yield _sse_event(
            "error",
            {"trace_id": run_id, "message": str(exc.detail), "status": exc.status_code},
        )
        return
    except Exception as exc:
        # 応答を始めた後なので共通の例外ハンドラーを通らない。traceback をここで残す。
        logger.exception(
            "wiki_search_stream_failed",
            extra={"trace_id": run_id, "exception_type": type(exc).__name__},
        )
        failure = describe_answer_failure(exc, STREAM_ERROR_MESSAGE)
        yield _sse_event("error", {"trace_id": run_id, **failure.event_fields()})
        return
    yield _sse_event("result", hits.model_dump(mode="json"))
    yield _sse_event("done", {"trace_id": run_id})


def explorer_router(scope_dependency: ScopeDependency) -> APIRouter:
    router = APIRouter()
    resolve_scope = Depends(scope_dependency)

    @router.get("/scope")
    async def scope_info(
        scope: WikiExplorer = resolve_scope,
    ) -> ApiResponse[WikiSearchScope]:
        settings = get_settings()
        return ApiResponse(
            data=WikiSearchScope(
                knowledge_bases=scope.knowledge_bases,
                selection_limit=settings.rag_wiki_selection_max_units,
                file_limit=settings.rag_file_review_max_files,
                graph_display=GraphDisplay(
                    initial_nodes=settings.graph_display_initial_nodes,
                    expand_nodes=settings.graph_display_expand_nodes,
                    max_nodes=settings.graph_display_max_nodes,
                ),
            )
        )

    @router.get("/search")
    async def search(
        q: Annotated[str, Query(min_length=1, max_length=8000)],
        scope: WikiExplorer = resolve_scope,
        offset: Offset = 0,
        limit: PageSize = 25,
        document: Documents = None,
    ) -> ApiResponse[WikiSearchHits]:
        """ページ送り・図内検索・KB の範囲の読み出し（実行履歴に残さない）。"""
        if not q.strip():
            raise HTTPException(422, "質問を入力してください。")
        documents = _documents(document)
        return ApiResponse(data=await scope.search(q.strip(), offset, limit, documents=documents))

    @router.get("/search/stream")
    async def search_stream(
        q: Annotated[str, Query(min_length=1, max_length=8000)],
        scope: WikiExplorer = resolve_scope,
        offset: Offset = 0,
        limit: PageSize = 25,
        document: Documents = None,
    ) -> StreamingResponse:
        """検索ボタンの 1 回。プロファイルの範囲だけにあり、実行履歴に残す（#6128・#6247）。"""
        if not q.strip():
            raise HTTPException(422, "質問を入力してください。")
        if not scope.profile_id:
            raise HTTPException(404, "対象が見つかりません。")
        return StreamingResponse(
            _search_events(scope, q.strip(), offset, limit, _documents(document)),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @router.get("/documents")
    async def documents(
        scope: WikiExplorer = resolve_scope,
        offset: Offset = 0,
        limit: Annotated[int, Query(ge=1, le=25)] = 25,
    ) -> ApiResponse[WikiGraphOverview]:
        data = await _read(lambda: scope.graph.overview(scope.ids, offset=offset, limit=limit))
        return ApiResponse(data=WikiGraphOverview(**data))

    @router.get("/document-count")
    async def document_count(
        scope: WikiExplorer = resolve_scope,
    ) -> ApiResponse[WikiGraphDocumentCount]:
        return ApiResponse(
            data=WikiGraphDocumentCount(
                **await _read(lambda: scope.graph.document_count(scope.ids))
            )
        )

    @router.get("/documents/{document_id}/tree")
    async def tree(
        document_id: str,
        scope: WikiExplorer = resolve_scope,
        parent: str | None = None,
        offset: Offset = 0,
        limit: FigureSize = 25,
    ) -> ApiResponse[WikiGraphTreePage]:
        data = await _read(
            lambda: scope.graph.children(
                scope.ids, document_id, parent_id=parent, offset=offset, limit=limit
            )
        )
        return ApiResponse(data=WikiGraphTreePage(**data))

    @router.get("/units/{unit_id}")
    async def original(
        unit_id: str, scope: WikiExplorer = resolve_scope
    ) -> ApiResponse[WikiOriginal]:
        return ApiResponse(data=await _read(lambda: scope.original(unit_id)))

    @router.get("/units/{unit_id}/relations")
    async def relations(
        unit_id: str,
        scope: WikiExplorer = resolve_scope,
        relation: WikiRelation | None = None,
        direction: Literal["outgoing", "incoming"] | None = None,
        offset: Offset = 0,
        limit: RelationPageSize = 6,
    ) -> ApiResponse[WikiRelationGroups]:
        data = await _read(
            lambda: scope.graph.relations(
                scope.ids,
                unit_id,
                offset,
                limit,
                relation=relation,
                direction=direction,
                grouped=True,
            )
        )
        return ApiResponse(data=WikiRelationGroups(**data))

    @router.get("/document-graph")
    async def document_graph(
        scope: WikiExplorer = resolve_scope,
        document: str | None = None,
        offset: Offset = 0,
        limit: FigureSize = 25,
    ) -> ApiResponse[WikiDocumentGraph]:
        """参照の多い順の文書と、その間の参照（``document`` はその文書の参照の相手）。"""
        data = await _read(
            lambda: scope.graph.document_graph(
                scope.ids, offset=offset, limit=limit, document=document
            )
        )
        return ApiResponse(data=WikiDocumentGraph(**data))

    @router.post("/neighborhood")
    async def neighborhood(
        payload: WikiNeighborhoodQuery, scope: WikiExplorer = resolve_scope
    ) -> ApiResponse[WikiNeighborhood]:
        """検索に当たった単位と、その直接の隣を 1 回で返す（検索の図。#7177）。"""
        data = await _read(lambda: scope.graph.neighborhood(scope.ids, payload.unit_ids))
        return ApiResponse(data=WikiNeighborhood(**data))

    @router.post("/connections")
    async def connections(
        payload: WikiConnectionQuery, scope: WikiExplorer = resolve_scope
    ) -> ApiResponse[WikiUnitConnections]:
        """図にある単位の間の関係と、文書の間の参照（ID が多いので本文で受け取る）。"""
        units, documents = await _read(
            lambda: asyncio.gather(
                scope.graph.connections(scope.ids, payload.unit_ids),
                scope.graph.document_links(scope.ids, payload.document_ids),
            )
        )
        return ApiResponse(data=WikiUnitConnections(connections=units, document_links=documents))

    @router.get("/documents/{document_id}/locate")
    async def locate(
        document_id: str, node: NodeId, scope: WikiExplorer = resolve_scope
    ) -> ApiResponse[WikiGraphLocation]:
        """文書の直下から節点までの段と各段の位置（図内検索で当たった単位へ開く）。"""
        data = await _read(lambda: scope.graph.locate(scope.ids, document_id, node))
        return ApiResponse(data=WikiGraphLocation(**data))

    return router
