"""現在の文書をすべて読める KB 管理者が再構築の要否を判断するための概要。"""

from app.clients.graph_config_store import _read_sql, _settings
from app.clients.graph_job_store import _ACTIVE, BuildConflict, GraphJobs
from app.clients.oracle import _fetch_one, _int_value, _json_loads, _with_tenant_bind
from app.rag.request_context import current_audit_request_context
from app.schemas.graph_overview import GraphOverview, PublishedGraph, member_digests


def _compare(
    result: GraphOverview,
    published: PublishedGraph,
    old: object,
    current: dict[str, str],
    same_manifest: bool,
) -> bool:
    """過去の原文を再認可できないときは、旧版の件数を返さない。"""
    actor = current_audit_request_context()
    restricted = any(
        scope is not None
        for scope in (
            actor.allowed_knowledge_base_ids,
            actor.allowed_document_ids,
            actor.allowed_category_names,
        )
    )
    if (
        not isinstance(old, dict)
        or not old
        or not all(isinstance(value, str) and len(value) == 129 for value in old.values())
    ):
        if not same_manifest:
            result.change_reasons.append("MANIFEST")
        return same_manifest or not restricted
    added, removed = current.keys() - old.keys(), old.keys() - current.keys()
    changed = sum(current[key] != old[key] for key in current.keys() & old.keys())
    # 同じ正本の再解析なら現在の読取権限を確認できている。正本の交代は別に扱う。
    source_changed = any(current[key][:64] != old[key][:64] for key in current.keys() & old.keys())
    if restricted and (removed or source_changed):
        result.change_reasons.append("MANIFEST")
        return False
    published.document_count = len(old)
    result.added_count = len(added)
    result.removed_count = len(removed)
    result.changed_count = changed
    if added or removed:
        result.change_reasons.append("MEMBERSHIP")
    if changed:
        result.change_reasons.append("CONTENT")
    return True


def overview(jobs: GraphJobs) -> GraphOverview:
    # アーカイブした KB でも、残っている Graph を見て削除できるようにする。
    rows: list[dict[str, object]] = []
    snapshot = jobs.preview(capture=rows, archived=True)
    conn, kb = jobs.conn, jobs.kb_id
    config = _fetch_one(conn, _read_sql(), _with_tenant_bind({"kb_id": kb}))
    if not config:
        raise KeyError
    settings = _settings(config)
    if settings.revision != snapshot.config_revision:
        raise BuildConflict
    active = _fetch_one(
        conn,
        f"""SELECT build_id FROM rag_kb_graph_builds
        WHERE knowledge_base_id=:kb AND {_ACTIVE}""",
        {"kb": kb},
    )
    result = GraphOverview(
        publication=settings.config.publication,
        document_count=snapshot.document_count,
        ready_count=snapshot.ready_count,
        change_reasons=[],
        active_build=jobs.get(str(active["build_id"])) if active else None,
    )
    head = _fetch_one(
        conn,
        """SELECT h.build_id,h.generation,
        SYS_EXTRACT_UTC(h.published_at) AS published_at,
        b.config_revision,b.manifest_digest,b.usage_json
        FROM rag_kb_graph_heads h JOIN rag_kb_graph_builds b
        ON b.knowledge_base_id=h.knowledge_base_id AND b.build_id=h.build_id
        WHERE h.knowledge_base_id=:kb AND b.state='PUBLISHED'""",
        {"kb": kb},
    )
    if not head:
        if snapshot.generation:
            raise BuildConflict
        return result
    published = PublishedGraph.model_validate(head)
    if published.generation != snapshot.generation:
        raise BuildConflict
    if published.config_revision != settings.revision:
        result.change_reasons.append("CONFIG")
    old = _json_loads(head["usage_json"]).get("member_digests")
    if _compare(
        result,
        published,
        old,
        member_digests(rows),
        snapshot.manifest_digest == head["manifest_digest"],
    ):
        counts = _fetch_one(
            conn,
            """SELECT
            (SELECT COUNT(*) FROM rag_kb_graph_nodes
              WHERE knowledge_base_id=:kb AND build_id=:id) AS nodes,
            (SELECT COUNT(*) FROM rag_kb_graph_edges g
              WHERE g.knowledge_base_id=:kb AND g.build_id=:id
                AND NOT JSON_EXISTS(g.edge_json,'$.review')
                AND (NOT JSON_EXISTS(g.edge_json,'$.suggestion') OR (
                  SELECT CASE WHEN JSON_VALUE(e.edit_json,'$.type_id') IS NOT NULL
                       AND JSON_VALUE(e.edit_json,'$.hidden')='false' THEN 1 ELSE 0 END
                  FROM rag_kb_graph_edits e WHERE e.knowledge_base_id=g.knowledge_base_id
                    AND e.build_id=g.build_id AND e.item_kind='e' AND e.item_id=g.edge_id
                    AND e.state='PUBLISHED' ORDER BY e.revision DESC FETCH FIRST 1 ROW ONLY
                )=1)) AS edges
            FROM dual""",
            {"kb": kb, "id": published.build_id},
        )
        if counts:
            published.node_count = _int_value(counts["nodes"])
            published.edge_count = _int_value(counts["edges"])
    result.published = published
    if jobs.preview(archived=True) != snapshot:
        raise BuildConflict
    return result
