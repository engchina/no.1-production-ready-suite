"""現在の文書をすべて読める KB 管理者が再構築の要否を判断するための概要。"""

import json

from app.clients.graph_config_store import _read_sql, _settings
from app.clients.graph_diff import diff_blocked, diff_state, failed_members
from app.clients.graph_dispatch import execution
from app.clients.graph_job_store import _ACTIVE, BuildConflict, GraphJobs, limited_view
from app.clients.oracle import (
    _fetch_all,
    _fetch_one,
    _int_value,
    _json_loads,
    _oracle_access_predicate_sql,
    _with_tenant_bind,
)
from app.schemas.graph_overview import GraphOverview, PublishedGraph, member_digests, member_key


def _compare(
    result: GraphOverview,
    published: PublishedGraph,
    old: object,
    current: dict[str, str],
    same_manifest: bool,
) -> bool:
    """過去の原文を再認可できないときは、旧版の件数を返さない。"""
    restricted = limited_view()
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


def _diff(
    jobs: GraphJobs,
    result: GraphOverview,
    rows: list[dict[str, object]],
    revision: int,
    manifest: str,
) -> None:
    """差分を反映できるかと、前の反映で残ったもの。"""
    state = diff_state(jobs)
    policy = execution(jobs)
    result.diff_blocked = diff_blocked(
        state,
        revision=revision,
        manifest=manifest,
        result_digest=policy.result_digest if policy else None,
    )
    result.diff_unfinished = bool(state and state["unfinished"])
    failed = failed_members(state)
    # 対象の全文書を読めることは確認済み（`preview`）。外した文書の名前は出さない。
    ids = sorted({str(r["member_id"]) for r in rows if member_key(r["member_id"]) in failed})
    if ids:
        result.failed_files = [
            str(row["file_name"])
            for row in _fetch_all(
                jobs.conn,
                f"""SELECT d.file_name FROM rag_documents d WHERE d.document_id IN (
                SELECT id FROM JSON_TABLE(:ids,'$[*]' COLUMNS (id VARCHAR2(256) PATH '$')))
                AND {_oracle_access_predicate_sql(alias="d")}
                ORDER BY d.file_name""",
                _with_tenant_bind({"ids": json.dumps(ids)}),
            )
        ]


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
            (SELECT COUNT(*) FROM rag_kb_graph_edges
              WHERE knowledge_base_id=:kb AND build_id=:id) AS edges
            FROM dual""",
            {"kb": kb, "id": published.build_id},
        )
        if counts:
            published.node_count = _int_value(counts["nodes"])
            published.edge_count = _int_value(counts["edges"])
    result.published = published
    _diff(jobs, result, rows, settings.revision, snapshot.manifest_digest)
    if jobs.preview(archived=True) != snapshot:
        raise BuildConflict
    return result
