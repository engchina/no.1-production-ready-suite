"""前回と今回の公開版で原文まで一意に一致する修正を、保存せずに提示する。"""

import json
from collections import Counter
from hashlib import sha256

from pydantic import BaseModel, Field

from app.clients.graph_authorized import MAX_EVIDENCE_ROWS, AuthorizedGraph, _Budget, _head, _read
from app.clients.graph_config_store import _settings
from app.clients.graph_conflicts import Conflict, conflicts, labels
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_manual_replay import Manual, collect
from app.clients.graph_retention import DELETED
from app.clients.oracle import _fetch_all, _fetch_one, _int_value, _json_loads
from app.rag.graph_aliases import rebind
from app.rag.graph_search import Item, _id
from app.schemas.graph_governance import GraphEdit, SaveEdit


class Match(BaseModel):
    target_id: int = Field(exclude=True)
    label: str
    request: SaveEdit


class Preview(BaseModel):
    build_id: str
    items: list[Match]
    partial: bool
    conflicts: list[Conflict] = Field(default_factory=list)
    review_incomplete: bool = False


type Key = tuple[str, int]


def _fingerprint(item: Item, *identity: str) -> str:
    # Oracle の連番は再構築のたびに変わる。出典の位置は永続的な原文の ID で比較する。
    evidence = sorted(
        (
            r.document_id,
            r.chunk_set_id,
            r.chunk_id,
            r.element_ids,
            sha256(r.text.encode()).hexdigest(),
        )
        for r in item.evidence
    )
    data = [item.knowledge_base_id, item.type_id, item.type_name, identity, evidence]
    return sha256(json.dumps(data, ensure_ascii=False).encode()).hexdigest()


def _unique(graph: AuthorizedGraph) -> dict[str, tuple[Key, str, str]]:
    names = {n.item_id: n.title for n in graph.nodes}
    nodes = {n.item_id: _fingerprint(n, "n", n.title) for n in graph.nodes}
    counts = Counter(nodes.values())
    matches: dict[Key, tuple[str, str, str]] = {
        ("n", n.item_id): (nodes[n.item_id], _id(n, "n", n.item_id), n.title)
        for n in graph.nodes
        if counts[nodes[n.item_id]] == 1
    }
    for edge in graph.edges:
        if edge.manual:
            continue
        source, target = nodes[edge.source_id], nodes[edge.target_id]
        if counts[source] != 1 or counts[target] != 1:
            continue
        label = (" → " if edge.directed else " ↔ ").join(
            (names[edge.source_id], names[edge.target_id])
        )
        matches["e", edge.item_id] = (
            _fingerprint(edge, "e", source, target),
            _id(edge, "e", edge.item_id),
            label,
        )
    occurrences = Counter(v[0] for v in matches.values())
    return {
        fp: (key, item_id, title)
        for key, (fp, item_id, title) in matches.items()
        if occurrences[fp] == 1
    }


def _edits(
    jobs: GraphJobs, build: str, keys: list[Key], *, published: bool
) -> dict[Key, GraphEdit]:
    if not keys:
        return {}
    rows = _fetch_all(
        jobs.conn,
        """SELECT item_kind,item_id,edit_json FROM (
          SELECT e.item_kind,e.item_id,e.edit_json,ROW_NUMBER() OVER (
           PARTITION BY e.item_kind,e.item_id ORDER BY e.revision DESC) AS rn
          FROM rag_kb_graph_edits e JOIN JSON_TABLE(:ids,'$[*]' COLUMNS
            (kind VARCHAR2(1) PATH '$[0]',num NUMBER PATH '$[1]')) x
            ON x.kind=e.item_kind AND x.num=e.item_id
          WHERE e.knowledge_base_id=:kb AND e.build_id=:job
            AND (:published=0 OR e.state='PUBLISHED')
        ) WHERE rn=1""",
        {"kb": jobs.kb_id, "job": build, "ids": json.dumps(keys), "published": int(published)},
    )
    return {
        (str(row["item_kind"]), _int_value(row["item_id"])): GraphEdit.model_validate(
            _json_loads(row["edit_json"])
        ).model_copy(update={"assessment": None, "assessment_stamp": None})
        for row in rows
    }


