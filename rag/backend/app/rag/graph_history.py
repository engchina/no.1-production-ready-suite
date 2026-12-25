"""手で選んだ Graph の引用は、公開 Graph をたどれなければ同じ文書の診断も含めて除く。

自動の検索で見つけた引用（`retrieved`）は通常の原文なので、文書の権限だけで見せる（#7164）。
"""

from collections import defaultdict
from collections.abc import Iterable
from typing import NamedTuple

from app.clients.graph_authorized import get_profile_scope
from app.clients.graph_query import graph_head, locate_sources
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.rag.graph_answer import _current, readable
from app.schemas.search import RetrievedChunk


class Proof(NamedTuple):
    profile: str
    source: str
    document: str
    chunk: str
    text: str


def _proof(row: RetrievedChunk) -> Proof | None:
    profile = row.metadata.get("graph_profile_id")
    source = row.metadata.get("graph_source_id")
    if not isinstance(profile, str) or not profile or not isinstance(source, str) or not source:
        return None
    return Proof(profile, source, row.document_id, row.chunk_id, row.text)


class CheckedDocuments(set[str]):
    """診断は文書単位で除外し、引用の表示は原文単位で許可する。"""

    def __init__(
        self, readable: set[str], rows: list[RetrievedChunk], verified: set[Proof]
    ) -> None:
        denied = {r.document_id for r in rows if _proof(r) not in verified}
        super().__init__(readable - denied)
        self.regular = readable
        self.verified = verified


def _selected(row: RetrievedChunk) -> bool:
    return row.metadata.get("graph_origin", "retrieved") != "retrieved"


def allowed(row: RetrievedChunk, documents: set[str]) -> bool:
    if _selected(row):
        return isinstance(documents, CheckedDocuments) and _proof(row) in documents.verified
    return row.document_id in (
        documents.regular if isinstance(documents, CheckedDocuments) else documents
    )


def _verify(conn: OracleConnectionProtocol, groups: dict[str, set[Proof]]) -> set[Proof]:
    verified: set[Proof] = set()
    for profile, expected in groups.items():
        try:
            keys = get_profile_scope(conn, profile)
        except KeyError:
            continue
        if not keys:
            continue
        heads = [head for key in sorted(keys) if (head := graph_head(conn, key))]
        found = locate_sources(conn, heads, {proof.source for proof in expected})
        current = _current(
            conn,
            [hit.chunk_id for _, hit in found.values()],
            {"knowledge_base_id": ",".join(sorted(keys))},
        )
        for key, (_, hit) in found.items():
            if chunk := readable(current, hit):
                verified.add(Proof(profile, key, chunk.document_id, chunk.chunk_id, chunk.text))
    return verified & {proof for group in groups.values() for proof in group}


async def verified_documents(
    oracle: object, readable: set[str], citations: Iterable[RetrievedChunk]
) -> set[str]:
    rows = [row for row in citations if _selected(row)]
    if not rows:
        return readable
    groups: dict[str, set[Proof]] = defaultdict(set)
    for row in rows:
        if row.document_id in readable and (proof := _proof(row)):
            groups[proof.profile].add(proof)
    if not groups or not isinstance(oracle, OracleClient):
        return CheckedDocuments(readable, rows, set())
    try:
        verified = await oracle._run_transaction(lambda conn: _verify(conn, groups))
    except Exception:
        # 障害時は Graph の全引用を伏せる。
        return CheckedDocuments(readable, rows, set())
    return CheckedDocuments(readable, rows, verified)
