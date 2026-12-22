"""手動関係を自動抽出に重ねず、両端と原文が残る場合だけ新しい版に作り直す。"""

from dataclasses import dataclass, replace

from app.clients.graph_authorized import (
    MAX_EVIDENCE_ROWS,
    AuthorizedEdge,
    AuthorizedGraph,
    Evidence,
)
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_manual_edge import _check, _payload, _snapshot
from app.clients.oracle import _executemany, _json_bind, _json_input_sizes
from app.rag.graph_build_config import GraphBuildConfig
from app.rag.graph_search import _id
from app.schemas.graph_governance import GraphEdit


@dataclass(frozen=True)
class Manual:
    edge: AuthorizedEdge
    edit: GraphEdit


def _same(ref: Evidence, prior: Evidence) -> bool:
    # 抽出時に付く番号だけは版ごとに異なる。
    return replace(ref, row_id=prior.row_id, chunk_pk=prior.chunk_pk) == prior


def collect(
    old: AuthorizedGraph,
    now: AuthorizedGraph,
    endpoints: dict[int, int],
    prior: dict[tuple[str, int], GraphEdit],
    review: set[str],
    manual: list[Manual],
) -> None:
    nodes = {n.item_id: n for n in now.nodes}
    for edge in old.edges:
        edit = prior.get(("e", edge.item_id))
        if not edge.manual or not edit or edit.hidden or len(edge.evidence) != 1:
            continue
        src, tgt = endpoints.get(edge.source_id), endpoints.get(edge.target_id)
        # 読めない旧版の関係は認可済みの old に含まれない。現行版の一意な端点だけを示す。
        if src is None or tgt is None:
            for key in (src, tgt):
                if key is not None:
                    review.add(_id(nodes[key], "n", key))
            continue
        a = nodes[src]
        refs = [r for r in a.evidence if _same(r, edge.evidence[0])]
        if any(
            e.manual
            and e.source_id == src
            and e.target_id == tgt
            and (e.type_id, e.type_name) == (edge.type_id, edge.type_name)
            and e.evidence == tuple(refs)
            for e in now.edges
        ):
            continue
        review.add(_id(a, "n", src))
        if (
            len(refs) != 1
            or edge.item_id >= 0
            or not edge.type_name
            or edit.merge_into
            or edit.identifier
            or edit.aliases
            or edit.name
            or any(
                prior.get(("n", key), GraphEdit()).merge_into
                for key in (edge.source_id, edge.target_id)
            )
        ):
            continue
        manual.append(
            Manual(
                replace(
                    edge, build_id=a.build_id, source_id=src, target_id=tgt, evidence=tuple(refs)
                ),
                edit,
            )
        )


def restore(jobs: GraphJobs, build: str, config: GraphBuildConfig, manual: list[Manual]) -> int:
    # 型の訂正を適用した後で再確認する。自動抽出で非表示になった関係も重複判定に含める。
    try:
        visible = _snapshot(jobs, build)
        original = _snapshot(jobs, build, original=True)
    except BuildConflict:
        return 0
    nodes = {n.item_id: n for n in visible.nodes}
    taken = {e.item_id for e in original.edges}
    rows = []
    candidates = tuple(replace(m.edge, type_id=m.edit.type_id or m.edge.type_id) for m in manual)
    for item in manual:
        edge, edit = item.edge, item.edit
        a, b = nodes.get(edge.source_id), nodes.get(edge.target_id)
        if (
            not a
            or not b
            or edge.knowledge_base_id != jobs.kb_id
            or edge.build_id != build
            or not edge.type_name
            or edge.item_id in taken
            or edge.evidence[0] not in a.evidence
        ):
            continue
        try:
            _check(
                config,
                a,
                b,
                edit.type_id or edge.type_id,
                None if config.relation_types else edge.type_name,
                original.edges + visible.edges + candidates,
                skip=edge.item_id,
            )
        except BuildConflict:
            continue
        rows.append(
            {
                "kb": jobs.kb_id,
                "job": build,
                "item": edge.item_id,
                "src": a.item_id,
                "tgt": b.item_id,
                "payload": _payload(edge.evidence[0], edge.type_id, edge.type_name, draft=False),
                "actor": jobs.actor,
                "edit": _json_bind(edit.model_dump(mode="json")),
            }
        )
    if (
        not rows
        or len(rows) + sum(len(i.evidence) for i in (*original.nodes, *original.edges))
        >= MAX_EVIDENCE_ROWS
    ):
        return 0
    _executemany(
        jobs.conn,
        """INSERT ALL
        INTO rag_kb_graph_edges (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
          VALUES (kb,job,item,src,tgt,payload)
        INTO rag_kb_graph_edits
          (knowledge_base_id,build_id,item_kind,item_id,revision,state,actor_uuid,edit_json)
          VALUES (kb,job,'e',item,1,'PUBLISHED',actor,correction)
        SELECT :kb kb,:job job,:item item,:src src,:tgt tgt,
             :payload payload,:actor actor,:edit correction FROM dual""",
        rows,
        input_sizes=_json_input_sizes("payload", "edit"),
    )
    return len(rows)
