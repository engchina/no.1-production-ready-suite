"""版を切り替える前に、原文を読める人工の下書きだけを確認する。"""

import hashlib
import json
from itertools import batched

from app.clients.graph_authorized import MAX_EVIDENCE_ROWS, _Budget, _read
from app.clients.graph_hidden import HiddenReview
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.oracle import _fetch_all, _int_value
from app.schemas.graph_governance import MAPPING_ACTOR


class DraftReview(BuildConflict):
    def __init__(self, token: str, hidden: HiddenReview | None = None) -> None:
        super().__init__()
        self.token = token
        self.hidden = hidden


def _visible(
    jobs: GraphJobs, previous: str, rows: tuple[dict[str, object], ...]
) -> list[tuple[str, int, int]]:
    nodes: set[int] = set()
    edges: set[int] = set()
    for row in rows:
        if row["item_kind"] == "n":
            nodes.add(_int_value(row["item_id"]))
        elif row["source_id"] is not None and row["target_id"] is not None:
            edges.add(_int_value(row["item_id"]))
            nodes.update((_int_value(row["source_id"]), _int_value(row["target_id"])))
    budget = _Budget(MAX_EVIDENCE_ROWS + 1)
    graph = _read(
        jobs.conn,
        jobs.kb_id,
        {},
        budget,
        original=True,
        previous_build=previous,
        only=(nodes, edges),
    )
    if graph.partial:
        raise BuildConflict
    if budget.remaining <= 0 and len(rows) > 1:
        # まとめて読むときに別の対象の出典で枠を使い切っても、対象を落とさない。
        mid = len(rows) // 2
        return _visible(jobs, previous, rows[:mid]) + _visible(jobs, previous, rows[mid:])
    visible = {("n", n.item_id) for n in graph.nodes} | {("e", e.item_id) for e in graph.edges}
    result = []
    for row in rows:
        key = str(row["item_kind"]), _int_value(row["item_id"])
        if key in visible:
            result.append((*key, _int_value(row["revision"])))
    return result


def draft_token(jobs: GraphJobs, build: str, generation: int) -> str | None:
    # 公開指針を移した同一トランザクションで、KB の排他を保ったまま前版を調べる。
    rows = _fetch_all(
        jobs.conn,
        """WITH latest AS (
          SELECT e.knowledge_base_id,e.build_id,e.item_kind,e.item_id,e.revision,e.state,
            e.actor_uuid,
            ROW_NUMBER() OVER (PARTITION BY e.item_kind,e.item_id ORDER BY e.revision DESC) AS rn
          FROM rag_kb_graph_edits e JOIN rag_kb_graph_builds b
            ON b.knowledge_base_id=e.knowledge_base_id AND b.build_id=e.build_id
          WHERE e.knowledge_base_id=:kb AND b.state='PUBLISHED'
            AND b.expected_generation=:generation - 1
        )
        SELECT l.build_id,l.item_kind,l.item_id,l.revision,g.source_id,g.target_id FROM latest l
        LEFT JOIN rag_kb_graph_edges g
          ON l.item_kind='e' AND g.knowledge_base_id=l.knowledge_base_id
          AND g.build_id=l.build_id AND g.edge_id=l.item_id
        WHERE l.rn=1 AND l.state='REVIEW' AND l.actor_uuid<>:mapping
        ORDER BY l.item_kind,l.item_id""",
        {"kb": jobs.kb_id, "generation": generation, "mapping": MAPPING_ACTOR},
    )
    if not rows:
        return None
    previous = str(rows[0]["build_id"])
    revisions = [entry for group in batched(rows, 32) for entry in _visible(jobs, previous, group)]
    if not revisions:
        return None
    payload = [jobs.kb_id, jobs.actor, previous, build, generation, revisions]
    return hashlib.sha256(json.dumps(payload).encode()).hexdigest()
