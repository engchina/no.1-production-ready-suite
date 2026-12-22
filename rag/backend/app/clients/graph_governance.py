"""公開版と原文の認可を確認してから修正を追記する。"""

import json

from pr_backend_core.api import OffsetParams

from app.clients.graph_assessment import context, prepare, sanitized
from app.clients.graph_authorized import (
    MAX_EVIDENCE_ROWS,
    AuthorizedEdge,
    AuthorizedGraph,
    _Budget,
    _head,
    _read,
)
from app.clients.graph_config_store import _settings
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_manual_edge import allowed_types, attach_proof, release_edge, stage_edge
from app.clients.oracle import (
    _execute,
    _fetch_all,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
    _json_loads,
)
from app.rag.graph_aliases import for_save
from app.rag.graph_build_config import GraphBuildConfig
from app.rag.graph_search import _id, verified_source
from app.rag.graph_source_evidence import GraphSourceScope
from app.rag.graph_type_policy import Entity, Relation, review_types
from app.rag.request_context import current_audit_request_context
from app.schemas.graph_governance import (
    MAPPING_ACTOR,
    ChangedItem,
    Changes,
    CreateEdge,
    EditRevision,
    EditType,
    Governance,
    GraphEdit,
    IdentifierSource,
    MergeChoice,
    PublishEdit,
    RelationChoice,
    SaveEdit,
)
from app.security.permissions import GRAPH_PUBLISH


def _target(graph: AuthorizedGraph, key: str) -> int:
    for item in graph.nodes if key.startswith("n_") else graph.edges:
        if _id(item, key[0], item.item_id) == key:
            return item.item_id
    raise KeyError


def _check_types(
    jobs: GraphJobs, build: str, config: GraphBuildConfig, original: AuthorizedGraph
) -> None:
    # 端点を変える訂正が、読めない関係を含む厳格な型制約を壊さないよう全件確認する。
    total = _fetch_one(
        jobs.conn,
        """SELECT
        (SELECT COUNT(*) FROM rag_kb_graph_nodes WHERE knowledge_base_id=:kb AND build_id=:job)
        +(SELECT COUNT(*) FROM rag_kb_graph_edges WHERE knowledge_base_id=:kb AND build_id=:job)
        AS n FROM dual""",
        {"kb": jobs.kb_id, "job": build},
    )
    if not total or _int_value(total["n"]) != len(original.nodes) + len(original.edges):
        raise BuildConflict
    graph = _read(jobs.conn, jobs.kb_id, {}, _Budget(MAX_EVIDENCE_ROWS))
    if graph.partial or len(graph.nodes) != len(original.nodes):
        raise BuildConflict
    scope = GraphSourceScope(None, jobs.kb_id, build, "published", "published", 1)
    review = review_types(
        scope,
        config,
        [Entity(scope, n.item_id, n.type_name) for n in graph.nodes],
        [Relation(scope, e.item_id, e.type_name, e.source_id, e.target_id) for e in graph.edges],
    )
    if not all(d.allowed for d in (*review.entities.values(), *review.relations.values())):
        raise BuildConflict


def _check_merge(jobs: GraphJobs, key: str, edit: GraphEdit, original: AuthorizedGraph) -> None:
    graph = _read(jobs.conn, jobs.kb_id, {}, _Budget(MAX_EVIDENCE_ROWS))
    nodes = {_id(n, "n", n.item_id): n for n in graph.nodes}
    if key not in nodes or graph.partial:
        raise BuildConflict
    base = next(n for n in original.nodes if n.item_id == nodes[key].item_id)
    # 型を変える操作と統合を同時に行わない。代表を別の実体へ付け替える連鎖も作らない。
    if (edit.type_id or base.type_id) != nodes[key].type_id and (
        edit.merge_into or any(n.merge_into == key for n in graph.nodes)
    ):
        raise BuildConflict
    if not edit.merge_into:
        _not_representative(jobs, base.build_id, key)
        return
    target = nodes.get(edit.merge_into)
    if (
        not target
        or target.item_id == base.item_id
        or target.merge_into
        or (target.type_id, target.type_name) != (nodes[key].type_id, nodes[key].type_name)
        or any(n.merge_into == key for n in graph.nodes)
    ):
        raise BuildConflict
    _not_representative(jobs, base.build_id, key)


