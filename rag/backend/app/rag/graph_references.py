"""Graph の原文を一つ選んで明示参照だけを読む。業務グラフや回答には追加しない。"""

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.rag.answer_engine import AnswerEngine, _SearchState
from app.rag.derived_evidence import is_derived_chunk
from app.rag.graph_answer import select_graph_source
from app.rag.reference_graph import Walk
from app.schemas.search import RetrievedChunk

# 節ごとの上限で途中の項だけが欠けると同名の項を誤認する。超えた節は丸ごと除く。
_MAX_ROWS = 200
_MAX_TEXT = 64000


class ReferenceInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    profile_id: str = Field(min_length=1, max_length=128)
    kb_id: str = Field(min_length=1, max_length=128, pattern=r"^[^,]+$")
    source_id: str = Field(pattern=r"^s_[0-9a-f]{64}$")


class ReferenceSource(BaseModel):
    kb_id: str | None = None
    index: int
    file_name: str | None
    section_path: str | None
    text: str


class Unresolved(BaseModel):
    source: int
    label: str


class ReferenceEdge(Unresolved):
    target: int


class ReferencePath(BaseModel):
    edges: list[ReferenceEdge]
    unresolved: list[Unresolved]
    truncated: bool


class ReferencePreview(ReferencePath):
    sources: list[ReferenceSource]


class _Reader(OracleClient):
    remaining = _MAX_ROWS
    truncated = False

    async def retrieval_reference_chunks(
        self,
        filters: dict[str, str],
        *,
        document_id: str,
        section_path: str,
        chunk_set_id: str | None = None,
        limit: int | None,
    ) -> list[RetrievedChunk]:
        if not self.remaining:
            self.truncated = True
            return []
        rows = await super().retrieval_reference_chunks(
            filters,
            document_id=document_id,
            section_path=section_path,
            chunk_set_id=chunk_set_id,
            limit=min(limit, self.remaining + 1) if limit is not None else self.remaining + 1,
        )
        if len(rows) > self.remaining:
            self.truncated = True
            self.remaining = 0
            return []
        self.remaining -= len(rows)
        return rows


def _preview(root: RetrievedChunk, walk: Walk, truncated: bool) -> ReferencePreview:
    rows = [root, *walk.rows]
    indexes = {row.chunk_id: i for i, row in enumerate(rows)}

    def label(edge: dict[str, str]) -> str:
        # 接続先の情報は補完しない。起点の本文に実在する表記だけを表示する。
        value = edge["label"]
        return (
            value if len(value) <= 128 and value in rows[indexes[edge["source"]]].text else "参照"
        )

    if sum(len(row.text) for row in rows) > _MAX_TEXT or len(rows) > _MAX_ROWS + 1:
        rows = [root]
        walk = Walk(stopped=True)
    return ReferencePreview(
        sources=[
            ReferenceSource(
                index=i,
                file_name=row.file_name,
                section_path=str(row.metadata.get("section_path") or "") or None,
                text=row.text[:_MAX_TEXT],
            )
            for i, row in enumerate(rows)
        ],
        edges=[
            ReferenceEdge(source=indexes[e["source"]], target=indexes[e["target"]], label=label(e))
            for e in walk.edges
        ],
        unresolved=[
            Unresolved(source=indexes[e["source"]], label=label(e)) for e in walk.unresolved
        ],
        truncated=truncated or walk.stopped,
    )


async def preview_references(request: ReferenceInput) -> ReferencePreview:
    db = _Reader()
    scope = {"knowledge_base_id": request.kb_id}
    missing = HTTPException(404, "対象が見つかりません。")
    try:
        selected = await select_graph_source(db, request.profile_id, request.source_id, scope)
        (root,) = selected.chunks
        if is_derived_chunk(root) or not root.metadata.get("chunk_set_id"):
            raise missing
        engine = AnswerEngine(
            get_settings(), oracle=db, genai=OciGenAiClient(), materialize_images=False
        )
        walk = await engine.walk_explicit_references(scope, _SearchState(), root)
        await selected.recheck(db, scope)
        if not await db.graph_sources_current(scope, [root, *walk.rows]):
            raise missing
        return _preview(root, walk, db.truncated)
    except HTTPException as exc:
        if exc.status_code == 409:
            raise missing from exc
        raise
