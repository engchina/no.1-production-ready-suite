"""公開待ちの抽出結果を原文と照合する。物化や型の提案、訂正の引き継ぎは行わない。"""

from app.clients.graph_build_inputs import load_graph_inputs
from app.clients.graph_candidate import CandidateError
from app.clients.graph_candidate_cleanup import CandidateUnconfirmed
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_publication import _extracted, review_scope, verify_review
from app.clients.oracle import _int_value
from app.rag.graph_type_policy import Decision
from app.schemas.graph_inspection import GraphInspection, InspectionItem

# 一回の確認で見せる件数と抜粋の上限。抽出や公開の対象は制限しない。
_SAMPLE = 20
_EXCERPT = 1000


def inspect_build(jobs: GraphJobs, build_id: str) -> GraphInspection:
    try:
        return _read(jobs, build_id)
    except (CandidateError, CandidateUnconfirmed, ValueError) as exc:
        raise BuildConflict from exc


def _read(jobs: GraphJobs, build_id: str) -> GraphInspection:
    build = jobs.get(build_id)
    if not jobs.active or build.state != "REVIEW":
        raise BuildConflict
    inputs = load_graph_inputs(jobs.conn, knowledge_base_id=jobs.kb_id, build_id=build_id)
    scope, candidate = review_scope(jobs, build_id, inputs, lock=False)
    raw, entities, relations, refs, review = _extracted(jobs.conn, scope, inputs)
    chunks = {(c.document_id, c.metadata["chunk_set_id"], c.chunk_id): c for c in inputs.chunks}
    titles = {
        entity.key: str(item["entity_title"] or "").strip()
        for entity, item in zip(entities, raw, strict=True)
        if refs.get(("N", entity.key))
    }

    def item(
        kind: str, key: int, title: str, name: str | None, decision: Decision
    ) -> InspectionItem | None:
        links = refs.get((kind, key))
        if not links or not title:
            if not decision.allowed:
                return None
            raise BuildConflict
        # 原文の並びと抽出元の行番号が異なる場合も、版と識別子で照合する。
        first = min(links, key=lambda ref: _int_value(ref["row_id"]))
        chunk = chunks.get(
            (str(first["document_id"]), str(first["chunk_set_id"]), str(first["chunk_id"]))
        )
        if chunk is None or not chunk.text.strip():
            raise BuildConflict
        return InspectionItem(
            title=title,
            type_name=name,
            reason=decision.reason,
            excerpt=chunk.text[:_EXCERPT],
            excerpt_truncated=len(chunk.text) > _EXCERPT,
            source_row=_int_value(first["row_id"]),
            source_count=len({ref["row_id"] for ref in links}),
        )

    result = GraphInspection(
        build_id=build_id,
        entity_count=len(entities),
        relation_count=len(relations),
        entities=[
            item("N", e.key, titles.get(e.key, ""), e.type_name, review.entities[e.key])
            for e in sorted(entities, key=lambda e: e.key)[:_SAMPLE]
        ],
        relations=[
            item(
                "E",
                r.key,
                f"{titles.get(r.source) or '…'} → {titles.get(r.target) or '…'}",
                r.type_name,
                review.relations[r.key],
            )
            for r in sorted(relations, key=lambda r: r.key)[:_SAMPLE]
        ],
    )
    # 読み取り中の公開、取消、アーカイブ、原文へのアクセスや構成の変更を検出する。
    latest = GraphJobs(jobs.conn, jobs.kb_id)
    verify_review(latest, build, candidate)
    current, _ = review_scope(latest, build_id, inputs, lock=False)
    if current != scope:
        raise BuildConflict
    return result