def _not_representative(jobs: GraphJobs, build: str, key: str) -> None:
    # 認可済みの部分だけを見て、非公開の項目から参照されている代表を付け替えない。
    conflict = _fetch_one(
        jobs.conn,
        """SELECT 1 AS in_use FROM (
           SELECT edit_json, ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY revision DESC) AS rn
           FROM rag_kb_graph_edits
           WHERE knowledge_base_id=:kb AND build_id=:job AND item_kind='n' AND state='PUBLISHED'
        ) WHERE rn=1 AND JSON_VALUE(edit_json,'$.merge_into')=:owner_key
        FETCH FIRST 1 ROW ONLY""",
        {"kb": jobs.kb_id, "job": build, "owner_key": key},
    )
    if conflict:
        raise BuildConflict


def _check_identity(jobs: GraphJobs, key: str, edit: GraphEdit, original: AuthorizedGraph) -> None:
    proof = edit.identifier
    if proof is None:
        return
    node = next(n for n in original.nodes if _id(n, "n", n.item_id) == key)
    if edit.merge_into or not verified_source(node, proof):
        raise BuildConflict
    # 閲覧できない項目と重複する番号も二重登録させない。内容や対象 ID は返さない。
    if _fetch_one(
        jobs.conn,
        """SELECT 1 AS in_use FROM (
           SELECT edit_json,ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY revision DESC) AS rn
           FROM rag_kb_graph_edits WHERE knowledge_base_id=:kb AND build_id=:job
             AND item_id<>:item AND item_kind='n' AND state='PUBLISHED'
        ) WHERE rn=1 AND JSON_VALUE(edit_json,'$.identifier.namespace')=:ns
          AND JSON_VALUE(edit_json,'$.identifier.value')=:code_value FETCH FIRST 1 ROW ONLY""",
        {
            "kb": jobs.kb_id,
            "job": node.build_id,
            "item": node.item_id,
            "ns": proof.namespace,
            "code_value": proof.value,
        },
    ):
        raise BuildConflict


def create_edge(jobs: GraphJobs, request: CreateEdge) -> Governance:
    item = stage_edge(jobs, request)
    return governance(
        jobs,
        item,
        SaveEdit(
            build_id=request.build_id,
            item_id=item,
            expected_revision=0,
            expected_publication=request.expected_publication,
            edit=GraphEdit(type_id=request.type_id),
        ),
        creating_pending=request.defer_proof,
    )


def _assessment_graph(jobs: GraphJobs, edge: AuthorizedEdge) -> AuthorizedGraph:
    current = _read(jobs.conn, jobs.kb_id, {}, _Budget(MAX_EVIDENCE_ROWS))
    # 未公開の手動追加や分類候補は通常の検索結果に含まれない。原文の権限も再照合する。
    original = _read(jobs.conn, jobs.kb_id, {}, _Budget(MAX_EVIDENCE_ROWS), original=True)
    if original.partial or edge not in original.edges:
        raise BuildConflict
    return current


