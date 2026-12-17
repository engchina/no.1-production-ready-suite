"""公開中の Graph で読める原文だけを起点とし、複数 KB の明示参照をたどる。"""

from dataclasses import dataclass, replace

from fastapi import HTTPException
from pydantic import Field

from app.clients.graph_authorized import AuthorizedGraph, get_profile_scope, load_authorized_graph
from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import OracleConnectionProtocol
from app.config import get_settings
from app.rag.answer_engine import AnswerEngine, _SearchState
from app.rag.derived_evidence import is_derived_chunk
from app.rag.graph_answer import GraphSourcesChanged, _originals
from app.rag.graph_references import ReferencePath, ReferenceSource, _preview, _Reader
from app.rag.graph_search import _Index
from app.rag.reference_graph import Walk
from app.schemas.graph_search import GraphSearchResult
from app.schemas.search import RetrievedChunk

_MAX_SOURCES = 200


class CitationSource(ReferenceSource):
    source_id: str | None = Field(default=None, pattern=r"^s_[0-9a-f]{64}$")


class CitationPreview(ReferencePath):
    sources: list[CitationSource]


@dataclass(frozen=True)
class Candidate:
    kb_id: str
    source_id: str
    heading: str
    origins: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class _Entry:
    candidate: Candidate
    chunk: RetrievedChunk


def _filters(keys: list[str]) -> dict[str, str]:
    if not keys or any(not k.strip() or "," in k or k != k.strip() for k in keys):
        raise KeyError
    return {"knowledge_base_id": ",".join(sorted(set(keys)))}


def _heading(chunk: RetrievedChunk) -> str:
    # 本文を見出しの代用にしない。同じ節の項は原文の引用ラベルで区別する。
    for key in ("xml_tree_citation_label", "section_path", "section_title"):
        value = chunk.metadata.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _entries(
    conn: OracleConnectionProtocol, keys: list[str], *, graph: AuthorizedGraph | None = None
) -> dict[str, _Entry]:
    filters = _filters(keys)
    if graph is None:
        graph = load_authorized_graph(conn, knowledge_base_ids=keys)
    if graph.partial:
        raise HTTPException(422, "公開済みの原文を確認できる範囲に絞ってください。")
    index = _Index()
    for item in (*graph.nodes, *graph.edges):
        if item.knowledge_base_id not in keys:
            raise KeyError
        index._refs(item)
    # 同じ原文を複数の KB で公開している場合は、要求順に依存せず一度だけ載せる。
    # source_id には所属 KB・構築版・文書・原文の版・チャンクの識別子が含まれる。
    by_chunk: dict[str, list[tuple[str, str]]] = {}
    for ref in sorted(index.evidence.values(), key=lambda r: (r.kb_id, r.id)):
        by_chunk.setdefault(ref.chunk_id, []).append((ref.kb_id, ref.id))
    if len(by_chunk) > _MAX_SOURCES:
        raise HTTPException(422, "原文が多すぎます。対象のナレッジベースを絞ってください。")
    if not by_chunk:
        return {}
    result = GraphSearchResult(strategy="browse", evidence=list(index.evidence.values()))
    try:
        chunks = _originals(conn, result, filters)
    except GraphSourcesChanged as exc:
        raise KeyError from exc
    entries = {}
    for chunk in chunks:
        origins = tuple(by_chunk[chunk.chunk_id])
        if is_derived_chunk(chunk) or not chunk.metadata.get("chunk_set_id"):
            raise KeyError
        entries[chunk.chunk_id] = _Entry(Candidate(*origins[0], _heading(chunk), origins), chunk)
    if entries.keys() != by_chunk.keys():
        raise KeyError
    return entries


def catalog(conn: OracleConnectionProtocol, keys: list[str]) -> tuple[Candidate, ...]:
    """呼び出し側で認可済みの KB の原文を、本文を含まない候補に変換する。"""

    def order(entry: _Entry) -> tuple[str, str, str, int, str]:
        chunk = entry.chunk
        index = str(chunk.metadata.get("chunk_index", ""))
        return (
            entry.candidate.kb_id,
            chunk.document_id,
            str(chunk.metadata["chunk_set_id"]),
            int(index) if index.isdecimal() and len(index) <= 18 else -1,
            chunk.chunk_id,
        )

    entries = sorted(_entries(conn, keys).values(), key=order)
    return tuple(entry.candidate for entry in entries)


def manual(candidates: tuple[Candidate, ...], kb_id: str, source_id: str) -> Candidate:
    """共通の原文は一度だけ数え、利用者が実際に選んだ所属と出典を保つ。"""
    for c in candidates:
        if (kb_id, source_id) == (c.kb_id, c.source_id) or (kb_id, source_id) in c.origins:
            return replace(c, kb_id=kb_id, source_id=source_id)
    raise KeyError


async def walk_current(
    profile_id: str, keys: list[str], candidate: Candidate, *, direct_only: bool = False
) -> tuple[dict[str, _Entry], RetrievedChunk, Walk, bool]:
    """起点選択後と応答前に、プロファイルと公開版、原文を確認する。"""
    db = _Reader()

    def load(conn: OracleConnectionProtocol) -> dict[str, _Entry]:
        if not set(keys).issubset(get_profile_scope(conn, profile_id)):
            raise KeyError
        return _entries(conn, keys)

    try:
        filters = _filters(keys)
        entries = await db._run_transaction(load)
        root = next(
            (
                e.chunk
                for e in entries.values()
                if (candidate.kb_id, candidate.source_id) in e.candidate.origins
                and manual((e.candidate,), candidate.kb_id, candidate.source_id) == candidate
            ),
            None,
        )
        if root is None:
            raise KeyError
        engine = AnswerEngine(
            get_settings(), oracle=db, genai=OciGenAiClient(), materialize_images=False
        )
        path = await engine.walk_explicit_references(
            filters, _SearchState(), root, published_ids=frozenset(entries), direct_only=direct_only
        )
        rows = [root, *path.rows]
        for row in rows:
            original = entries[row.chunk_id].chunk
            if (
                row.document_id != original.document_id
                or row.metadata.get("chunk_set_id") != original.metadata.get("chunk_set_id")
                or row.text != original.text
            ):
                raise KeyError
        if (
            not await db.graph_sources_current(filters, rows)
            or await db._run_transaction(load) != entries
        ):
            raise KeyError
        return entries, root, path, db.truncated
    except KeyError as exc:
        raise HTTPException(404, "対象が見つかりません。") from exc


async def walk(profile_id: str, keys: list[str], candidate: Candidate) -> CitationPreview:
    entries, root, path, truncated = await walk_current(profile_id, keys, candidate)
    rows = [root, *path.rows]
    preview = _preview(root, path, truncated)
    sources = []
    for source in preview.sources:
        row = rows[source.index]
        origin = candidate if source.index == 0 else entries[row.chunk_id].candidate
        # 本文を切り詰めた場合、未表示部分を含む原文を回答に渡さない。
        sources.append(
            CitationSource(
                **source.model_dump(exclude={"kb_id"}),
                kb_id=origin.kb_id,
                source_id=origin.source_id if source.text == row.text else None,
            )
        )
    return CitationPreview(**preview.model_dump(exclude={"sources"}), sources=sources)
