"""KB の Graph を削除する。設定・構築の履歴・過去の回答は残す（#7167）。"""

import logging
from collections.abc import Callable

from oracledb import DatabaseError

from app.clients import graph_expiration
from app.clients.graph_candidate_cleanup import CandidateUnconfirmed
from app.clients.graph_job_store import _ACTIVE, BuildConflict, GraphJobs
from app.clients.graph_retention import DELETED, Retired, check_removable, remove
from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute,
    _fetch_all,
    oracle_error_log_fields,
)

logger = logging.getLogger(__name__)


class GraphsRemain(Exception):
    """消せない Graph が残っている。管理表を消すと、だれも回収できなくなる。"""

    def __init__(self, *, unpublished: bool) -> None:
        super().__init__()
        # 公開中の Graph が残っていないか。残っていれば、Graph 検索は今までどおり使える。
        self.unpublished = unpublished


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
        raise BuildConflict("BUSY")
    _execute(jobs.conn, "DELETE FROM rag_kb_graph_heads WHERE knowledge_base_id=:kb", binds)
    # 関係の行は、ノードの外部キーの CASCADE で一緒に消える。
    _execute(jobs.conn, "DELETE FROM rag_kb_graph_nodes WHERE knowledge_base_id=:kb", binds)
    # 履歴に出す受付時の規模とモデルだけを残し、抽出の結果から作った値を消す。
    _execute(
        jobs.conn,
        """UPDATE rag_kb_graph_builds SET usage_json=JSON_TRANSFORM(usage_json,
        REMOVE '$.member_digests',REMOVE '$.failed_members')
        WHERE knowledge_base_id=:kb AND usage_json IS NOT NULL""",
        binds,
    )
    for row in builds:
        if row["state"] == "PUBLISHED" and not row["deleted"]:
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


def delete_all_graphs(conn: OracleConnectionProtocol, keep_alive: Callable[[], None]) -> None:
    """システムテーブルの全再作成の前に、記録のある Graph をすべて消す（#7325）。

    Graph には 1 分ごとのジョブ・トリガー・原文の写しがあり、名前の記録は管理表にだけある。
    使っていないものから消し、消せないものがあれば、使用中の Graph に触らずに止める。
    """
    builds = """FROM rag_kb_graph_builds b WHERE b.graph_name IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM rag_kb_graph_build_events e
            WHERE e.knowledge_base_id=b.knowledge_base_id AND e.build_id=b.build_id
            AND e.step_code='CANDIDATE_RECLAIMED')"""

    def stop_if_running() -> None:
        if _fetch_all(conn, f"SELECT 1 AS busy FROM rag_kb_graph_builds WHERE {_ACTIVE}", {}):
            raise BuildConflict

    def each(action: Callable[[Retired, str], None], *, published: bool) -> bool:
        """1 件が失敗しても残りへ進む。全部できたら真。"""
        done = True
        for row in _fetch_all(
            conn,
            f"""SELECT b.knowledge_base_id,b.build_id,b.graph_name,(SELECT k.tenant_id_hash
                FROM rag_knowledge_bases k WHERE k.knowledge_base_id=b.knowledge_base_id)
                AS tenant_id_hash {builds} AND {"" if published else "NOT "}EXISTS (
                SELECT 1 FROM rag_kb_graph_heads h
                WHERE h.knowledge_base_id=b.knowledge_base_id AND h.build_id=b.build_id)""",
            {},
        ):
            tenant = str(row["tenant_id_hash"]) if row["tenant_id_hash"] else None
            target = Retired(
                str(row["knowledge_base_id"]), str(row["build_id"]), tenant, True, False
            )
            try:
                action(target, str(row["graph_name"]))
            except Exception as exc:
                done = False
                conn.rollback()
                logger.error(
                    "rag_graph_delete_before_recreate_failed",
                    extra={"build_id": target.build} | oracle_error_log_fields(exc),
                )
            keep_alive()
        return done

    # 定期の処理は schema が使えない間は動かないので、期限の切れた構築をここで終わらせる。
    expired: graph_expiration.Pending | None = None
    while targets := graph_expiration.pending(conn, expired):
        for expired in targets:
            # まだ動いている処理は排他を持つので残り、次の確認で止まる。
            try:
                graph_expiration.process(conn, expired)
            except CandidateUnconfirmed:
                pass
            except DatabaseError as exc:
                logger.warning("rag_graph_expire_failed", extra=oracle_error_log_fields(exc))
            keep_alive()
    stop_if_running()
    removed = each(lambda target, _: remove(conn, target), published=False)
    if not each(lambda target, name: check_removable(conn, target, name), published=True):
        removed = False
    if not removed:
        # 前回の再作成で公開を外していれば、やり直しでここに止まっても検索は使えない。
        heads = _fetch_all(conn, "SELECT 1 AS head FROM rag_kb_graph_heads", {})
        raise GraphsRemain(unpublished=not heads)
    stop_if_running()
    _execute(conn, "DELETE FROM rag_kb_graph_heads", {})
    # 途中で止まっても、抽出したエンティティと関係を残さない（`delete_graph` と同じ）。
    _execute(conn, "DELETE FROM rag_kb_graph_nodes", {})
    _execute(
        conn,
        f"""INSERT INTO rag_kb_graph_build_events
        (knowledge_base_id,build_id,event_no,actor_uuid,step_code)
        SELECT b.knowledge_base_id,b.build_id,
            (SELECT NVL(MAX(n.event_no),0)+1 FROM rag_kb_graph_build_events n
                WHERE n.knowledge_base_id=b.knowledge_base_id AND n.build_id=b.build_id),
            'graph-maintenance','GRAPH_DELETED'
        {builds} AND b.state='PUBLISHED' AND NOT ({DELETED})""",
        {},
    )
    conn.commit()
    if not each(lambda target, _: remove(conn, target), published=False):
        raise GraphsRemain(unpublished=True)
    stop_if_running()
    # 消している間に受け付けて終わった構築は、上の一覧に無い。名前の記録を消す前に止める。
    if _fetch_all(conn, f"SELECT 1 AS remaining {builds}", {}):
        raise BuildConflict