def governance(
    jobs: GraphJobs,
    key: str,
    request: PublishEdit | None = None,
    *,
    creating_pending: bool = False,
    paging: OffsetParams | None = None,
    expected_revision: int | None = None,
) -> Governance:
    paging = paging or OffsetParams(limit=50, offset=0)
    if not jobs.active:
        raise KeyError
    head = _head(jobs.conn, jobs.kb_id)
    if not head:
        raise KeyError
    config = _settings(head).config
    latest = _settings(
        {
            "revision": head["latest_revision"],
            "config_json": head["latest_json"],
            "config_digest": head["latest_digest"],
        }
    ).config
    build = str(head["build_id"])
    if isinstance(request, SaveEdit) and request.expected_publication != latest.publication:
        raise BuildConflict
    if request and (request.build_id != build or request.item_id != key):
        raise BuildConflict
    budget = _Budget(MAX_EVIDENCE_ROWS)
    graph = _read(jobs.conn, jobs.kb_id, {}, budget, original=True)
    try:
        target = _target(graph, key)
    except KeyError as exc:
        if graph.partial or budget.remaining <= 0:
            raise BuildConflict from exc
        raise
    kind = key[0]
    args: dict[str, object] = {"kb": jobs.kb_id, "job": build, "kind": kind, "item": target}
    rows = _fetch_all(
        jobs.conn,
        # 途中のページでも最新の下書きと版を同一の読み取りで確定する。
        """SELECT revision,state,actor_uuid,created_at,edit_json,history_total FROM (
          SELECT revision,state,actor_uuid,SYS_EXTRACT_UTC(created_at) AS created_at,edit_json,
            ROW_NUMBER() OVER (ORDER BY revision DESC) AS pos, COUNT(*) OVER () AS history_total
          FROM rag_kb_graph_edits WHERE knowledge_base_id=:kb AND build_id=:job
            AND item_kind=:kind AND item_id=:item
        ) WHERE pos=1 OR (pos>:first_pos AND pos<=:last_pos) ORDER BY revision DESC""",
        {**args, "first_pos": paging.offset, "last_pos": paging.end},
    )
    history = [
        EditRevision.model_validate({**r, "edit": _json_loads(r["edit_json"])}) for r in rows
    ]
    revision = history[0].revision if history else 0
    draft = history[0].edit if history and history[0].state == "REVIEW" else None
    if (paging.offset or expected_revision is not None) and expected_revision != revision:
        raise BuildConflict
    latest_actor = history[0].actor_uuid if history else None
    total = _int_value(rows[0].get("history_total", len(rows))) if rows else 0
    if paging.offset:
        history = history[1:]
    active = _fetch_one(
        jobs.conn,
        """SELECT edit_json FROM rag_kb_graph_edits
        WHERE knowledge_base_id=:kb AND build_id=:job AND item_kind=:kind AND item_id=:item
            AND state='PUBLISHED' ORDER BY revision DESC FETCH FIRST 1 ROW ONLY""",
        args,
    )
    published = GraphEdit.model_validate(_json_loads(active["edit_json"])) if active else None
    mapped = config.entity_mappings if kind == "n" else config.relation_mappings
    aliases = {m.source for m in mapped}
    definitions = config.entity_types if kind == "n" else config.relation_types
    directions = {t.id: t.directed for t in config.relation_types}
    types = [
        EditType(id=t.id, name=t.name, directed=directions.get(t.id, True))
        for t in definitions
        if t.id not in aliases
    ]
    if request is None:
        visible = {_id(n, "n", n.item_id) for n in graph.nodes}
        for value in [published, draft, *(row.edit for row in history)]:
            if value and value.merge_into and value.merge_into not in visible:
                value.merge_into = None
        choices = []
        relations = []
        edge = None
        assessment_context = None
        endpoints: dict[int, str] = {}
        proof_sources = []
        sources = []
        if kind == "e":
            edge = next(e for e in graph.edges if e.item_id == target)
            reviewed = [
                e for e in [published, draft, *(r.edit for r in history)] if e and e.assessment
            ]
            current = _assessment_graph(jobs, edge)
            endpoints = {n.item_id: n.title for n in current.nodes}
            if current.partial or not {edge.source_id, edge.target_id} <= endpoints.keys():
                raise BuildConflict
            if edge.requires_proof:
                parent = next(n for n in current.nodes if n.item_id == edge.source_id)
                proof_sources = [
                    IdentifierSource(
                        document_id=r.document_id,
                        source_id=_id(parent, "s", r.document_id, r.chunk_set_id, r.chunk_id),
                        text=r.text,
                    )
                    for r in parent.evidence
                ]
            else:
                sanitized(edge, current, reviewed)
                assessment_context = context(edge, current)
            sources = [
                IdentifierSource(
                    document_id=r.document_id,
                    source_id=_id(edge, "s", r.document_id, r.chunk_set_id, r.chunk_id),
                    text=r.text,
                )
                for r in edge.evidence
            ]
        if kind == "n":
            node = next(n for n in graph.nodes if n.item_id == target)
            sources = [
                IdentifierSource(
                    document_id=r.document_id,
                    source_id=_id(node, "s", r.document_id, r.chunk_set_id, r.chunk_id),
                    text=r.text,
                )
                for r in node.evidence
            ]
            current = _read(jobs.conn, jobs.kb_id, {}, _Budget(MAX_EVIDENCE_ROWS))
            if current.partial:
                raise BuildConflict
            actual = next((n for n in current.nodes if n.item_id == target), None)
            if not actual:
                raise BuildConflict
            allowed_by_type: dict[str | None, list[str]] = {}
            for n in current.nodes:
                if n.item_id == target or n.merge_into or not n.evidence:
                    continue
                choice = MergeChoice(
                    item_id=_id(n, "n", n.item_id), label=n.title, excerpt=n.evidence[0].text[:90]
                )
                if (n.type_id, n.type_name) == (actual.type_id, actual.type_name):
                    choices.append(choice)
                if actual.merge_into or config.entities_only:
                    continue
                if config.relation_types and n.type_id not in allowed_by_type:
                    allowed_by_type[n.type_id] = allowed_types(config, actual.type_id, n.type_id)
                relations.append(
                    RelationChoice(
                        **choice.model_dump(), allowed_type_ids=allowed_by_type.get(n.type_id)
                    )
                )
        current_type = (draft or published or GraphEdit()).type_id
        suggested = bool(edge and edge.mapping and draft and latest_actor == MAPPING_ACTOR)
        return Governance(
            assessment_context=assessment_context,
            directed=directions.get(current_type, True)
            if current_type
            else (edge.directed if edge else True),
            relation_choices=relations,
            relation_label=next((t.name for t in types if t.id == current_type), edge.type_name)
            if edge and not suggested
            else None,
            source_label=endpoints.get(edge.source_id) if edge else None,
            target_label=endpoints.get(edge.target_id) if edge else None,
            relation_types=[
                EditType(id=t.id, name=t.name, directed=t.directed)
                for t in config.relation_types
                if t.id not in {m.source for m in config.relation_mappings}
            ],
            manual=bool(edge and edge.manual),
            reference_suggestions=(
                config.mode == "strict"
                and bool(sources)
                and budget.remaining > 0
                and any(
                    directions.get(type_id, False)
                    for choice in relations
                    for type_id in choice.allowed_type_ids or ()
                )
            ),
            ai_suggested=suggested,
            entities_only=config.entities_only,
            merge_choices=choices,
            identifier_sources=sources,
            proof_sources=proof_sources,
            requires_proof=bool(edge and edge.requires_proof),
            choices_partial=budget.remaining <= 0,
            build_id=build,
            revision=revision,
            publication=latest.publication,
            item_id=key,
            kind="node" if kind == "n" else "edge",
            types=types,
            published=published,
            draft=draft,
            history=history,
            history_total=total,
        )
    jobs._writing()
    if request.expected_revision != revision:
        raise BuildConflict
    edit = request.edit if isinstance(request, SaveEdit) else draft
    if (
        not edit
        or (kind == "n" and edit.hidden)
        or (
            kind == "e"
            and (
                edit.name or edit.aliases or edit.alias_proofs or edit.merge_into or edit.identifier
            )
        )
        or (edit.type_id and edit.type_id not in {t.id for t in types})
        or len(set(edit.aliases)) != len(edit.aliases)
    ):
        raise BuildConflict
    if isinstance(request, SaveEdit) and (
        request.assess != bool(edit.assessment) or edit.assessment_stamp is not None
    ):
        raise BuildConflict
    pending = next(
        (e for e in graph.edges if kind == "e" and e.item_id == target and e.requires_proof), None
    )
    proof = request.proof_source_id if isinstance(request, SaveEdit) else None
    if pending:
        if published or not isinstance(request, SaveEdit) or graph.partial or budget.remaining <= 0:
            raise BuildConflict
        if creating_pending:
            if revision or proof or edit != GraphEdit(type_id=pending.type_id):
                raise BuildConflict
        elif proof and draft and edit == GraphEdit():
            attach_proof(jobs, pending, config, proof)
            edit = draft
        else:
            raise BuildConflict
    elif proof or creating_pending:
        raise BuildConflict
    if edit.assessment:
        if kind != "e" or edit.hidden or graph.partial or budget.remaining <= 0:
            raise BuildConflict
        link = next(e for e in graph.edges if e.item_id == target)
        current = _assessment_graph(jobs, link)
        if isinstance(request, SaveEdit) and request.assessment_context != context(link, current):
            raise BuildConflict
        edit = prepare(
            link,
            current,
            edit,
            save=isinstance(request, SaveEdit),
        )
    if kind == "n":
        # 従来の編集画面から名称だけを直しても統合を解除しない。明示的な null で分離する。
        previous = draft or published
        owners = {_id(n, "n", n.item_id) for n in graph.nodes}
        if any(
            prior and prior.merge_into and prior.merge_into not in owners
            for prior in (draft, published)
        ):
            raise BuildConflict
        if previous and "merge_into" not in edit.model_fields_set:
            edit = edit.model_copy(update={"merge_into": previous.merge_into})
        if previous and "identifier" not in edit.model_fields_set:
            edit = edit.model_copy(update={"identifier": previous.identifier})
        try:
            edit = for_save(next(n for n in graph.nodes if n.item_id == target), edit, previous)
        except ValueError as exc:
            raise BuildConflict from exc
        _check_identity(jobs, key, edit, graph)
        if edit.merge_into or edit.type_id != (published.type_id if published else None):
            _check_merge(jobs, key, edit, graph)
    state = (
        "REVIEW"
        if isinstance(request, SaveEdit)
        and (
            pending is not None
            or latest.publication == "manual"
            or GRAPH_PUBLISH not in current_audit_request_context().graph_actions
        )
        else "PUBLISHED"
    )
    if kind == "e" and state == "PUBLISHED":
        link = next(e for e in graph.edges if e.item_id == target)
        if link.mapping and not edit.hidden:
            if config.mode == "strict" and not edit.type_id:
                raise BuildConflict
            if edit.type_id:
                current = _read(jobs.conn, jobs.kb_id, {}, _Budget(MAX_EVIDENCE_ROWS))
                ends = {n.item_id: n.type_id for n in current.nodes}
                if (
                    current.partial
                    or link.source_id not in ends
                    or link.target_id not in ends
                    or edit.type_id
                    not in allowed_types(config, ends[link.source_id], ends[link.target_id])
                ):
                    raise BuildConflict
        if link.manual and not edit.hidden:
            release_edge(jobs, link, config, edit, initial=published is None or published.hidden)
    payload = edit.model_dump(mode="json")
    if edit.assessment_stamp:
        payload["assessment_stamp"] = edit.assessment_stamp
    _execute(
        jobs.conn,
        """INSERT INTO rag_kb_graph_edits
        (knowledge_base_id,build_id,item_kind,item_id,revision,state,actor_uuid,edit_json)
        VALUES (:kb,:job,:kind,:item,:rev,:state,:actor,:payload)""",
        {
            **args,
            "rev": revision + 1,
            "state": state,
            "actor": jobs.actor,
            "payload": _json_bind(payload),
        },
        input_sizes=_json_input_sizes("payload"),
    )
    if (
        config.mode == "strict"
        and state == "PUBLISHED"
        and (
            edit.type_id != (published.type_id if published else None)
            or (published and published.hidden and not edit.hidden)
        )
    ):
        _check_types(jobs, build, config, graph)
    return governance(jobs, key)


