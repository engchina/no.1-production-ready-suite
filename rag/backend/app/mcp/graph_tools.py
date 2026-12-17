"""公開版と原文を呼び出しごとに読み直す Graph の読み取り専用ツール。"""

from time import monotonic
from typing import Annotated, Literal

from fastapi import HTTPException, Request
from pr_backend_core.mcp import McpTool
from pr_backend_core.source_text import SOURCE_TEXT_RESPONSE_BUDGET_TOKENS, read_source_window
from pr_backend_core.token_estimate import estimate_input_tokens
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.clients.graph_authorized import (
    AuthorizedEdge,
    AuthorizedGraph,
    AuthorizedNode,
    get_profile_scope,
    load_authorized_graph,
)
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.mcp import MCP_OUTPUT_SCHEMA_VERSION
from app.mcp.file_selection import FileSelection
from app.mcp.profile_scope import ProfileScope, check_search, within_profile_scope
from app.rag.file_review import scoped_filters
from app.rag.graph_search import SearchLimits, _Index, search_graph
from app.rag.input_guardrail import check_question_text
from app.rag.rate_limit import enforce_rate_limit
from app.schemas.graph_search import (
    GraphEdge,
    GraphEvidence,
    GraphNode,
    GraphPath,
    GraphSearchRequest,
    Operation,
)
from app.security.permissions import MENU_GRAPH_SEARCH

Key = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]


