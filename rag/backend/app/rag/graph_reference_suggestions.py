"""厳格モードの明示参照を管理者に提示する。登録と公開は既存の個別確認に委ねる。"""

from collections import defaultdict
from dataclasses import dataclass

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.clients.graph_authorized import AuthorizedEdge, AuthorizedNode, _head
from app.clients.graph_config_store import _settings
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_manual_edge import _snapshot, allowed_types
from app.clients.oci_genai import OciGenAiClient
from app.clients.oracle import OracleConnectionProtocol
from app.config import get_settings
from app.rag.answer_engine import AnswerEngine, _SearchState
from app.rag.graph_build_config import GraphBuildConfig
from app.rag.graph_citation_scope import _entries, _Entry, _filters
from app.rag.graph_references import _MAX_TEXT, _Reader
from app.rag.graph_search import _id
from app.rag.reference_graph import Walk
from app.schemas.graph_governance import Label
from app.schemas.search import RetrievedChunk


class SuggestionInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    build_id: str = Field(min_length=1, max_length=64)
    source_id: str = Field(strict=True, pattern=r"^s_[0-9a-f]{64}$")
    type_id: Label


class Suggestion(BaseModel):
    source: str
    target: str
    source_id: str
    target_source_id: str
    source_title: str
    target_title: str
    source_text: str
    target_text: str
    quote: str


class ReferenceSuggestions(BaseModel):
    items: list[Suggestion] = Field(default_factory=list)
    unresolved: int = 0
    ambiguous: int = 0
    existing: int = 0


@dataclass(frozen=True)
class _View:
    config: GraphBuildConfig
    entries: dict[str, _Entry]
    root: _Entry
    nodes: tuple[AuthorizedNode, ...]
    edges: tuple[AuthorizedEdge, ...]


def _view(conn: OracleConnectionProtocol, kb: str, request: SuggestionInput) -> _View:
    jobs = GraphJobs(conn, kb)
    head = _head(conn, kb)
    if not jobs.active or not head:
        raise KeyError
    if head["build_id"] != request.build_id:
        raise BuildConflict
    cfg = _settings(head).config
    if (
        cfg.mode != "strict"
        or not any(t.id == request.type_id and t.directed for t in cfg.relation_types)
        or any(m.source == request.type_id for m in cfg.relation_mappings)
    ):
        raise HTTPException(422, "厳格モードで利用できる有向の関係の型を選んでください。")
    graph = _snapshot(jobs, request.build_id)
    entries = _entries(conn, [kb], graph=graph)
    root = next((e for e in entries.values() if e.candidate.source_id == request.source_id), None)
    if root is None:
        raise KeyError
    original = _snapshot(jobs, request.build_id, original=True)
    return _View(cfg, entries, root, graph.nodes, original.edges + graph.edges)


def _heading_matches(node: AuthorizedNode, chunk: RetrievedChunk) -> bool:
    # 同じ段落の本文に現れる他の条項名は、その段落の見出しには使わない。
    meta = chunk.metadata
    label = meta.get("xml_tree_label")
    caption = meta.get("xml_tree_parent_caption") or ""
    title = meta.get("xml_tree_citation_label")
    return bool(
        isinstance(label, str)
        and label
        and isinstance(caption, str)
        and isinstance(title, str)
        and title
        and node.title in (label, label + caption)
        and chunk.text.partition("\n")[0].rstrip("\r") == title + caption
    )


def _owners(view: _View) -> tuple[dict[str, list[AuthorizedNode]], set[str]]:
    ambiguous: set[str] = set()
    by_chunk: dict[str, list[AuthorizedNode]] = defaultdict(list)
    for node in view.nodes:
        if node.merge_into:
            continue
        matches = {
            r.chunk_id
            for r in node.evidence
            if _heading_matches(node, view.entries[r.chunk_id].chunk)
        }
        if len(matches) == 1:
            by_chunk[next(iter(matches))].append(node)
        elif matches:
            # 複数の原文を指すノードを除くだけでは、残りの一件を誤って採用する。
            ambiguous.update(matches)
    return by_chunk, ambiguous


def _proposals(view: _View, type_id: str, path: Walk) -> ReferenceSuggestions:
    root = view.root.chunk
    owners, ambiguous = _owners(view)
    result = ReferenceSuggestions()
    targets: dict[str, set[str]] = defaultdict(set)
    for edge in path.edges:
        if edge["source"] == root.chunk_id:
            targets[edge["label"]].add(edge["target"])
    missing = {e["label"] for e in path.unresolved if e["source"] == root.chunk_id}
    result.unresolved = len(missing)
    relation = next(t for t in view.config.relation_types if t.id == type_id)
    existing = {
        (e.source_id, e.target_id)
        for e in view.edges
        if e.type_id == type_id or e.type_name == relation.name
    }
    proposed: set[tuple[int, int]] = set()
    for quote, ids in targets.items():
        if quote in missing:
            continue
        if not quote or quote not in root.text:
            result.unresolved += 1
            continue
        if len(ids) != 1 or root.chunk_id in ambiguous or ids & ambiguous:
            result.ambiguous += 1
            continue
        target = view.entries[next(iter(ids))]
        starts, ends = owners[root.chunk_id], owners[target.chunk.chunk_id]
        if not starts or not ends:
            result.unresolved += 1
            continue
        if len(starts) != 1 or len(ends) != 1:
            result.ambiguous += 1
            continue
        a, b = starts[0], ends[0]
        if a.item_id == b.item_id or type_id not in allowed_types(
            view.config, a.type_id, b.type_id
        ):
            result.unresolved += 1
            continue
        if (a.item_id, b.item_id) in existing:
            result.existing += 1
            continue
        if (a.item_id, b.item_id) in proposed:
            continue
        proposed.add((a.item_id, b.item_id))
        result.items.append(
            Suggestion(
                source=_id(a, "n", a.item_id),
                target=_id(b, "n", b.item_id),
                source_id=view.root.candidate.source_id,
                target_source_id=target.candidate.source_id,
                source_title=a.title,
                target_title=b.title,
                source_text=root.text,
                target_text=target.chunk.text,
                quote=quote,
            )
        )
    return result


async def suggest(kb: str, request: SuggestionInput) -> ReferenceSuggestions:
    db = _Reader()

    def load(conn: OracleConnectionProtocol) -> _View:
        return _view(conn, kb, request)

    try:
        filters = _filters([kb])
        view = await db._run_transaction(load)
        engine = AnswerEngine(
            get_settings(), oracle=db, genai=OciGenAiClient(), materialize_images=False
        )
        path = await engine.walk_explicit_references(
            filters,
            _SearchState(),
            view.root.chunk,
            published_ids=frozenset(view.entries),
            direct_only=True,
        )
        rows = [view.root.chunk, *path.rows]
        if path.stopped or db.truncated or sum(len(r.text) for r in rows) > _MAX_TEXT:
            raise HTTPException(422, "参照の確認が上限に達しました。別の原文を選んでください。")
        for row in rows:
            original = view.entries[row.chunk_id].chunk
            if (
                row.document_id != original.document_id
                or row.metadata.get("chunk_set_id") != original.metadata.get("chunk_set_id")
                or row.text != original.text
            ):
                raise BuildConflict
        if (
            not await db.graph_sources_current(filters, rows)
            or await db._run_transaction(load) != view
        ):
            raise BuildConflict
        return _proposals(view, request.type_id, path)
    except KeyError as exc:
        raise HTTPException(404, "対象が見つかりません。") from exc
    except BuildConflict as exc:
        raise HTTPException(
            409, "構築版または原文を確認できません。最新の図で選び直してください。"
        ) from exc
