"""公開済みの Wiki から、利用者が読める原文を検索する。"""

from fastapi import HTTPException, Request
from pr_backend_core.mcp import McpTool
from pr_backend_core.source_text import SOURCE_TEXT_RESPONSE_BUDGET_TOKENS, read_source_window
from pr_backend_core.token_estimate import estimate_input_tokens
from pydantic import BaseModel, ConfigDict, Field

from app.clients.oracle import OracleClient
from app.config import get_settings
from app.db_read_failures import read_or_raise
from app.mcp import MCP_OUTPUT_SCHEMA_VERSION
from app.mcp.file_selection import FileSelection
from app.mcp.profile_scope import ProfileScope, check_search, within_profile_scope
from app.rag.file_review import scoped_filters
from app.rag.input_guardrail import check_question_text
from app.rag.rate_limit import enforce_rate_limit
from app.rag.wiki_explorer import WikiExplorer
from app.rag.wiki_models import WikiPage
from app.schemas.wiki_graph import WikiSourceRef
from app.security.permissions import MENU_WIKI_SEARCH


class WikiQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    search_answer_profile_id: str = Field(
        min_length=1, max_length=128, description="検索・回答プロファイルの ID。"
    )
    query: str = Field(min_length=1, max_length=8000, description="利用者の質問。")
    offset: int = Field(default=0, ge=0, strict=True)
    limit: int = Field(default=5, ge=1, le=25, strict=True)
    file_selection: FileSelection | None = None


class Source(BaseModel):
    chunk_id: str
    text: str
    truncated: bool


class Unit(BaseModel):
    unit_id: str
    document_id: str
    document_name: str
    path: list[str]
    chunks: list[Source]


class WikiResult(BaseModel):
    schema_version: int = MCP_OUTPUT_SCHEMA_VERSION
    items: list[Unit] = Field(default_factory=list)
    next_offset: int | None = None
    truncated: bool = False


def _check(scope: ProfileScope | None, args: WikiQuery) -> None:
    check_search(scope, args.search_answer_profile_id, [])


def _changed() -> HTTPException:
    return HTTPException(409, "原文を確認できません。Wiki を検索し直してください。")


async def _search(args: WikiQuery, question: str) -> WikiResult:
    oracle = OracleClient()
    scope = await WikiExplorer.for_profile(oracle, args.search_answer_profile_id)
    files = args.file_selection or FileSelection()
    filters = scoped_filters({}, files.include, files.exclude)
    hits = await scope.search(question, args.offset, args.limit, filters=filters)
    result = WikiResult()
    if not hits.items:
        return result
    # 原文はまとめて読み、検索中の公開版や権限の変更を確かめる。案内の文は返さない。
    rows = await scope.graph.pages_by_unit(scope.ids, [hit.id for hit in hits.items])
    refs = []
    pages: list[WikiPage] = []
    for hit in hits.items:
        row = rows.get(hit.id)
        if not row:
            raise _changed()
        page: WikiPage = row["page"]
        unit = page.unit
        if (
            unit.unit_id != hit.id
            or unit.document_id != hit.document_id
            or (files.include and unit.document_id not in files.include)
            or unit.document_id in files.exclude
            or not unit.source_chunk_ids
        ):
            raise _changed()
        refs.append(WikiSourceRef(unit_id=hit.id, source_hash=unit.source_hash))
        pages.append(page)
    current = await WikiExplorer.for_profile(oracle, args.search_answer_profile_id)
    if set(scope.ids.split(",")) != set(current.ids.split(",")):
        raise _changed()
    chunks = {chunk.chunk_id: chunk for chunk in await current.selected(refs, filters)}
    # ページ送りの情報も含めて応答量を見積もる。
    result.next_offset = hits.total
    for page in pages:
        unit = page.unit
        item = Unit(
            unit_id=unit.unit_id,
            document_id=unit.document_id,
            document_name=rows[unit.unit_id]["document_name"],
            path=unit.section_path,
            chunks=[],
        )
        result.items.append(item)
        for key in unit.source_chunk_ids:
            chunk = chunks.get(key)
            if not chunk or chunk.document_id != unit.document_id:
                raise _changed()
            window = read_source_window(chunk.text, max_chars=8000)
            item.chunks.append(Source(chunk_id=key, text=window.text, truncated=window.truncated))
            if estimate_input_tokens(result.model_dump_json()) > SOURCE_TEXT_RESPONSE_BUDGET_TOKENS:
                item.chunks.pop()
                # 先頭以外の単位は途中で切らず、次のページで読み直せるようにする。
                if len(result.items) > 1 or not item.chunks:
                    result.items.pop()
                result.next_offset = args.offset + len(result.items) if result.items else None
                result.truncated = True
                return result
            if window.truncated:
                result.truncated = True
    end = args.offset + len(result.items)
    result.next_offset = end if result.items and end < hits.total else None
    return result


def wiki_search_tool(request: Request) -> McpTool:
    async def handle(args: WikiQuery) -> WikiResult:
        enforce_rate_limit("search", request)
        settings = get_settings()
        checked = await check_question_text(args.query, settings)
        if checked.backend_degraded:
            raise HTTPException(503, "質問の安全チェックを完了できませんでした。")
        if not checked.allowed or not checked.sanitized_text.strip():
            raise HTTPException(422, "質問の内容を確認してください。")
        return await read_or_raise(
            lambda: _search(args, checked.sanitized_text),
            timeout_seconds=settings.db_read_timeout_seconds,
            log_label="mcp_wiki",
        )

    return McpTool(
        name="rag_wiki_search",
        title="Wiki の検索",
        description=(
            "文書の構成を把握したり、関連する章節をまとめて読んだりするときに使います。"
            "Wiki から章節の階層、文書 ID、原文を返します。回答は作りません。"
            "続きの候補は next_offset を offset に指定します。"
            "truncated が true のときは原文の一部が省かれています。"
        ),
        input_model=WikiQuery,
        handler=within_profile_scope(request, handle, _check),
        permissions=(frozenset({MENU_WIKI_SEARCH}),),
        output_model=WikiResult,
    )