class Scope(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    file_selection: FileSelection | None = Field(
        default=None, description="利用者が選んだ探索の範囲。原文を除く指定は経路にも適用する。"
    )
    search_answer_profile_id: Key = Field(description="探索する検索・回答プロファイルの ID。")
    knowledge_base_ids: list[Key] | None = Field(
        default=None,
        max_length=100,
        description="対象を絞るときの KB の ID。省略時はプロファイルの参照先。",
    )


class Search(Scope):
    query: str = Field(min_length=1, max_length=4096, description="利用者の質問または実体の名前。")
    mode: Literal["question", "entity"] = "question"
    limit: int = Field(default=10, ge=1, le=30, strict=True)
    max_hops: int = Field(default=2, ge=0, le=4, strict=True)


class Entity(Scope):
    node_id: Key = Field(description="探索結果のノード ID。")


class Neighbors(Entity):
    direction: Literal["both", "out", "in"] = "both"
    limit: int = Field(default=10, ge=1, le=30, strict=True)


class Paths(Scope):
    source_id: Key = Field(description="起点のノード ID。")
    target_id: Key = Field(description="終点のノード ID。")
    direction: Literal["both", "out", "in"] = "both"
    max_hops: int = Field(default=2, ge=1, le=4, strict=True)


class Evidence(Scope):
    evidence_id: Key = Field(description="ノードまたは関係の evidence_ids に含まれる ID。")
    offset: int = Field(
        default=0, ge=0, strict=True, description="原文の続きを読むときの next_offset。"
    )


class Result(BaseModel):
    schema_version: int = MCP_OUTPUT_SCHEMA_VERSION
    nodes: list[GraphNode] = Field(default_factory=list)
    edges: list[GraphEdge] = Field(default_factory=list)
    paths: list[GraphPath] = Field(default_factory=list)
    evidence: GraphEvidence | None = None
    next_offset: int | None = None
    partial: bool = False
    truncated: bool = False


def _check(scope: ProfileScope | None, args: Scope) -> None:
    check_search(scope, args.search_answer_profile_id, args.knowledge_base_ids or [])


def _within_files(graph: AuthorizedGraph, selection: FileSelection | None) -> AuthorizedGraph:
    if selection is None:
        return graph
    # このツールでは回答を生成しない。必須資料の指定は探索する範囲を狭めない。
    include, exclude = set(selection.include), set(selection.exclude)

    def visible(item: AuthorizedNode | AuthorizedEdge) -> bool:
        # 一部の出典だけを落とすと、集約した名前や関係から外した資料が分かる。
        return bool(item.evidence) and all(
            ref.document_id not in exclude and (not include or ref.document_id in include)
            for ref in item.evidence
        )

    nodes = tuple(n for n in graph.nodes if visible(n))
    keys = {(n.knowledge_base_id, n.build_id, n.item_id) for n in nodes}
    edges = tuple(
        e
        for e in graph.edges
        if visible(e)
        and all(
            (e.knowledge_base_id, e.build_id, end) in keys for end in (e.source_id, e.target_id)
        )
    )
    return AuthorizedGraph(nodes, edges, graph.partial)


def _read(conn: OracleConnectionProtocol, args: Scope) -> Result:
    profile = args.search_answer_profile_id
    available = get_profile_scope(conn, profile)
    requested = args.knowledge_base_ids
    keys = list(available) if requested is None else list(dict.fromkeys(requested))
    if not set(keys).issubset(available):
        raise KeyError
    selection = args.file_selection
    filters = (
        scoped_filters({}, selection.include, selection.exclude)
        if selection and (selection.include or selection.exclude)
        else {}
    )

    def load() -> AuthorizedGraph:
        # 読取上限の適用前と取得後の両方で、同じ資料の範囲を確認する。
        graph = load_authorized_graph(conn, knowledge_base_ids=keys, filters=filters)
        return _within_files(graph, selection)

    graph = load()
    request = GraphSearchRequest(profile_id=profile, kb_ids=keys)
    if (
        requested
        and len(keys) == 1
        and args.file_selection
        and len(args.file_selection.include) == 1
    ):
        request.alias_document_id = args.file_selection.include[0]
    result = Result(partial=graph.partial)
    if isinstance(args, Evidence):
        index = _Index()
        index.load(graph, request, monotonic() + SearchLimits().seconds)
        ref = index.evidence.get(args.evidence_id)
        if ref is not None:
            if args.offset >= len(ref.text):
                raise HTTPException(422, "原文の読み取り位置を確認してください。")
            window = read_source_window(ref.text, offset=args.offset, max_chars=8000)
            result.evidence = ref.model_copy(update={"text": window.text})
            result.next_offset = window.next_offset
            result.truncated = window.truncated
    else:
        operation: Operation
        if isinstance(args, Search):
            operation = "search"
            request.question = args.query
            request.mode = args.mode
            request.limit = args.limit
            request.max_hops = args.max_hops
        elif isinstance(args, Paths):
            operation = "paths"
            request.source_id = args.source_id
            request.target_id = args.target_id
            request.direction = args.direction
            request.max_hops = args.max_hops
        elif isinstance(args, Entity):
            operation = "neighbors"
            request.node_id = args.node_id
            request.max_hops = 0
            if isinstance(args, Neighbors):
                request.max_hops = 1
                request.direction = args.direction
                request.limit = args.limit
        else:
            raise TypeError
        found = search_graph(graph, request, operation=operation)
        result.nodes = found.nodes
        result.edges = found.edges
        result.paths = found.paths
        result.truncated = found.truncated
    # 対象外のファイルだけが変わっても応答は変えない。
    current = load()
    if current != graph or not set(keys).issubset(get_profile_scope(conn, profile)):
        raise KeyError
    if estimate_input_tokens(result.model_dump_json()) > SOURCE_TEXT_RESPONSE_BUDGET_TOKENS:
        return Result(partial=graph.partial, truncated=True)
    return result


def graph_tools(request: Request) -> list[McpTool]:
    async def handle(args: Scope) -> Result:
        enforce_rate_limit("search", request)
        if isinstance(args, Search):
            checked = await check_question_text(args.query, get_settings())
            if checked.backend_degraded:
                raise HTTPException(503, "質問の安全チェックを完了できませんでした。")
            if not checked.allowed or not checked.sanitized_text.strip():
                raise HTTPException(422, "質問の内容を確認してください。")
            args = args.model_copy(update={"query": checked.sanitized_text})

        async def load() -> Result:
            try:
                return await OracleClient()._run_transaction(lambda c: _read(c, args))
            except KeyError as exc:
                raise HTTPException(404, "対象が見つかりません。") from exc

        return await read_or_raise(
            load, timeout_seconds=get_settings().db_read_timeout_seconds, log_label="mcp_graph"
        )

    handler = within_profile_scope(request, handle, _check)
    definitions: list[tuple[str, str, type[Scope]]] = [
        ("rag_graph_search", "質問や名前から公開された Graph の実体と関係を探します。", Search),
        ("rag_graph_get_entity", "特定の実体とその原文の ID を確認します。", Entity),
        ("rag_graph_neighbors", "起点に直接つながる実体と関係を調べます。", Neighbors),
        ("rag_graph_find_paths", "二つの実体を結ぶ経路と関係を調べます。", Paths),
        ("rag_graph_get_evidence", "関係や実体の根拠となる原文を読みます。", Evidence),
    ]
    return [
        McpTool(
            name=name,
            description=description,
            input_model=model,
            handler=handler,
            permissions=(frozenset({MENU_GRAPH_SEARCH}),),
            output_model=Result,
        )
        for name, description, model in definitions
    ]
