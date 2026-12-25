"""KB の Graph を削除する。設定・構築の履歴・過去のチャットは残す（#7167）。"""

from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_retention import DELETED, Retired
from app.clients.oracle import _execute, _fetch_all


def delete_graph(jobs: GraphJobs) -> list[Retired]:
    """公開を外して写しを消し、続けて Oracle の物を回収する構築を返す。

    Oracle の Graph の削除は DDL で、このトランザクションに含められない。先に公開を外して
    確定するので、回収が途中で失敗しても検索には使われず、定期の回収が続きを行う。
    """
    jobs._writing()
    binds: dict[str, object] = {"kb": jobs.kb_id}
    builds = _fetch_all(
        jobs.conn,
        f"""SELECT b.build_id,b.state,b.graph_name,k.tenant_id_hash,
        (SELECT COUNT(*) FROM rag_kb_graph_build_events e
            WHERE e.knowledge_base_id=b.knowledge_base_id AND e.build_id=b.build_id
            AND e.step_code='CANDIDATE_RECLAIMED') AS reclaimed,
        CASE WHEN {DELETED} THEN 1 ELSE 0 END AS deleted
        FROM rag_kb_graph_builds b
        JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
        WHERE b.knowledge_base_id=:kb ORDER BY b.build_id""",
        binds,
    )
    if any(row["state"] in ("QUEUED", "RUNNING", "CANCELLING") for row in builds):
        raise BuildConflict
    _execute(jobs.conn, "DELETE FROM rag_kb_graph_heads WHERE knowledge_base_id=:kb", binds)
    # 関係の行は、ノードの外部キーの CASCADE で一緒に消える。
    for table in ("edits", "nodes"):
        _execute(jobs.conn, f"DELETE FROM rag_kb_graph_{table} WHERE knowledge_base_id=:kb", binds)
    # 履歴に出す受付時の規模とモデルだけを残し、抽出の結果から作った値を消す。
    _execute(
        jobs.conn,
        """UPDATE rag_kb_graph_builds SET usage_json=JSON_TRANSFORM(usage_json,
        REMOVE '$.member_digests', REMOVE '$.relation_mapping_pairs',
        REMOVE '$.relation_mapping_digest')
        WHERE knowledge_base_id=:kb AND usage_json IS NOT NULL""",
        binds,
    )
    for row in builds:
        if row["state"] == "REVIEW":
            jobs.cancel(str(row["build_id"]))
        elif row["state"] == "PUBLISHED" and not row["deleted"]:
            jobs._event(str(row["build_id"]), "GRAPH_DELETED")
    return [
        Retired(
            jobs.kb_id,
            str(row["build_id"]),
            str(row["tenant_id_hash"]) if row["tenant_id_hash"] else None,
            True,
            False,
        )
        for row in builds
        if row["graph_name"] and not row["reclaimed"]
    ]
