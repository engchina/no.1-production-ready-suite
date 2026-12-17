"""検索・回答プロファイルで別のナレッジベースへの直接参照を読み取る。"""

from collections import defaultdict

from fastapi import HTTPException
from pydantic import BaseModel

from app.clients.oracle import OracleClient
from app.rag.graph_citation_scope import Candidate, _Entry, manual, walk_current
from app.rag.graph_citations import ManualCitation, _snapshot
from app.rag.graph_references import _MAX_ROWS, _MAX_TEXT
from app.rag.reference_graph import Walk
from app.schemas.search import RetrievedChunk


class Source(BaseModel):
    kb_id: str
    source_id: str
    heading: str
    file_name: str | None
    section_path: str | None
    text: str


class Suggestion(BaseModel):
    target: Source
    quote: str
    start: int
    end: int


class Suggestions(BaseModel):
    source: Source
    items: list[Suggestion]
    ambiguous: int
    unresolved: int


def _source(origin: Candidate, row: RetrievedChunk) -> Source:
    return Source(
        kb_id=origin.kb_id,
        source_id=origin.source_id,
        heading=origin.heading,
        file_name=row.file_name,
        section_path=str(row.metadata.get("section_path") or "") or None,
        text=row.text,
    )


def _collect(
    candidate: Candidate,
    entries: dict[str, _Entry],
    root: RetrievedChunk,
    path: Walk,
    truncated: bool,
) -> Suggestions:
    result = Suggestions(source=_source(candidate, root), items=[], ambiguous=0, unresolved=0)
    size = len(root.text)
    if truncated or path.stopped or len(path.rows) > _MAX_ROWS or size > _MAX_TEXT:
        raise HTTPException(422, "原文の確認上限を超えました。対象を絞ってください。")

    targets: dict[str, set[str]] = defaultdict(set)
    for edge in path.edges:
        targets[edge["label"]].add(edge["target"])
    missing = {edge["label"] for edge in path.unresolved}
    result.unresolved = len(missing)
    for quote, ids in targets.items():
        if quote in missing:
            continue
        # 先に所属で絞ると、同じ表記で自分の KB にも候補がある場合を見落とす。
        if all(k == candidate.kb_id for i in ids for k, _ in entries[i].candidate.origins):
            continue
        start = root.text.find(quote)
        if not quote.strip() or start < 0:
            result.unresolved += 1
            continue
        if len(ids) != 1 or root.text.find(quote, start + 1) != -1:
            result.ambiguous += 1
            continue
        entry = entries[next(iter(ids))]
        if len(entry.candidate.origins) != 1:
            result.ambiguous += 1
            continue
        size += len(entry.chunk.text)
        if size > _MAX_TEXT:
            raise HTTPException(422, "原文の確認上限を超えました。対象を絞ってください。")
        result.items.append(
            Suggestion(
                target=_source(entry.candidate, entry.chunk),
                quote=quote,
                start=start,
                end=start + len(quote),
            )
        )
    result.items.sort(key=lambda item: item.start)
    return result


async def suggest(request: ManualCitation) -> Suggestions:
    db = OracleClient()
    try:
        keys, candidates = await db._run_transaction(lambda conn: _snapshot(conn, request))
        candidate = manual(candidates, request.kb_id, request.source_id)
        checked = await walk_current(request.profile_id, keys, candidate, direct_only=True)
        entries, root, path, truncated = checked
        if {e.candidate for e in entries.values()} != set(candidates):
            raise KeyError
        if await db._run_transaction(lambda conn: _snapshot(conn, request)) != (keys, candidates):
            raise KeyError
        return _collect(candidate, entries, root, path, truncated)
    except KeyError as exc:
        raise HTTPException(404, "対象が見つかりません。") from exc