def rematch(jobs: GraphJobs, *, manual: list[Manual] | None = None) -> Preview:
    return _match(jobs, set(), manual)


def inspect_rematch(jobs: GraphJobs) -> Preview:
    """画面への応答直前に前版と現行版の権限と出典をもう一度確認する。"""
    preview = _match(jobs, set(), None, inspect=True)
    if preview != _match(jobs, set(), None, inspect=True):
        raise BuildConflict
    return preview


def review_ids(jobs: GraphJobs) -> set[str]:
    """旧版の修正や識別子は渡さず、現在も両版で根拠を読める項目だけを示す。"""
    keys: set[str] = set()
    if _match(jobs, keys, []).partial:
        raise BuildConflict
    return keys


def _match(
    jobs: GraphJobs, review: set[str], manual: list[Manual] | None, *, inspect: bool = False
) -> Preview:
    if not jobs.active or not (head := _head(jobs.conn, jobs.kb_id)):
        raise KeyError
    current = str(head["build_id"])
    empty = Preview(build_id=current, items=[], partial=False)
    previous = _fetch_one(
        jobs.conn,
        f"""SELECT b.build_id,c.config_digest FROM rag_kb_graph_builds b
        JOIN rag_kb_graph_configs c ON c.knowledge_base_id=b.knowledge_base_id
            AND c.revision=b.config_revision
        WHERE b.knowledge_base_id=:kb AND b.state='PUBLISHED'
            AND b.expected_generation=:generation - 2 AND NOT ({DELETED})""",
        {"kb": jobs.kb_id, "generation": head["generation"]},
    )
    if not previous:
        return empty
    changed = previous["config_digest"] != head["config_digest"]
    if changed and not inspect:
        return empty
    before = str(previous["build_id"])
    budget, prior_budget = _Budget(MAX_EVIDENCE_ROWS + 1), _Budget(MAX_EVIDENCE_ROWS + 1)
    now = _read(jobs.conn, jobs.kb_id, {}, budget, original=True)
    old = _read(jobs.conn, jobs.kb_id, {}, prior_budget, original=True, previous_build=before)
    # 切り詰め後には同じ候補がないと断定できない。
    if min(budget.remaining, prior_budget.remaining) <= 0 or old.partial or now.partial:
        return Preview(build_id=current, items=[], partial=True)
    left, right = _unique(old), _unique(now)
    shared = sorted(left.keys() & right.keys())
    keys = [left[fp][0] for fp in shared]
    if manual is not None:
        keys.extend(("e", e.item_id) for e in old.edges if e.manual)
    prior = _edits(jobs, before, list(labels(old)) if inspect else keys, published=True)
    if manual is not None:
        endpoints = {left[fp][0][1]: right[fp][0][1] for fp in shared if left[fp][0][0] == "n"}
        collect(old, now, endpoints, prior, review, manual)
    existing = _edits(
        jobs,
        current,
        list(labels(now)) if inspect else [right[fp][0] for fp in shared],
        published=False,
    )
    if inspect:
        empty.conflicts, limited = conflicts(
            old,
            now,
            prior,
            existing,
            {left[fp][0]: right[fp][0] for fp in shared},
            changed=changed,
        )
        empty.review_incomplete = limited
        if changed:
            return empty
    publication = _settings(
        {
            "revision": head["latest_revision"],
            "config_json": head["latest_json"],
            "config_digest": head["latest_digest"],
        }
    ).config.publication
    old_nodes = {n.item_id: n for n in old.nodes}
    new_nodes = {n.item_id: n for n in now.nodes}
    for fp in shared:
        key, item_id, label = right[fp]
        edit = prior.get(left[fp][0])
        if not edit or key in existing:
            continue
        review.add(item_id)
        if edit.alias_proofs:
            if key[0] != "n":
                continue
            try:
                edit = rebind(old_nodes[left[fp][0][1]], new_nodes[key[1]], edit)
            except ValueError:
                continue
        if not edit.merge_into and not edit.identifier:
            empty.items.append(
                Match(
                    label=label,
                    target_id=key[1],
                    request=SaveEdit(
                        build_id=current,
                        item_id=item_id,
                        expected_revision=0,
                        expected_publication=publication,
                        edit=edit,
                    ),
                )
            )
    return empty