def changes(jobs: GraphJobs) -> Changes:
    """非表示にした関係も、現行版の全出典を読める管理者だけが再確認できる。"""
    if not jobs.active:
        raise KeyError
    budget = _Budget(MAX_EVIDENCE_ROWS)
    graph = _read(jobs.conn, jobs.kb_id, {}, budget, original=True)
    return changes_for_graph(jobs, graph, partial=graph.partial or budget.remaining <= 0)


def changes_for_graph(jobs: GraphJobs, graph: AuthorizedGraph, *, partial: bool) -> Changes:
    """出典を認可済みの管理用グラフにある項目の修正だけを調べる。"""
    if not graph.nodes:
        return Changes(items=[], partial=partial)
    names = {n.item_id: n.title for n in graph.nodes}
    labels = {("n", n.item_id): (_id(n, "n", n.item_id), n.title) for n in graph.nodes}
    edges = {e.item_id: e for e in graph.edges}
    for e in graph.edges:
        labels["e", e.item_id] = (_id(e, "e", e.item_id), "")
    rows = _fetch_all(
        jobs.conn,
        """SELECT e.item_kind,e.item_id, MAX(e.revision) AS revision,
        MAX(e.state) KEEP (DENSE_RANK LAST ORDER BY e.revision) AS last_state,
        MAX(JSON_VALUE(e.edit_json,'$.type_id'))
            KEEP (DENSE_RANK LAST ORDER BY e.revision) AS latest_type,
        MAX(CASE WHEN e.state='PUBLISHED' THEN JSON_VALUE(e.edit_json,'$.hidden') END)
        KEEP (DENSE_RANK LAST ORDER BY CASE WHEN e.state='PUBLISHED' THEN e.revision ELSE 0 END)
        AS hidden
        FROM rag_kb_graph_edits e JOIN JSON_TABLE(:ids,'$[*]' COLUMNS
           (kind VARCHAR2(1) PATH '$[0]',num NUMBER PATH '$[1]')) x
           ON x.kind=e.item_kind AND x.num=e.item_id
        WHERE e.knowledge_base_id=:kb AND e.build_id=:job
        GROUP BY e.item_kind,e.item_id ORDER BY MAX(e.created_at) DESC,e.item_kind,e.item_id""",
        {"kb": jobs.kb_id, "job": graph.nodes[0].build_id, "ids": json.dumps(list(labels))},
    )
    directions: dict[str, bool] = {}
    if any(r["item_kind"] == "e" and r.get("latest_type") for r in rows):
        head = _head(jobs.conn, jobs.kb_id)
        if not head or head["build_id"] != graph.nodes[0].build_id:
            raise BuildConflict
        directions = {t.id: t.directed for t in _settings(head).config.relation_types}
    items = []
    for row in rows:
        kind = str(row["item_kind"])
        num = _int_value(row["item_id"])
        key, label = labels[kind, num]
        if kind == "e":
            edge = edges[num]
            directed = directions.get(str(row.get("latest_type") or ""), edge.directed)
            label = (" → " if directed else " ↔ ").join(
                (names[edge.source_id], names[edge.target_id])
            )
        items.append(
            ChangedItem(
                item_id=key,
                kind="node" if kind == "n" else "edge",
                label=label,
                hidden=row["hidden"] == "true",
                has_draft=row["last_state"] == "REVIEW",
                revision=_int_value(row["revision"]),
            )
        )
    return Changes(items=items, partial=partial)
