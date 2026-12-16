"""公開 Graph をたどれない保存済みの引用は、同じ文書の診断も含めて除く。"""

from collections import defaultdict
from collections.abc import Iterable
from typing import NamedTuple

from app.clients.graph_authorized import get_profile_scope, load_authorized_graph
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.rag.graph_search import _id
from app.schemas.search import RetrievedChunk


class Proof(NamedTuple):
    source: str
    document: str
    chunk: str
    text: str


def _verify(conn: OracleConnectionProtocol, groups: dict[str, set[Proof]]) -> set[str]:
    denied: set[str] = set()
    for profile, expected in groups.items():
        keys = get_profile_scope(conn, profile)
        if not keys:
            denied.update(row.document for row in expected)
            continue
        graph = load_authorized_graph(conn, knowledge_base_ids=sorted(keys))
        pending = expected.copy()
        for items in (graph.nodes, graph.edges):
            for item in items:
                for source in item.evidence:
                    key = _id(item, "s", source.document_id, source.chunk_set_id, source.chunk_id)
                    pending.discard(Proof(key, source.document_id, source.chunk_id, source.text))
        denied.update(row.document for row in pending)
    return denied


async def verified_documents(
    oracle: object, readable: set[str], citations: Iterable[RetrievedChunk]
) -> set[str]:
    groups: dict[str, set[Proof]] = defaultdict(set)
    denied: set[str] = set()
    documents: set[str] = set()
    for row in citations:
        if "graph_origin" not in row.metadata:
            continue
        documents.add(row.document_id)
        profile = row.metadata.get("graph_profile_id")
        source = row.metadata.get("graph_source_id")
        if (
            row.document_id not in readable
            or not isinstance(profile, str)
            or not profile
            or not isinstance(source, str)
            or not source
        ):
            denied.add(row.document_id)
            continue
        groups[profile].add(Proof(source, row.document_id, row.chunk_id, row.text))
    # 例外・不明な版・未対応の読み取りでは、対象の Graph 文書をすべて除外する。
    if not groups or not isinstance(oracle, OracleClient):
        return readable - documents
    try:
        denied.update(await oracle._run_transaction(lambda conn: _verify(conn, groups)))
    except Exception:
        return readable - documents
    return readable - denied
