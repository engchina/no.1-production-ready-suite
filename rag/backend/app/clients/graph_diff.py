"""公開中の Graph に、変わった原文だけを反映する（D-7325）。

原文の写しの表（`<Graph の名前>_S`）の行を足す・消すと、`dml_maintenance` で作った Graph では、
Oracle の常駐ジョブが変わった行だけを抽出して Graph に取り込む。何が反映済みかは、履歴の記録では
なく、いつも写しの表を見て決める。途中で止まった反映も、同じ操作で続きから進む。
"""

import json
from collections.abc import Mapping
from typing import Literal

from app.clients.graph_candidate_cleanup import (
    CandidateUnconfirmed,
    _graph_exists,
    _Job,
    confirmed_source,
)
from app.clients.graph_job_store import GraphJobs
from app.clients.graph_publication import Inputs, current_chunks, stored_digest
from app.clients.graph_query import graph_head
from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute,
    _executemany,
    _fetch_all,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
)
from app.rag.graph_source_evidence import graph_text
from app.schemas.graph_jobs import DiffBlocked, GraphDiff
from app.schemas.graph_overview import member_digests

# 断片の表が指す、写しの表の行の番号。
_ROW = "JSON_VALUE(JSON(doc_key),'$.KEY.ID' RETURNING NUMBER)"


def diff_state(jobs: GraphJobs) -> dict[str, object] | None:
    """公開中の構築の、差分を反映できるかを決める記録。"""
    return _fetch_one(
        jobs.conn,
        """SELECT b.config_revision,b.manifest_digest,
        JSON_VALUE(b.usage_json,'$.result_digest') AS result_digest,
        JSON_QUERY(b.usage_json,'$.failed_members' RETURNING CLOB) AS failed_members,
        JSON_QUERY(b.usage_json,'$.member_digests' RETURNING CLOB) AS member_digests,
        (SELECT COUNT(*) FROM rag_kb_graph_builds d
            JOIN rag_kb_graph_build_events e ON e.knowledge_base_id=d.knowledge_base_id
                AND e.build_id=d.build_id AND e.step_code='DIFF_APPLIED'
            WHERE d.knowledge_base_id=h.knowledge_base_id AND d.created_at>h.published_at
                AND d.state IN ('FAILED','CANCELLED','STALE')) AS unfinished
        FROM rag_kb_graph_heads h JOIN rag_kb_graph_builds b
        ON b.knowledge_base_id=h.knowledge_base_id AND b.build_id=h.build_id
        WHERE h.knowledge_base_id=:kb""",
        {"kb": jobs.kb_id},
    )


def failed_members(state: Mapping[str, object] | None) -> set[str]:
    value = state and state["failed_members"]
    return set(json.loads(str(value))) if value else set()


def diff_blocked(
    state: Mapping[str, object] | None, *, revision: int, manifest: str, result_digest: str | None
) -> DiffBlocked | None:
    """差分を反映できない理由。`result_digest` は、今の設定とモデルの条件。"""
    if not state:
        return "NOT_BUILT"
    if not state["result_digest"]:
        return "REBUILD_ONCE"
    if _int_value(state["config_revision"]) != revision:
        return "SETTINGS_CHANGED"
    # 今の条件が分からない（モデルが未設定など）ときの理由は、構築の見積もりが出す。
    if result_digest and state["result_digest"] != result_digest:
        return "MODEL_CHANGED"
    if (
        state["manifest_digest"] == manifest
        and not failed_members(state)
        and not state["unfinished"]
    ):
        return "NO_CHANGE"
    return None


def _count(jobs: GraphJobs) -> GraphDiff:
    """公開中の版と今の違い。途中で止まった反映の続きでも、画面の変更の数と同じになる。"""
    rows: list[dict[str, object]] = []
    jobs.preview(capture=rows)
    state = diff_state(jobs)
    saved = state and state["member_digests"]
    old: dict[str, str] = json.loads(str(saved)) if saved else {}
    now = member_digests(rows)
    kept = now.keys() & old.keys()
    return GraphDiff(
        added=len(now.keys() - old.keys()),
        removed=len(old.keys() - now.keys()),
        # 前に失敗したファイルは、内容が同じでも抽出し直す。
        changed=len({key for key in kept if now[key] != old[key]} | (kept & failed_members(state))),
    )


def _failed_rows(conn: OracleConnectionProtocol, name: str) -> set[int]:
    return {
        _int_value(row["id"])
        for row in _fetch_all(
            conn,
            f"""SELECT DISTINCT {_ROW} AS id FROM "AI$GRAPH$CH_{name}" WHERE status='FAILED'""",
            {},
        )
    }


def apply_diff(
    conn: OracleConnectionProtocol,
    *,
    knowledge_base_id: str,
    build_id: str,
    lease_token: str,
    inputs: Inputs,
) -> str:
    """写しの表を今の原文にそろえ、Graph の名前を返す。

    呼び出し側のトランザクションで、リースの確認と一緒に確定する。リースを失った処理は変えない。
    """
    jobs = GraphJobs(conn, knowledge_base_id, write=True)
    _Job(conn, inputs.tenant_id_hash, knowledge_base_id, build_id).lock(lease_token)
    head = graph_head(conn, knowledge_base_id)
    if (
        not head
        or not confirmed_source(conn, knowledge_base_id, head.build_id, head.name)
        or not _graph_exists(conn, head.name)
    ):
        raise CandidateUnconfirmed
    source = head.name + "_S"
    current = current_chunks(inputs)
    # 失敗した行は、新しい番号で入れ直して抽出し直す。
    failed = _failed_rows(conn, head.name)
    removed: list[dict[str, object]] = []
    for row in _fetch_all(
        conn,
        f"SELECT id,document_id,chunk_set_id,chunk_id,element_ids,text_sha256 FROM {source}",
        {},
    ):
        key = str(row["document_id"]), str(row["chunk_set_id"]), str(row["chunk_id"])
        chunk = current.get(key)
        if (
            chunk
            and _int_value(row["id"]) not in failed
            and stored_digest(chunk) == str(row["text_sha256"])
            and list(chunk.element_ids) == json.loads(str(row["element_ids"]))
        ):
            del current[key]
            continue
        removed.append({"id": row["id"]})
    if removed:
        _executemany(conn, f"DELETE FROM {source} WHERE id=:id", removed)
    if current:
        _executemany(
            conn,
            f"""INSERT INTO {source}
            (content,document_id,chunk_set_id,chunk_id,element_ids,text_sha256)
            VALUES (:content,:document,:version,:chunk,:elements,:digest)""",
            [
                {
                    "content": graph_text(chunk.text),
                    "document": document,
                    "version": version,
                    "chunk": chunk_id,
                    "elements": json.dumps(list(chunk.element_ids)),
                    "digest": stored_digest(chunk),
                }
                for (document, version, chunk_id), chunk in current.items()
            ],
        )
    _execute(
        conn,
        """UPDATE rag_kb_graph_builds SET usage_json=JSON_MERGEPATCH(NVL(usage_json,JSON('{}')),
            JSON(:payload) RETURNING JSON ERROR ON ERROR)
        WHERE knowledge_base_id=:kb AND build_id=:id""",
        {
            "kb": knowledge_base_id,
            "id": build_id,
            "payload": _json_bind({"diff": _count(jobs).model_dump()}),
        },
        input_sizes=_json_input_sizes("payload"),
    )
    # 終わらなかった反映が残っていることを、画面と次の反映が知るための記録。
    jobs._event(build_id, "DIFF_APPLIED")
    return head.name


def recover(conn: OracleConnectionProtocol, name: str) -> None:
    """要約・埋め込みなど、行を入れ直しても直らない失敗を、DB の中で再試行させる。待たずに戻る。"""
    _execute(
        conn, "BEGIN DBMS_AI_GRAPHRAG.RECOVER_KNOWLEDGE_GRAPH(kg_name=>:kg); END;", {"kg": name}
    )


def progress(conn: OracleConnectionProtocol, name: str) -> Literal["WAITING", "FAILED", "DONE"]:
    """写しの表の変更を、常駐ジョブが取り込み終えたか。抽出だけの失敗は、終わりに数える。

    処理中も `kg_status` は READY のままなので、行と断片の対応と、断片・埋め込みの状態で決める。
    消した原文を含む説明は、作り直すまで `summary_state` が DIRTY で、消した内容が残っている。抽出の
    失敗が 1 件でもあると `kg_status` では見分けられないので、説明の状態を直接数える（実機で確認）。
    """
    row = _fetch_one(
        conn,
        f"""WITH staged AS (SELECT DISTINCT {_ROW} AS id FROM "AI$GRAPH$CH_{name}")
        SELECT (SELECT COUNT(*) FROM {name}_S s WHERE NOT EXISTS
                (SELECT 1 FROM staged t WHERE t.id=s.id)) AS waiting,
            (SELECT COUNT(*) FROM staged t WHERE NOT EXISTS
                (SELECT 1 FROM {name}_S s WHERE s.id=t.id)) AS leaving,
            (SELECT COUNT(*) FROM "AI$GRAPH$CH_{name}"
                WHERE status NOT IN ('GRAPH_APPLIED','FAILED')) AS extracting,
            (SELECT COUNT(*) FROM "AI$GRAPH$ENT_{name}" WHERE entity_embedding IS NULL)
                + (SELECT COUNT(*) FROM "AI$GRAPH$REL_{name}"
                    WHERE relationship_embedding IS NULL) AS embedding,
            (SELECT COUNT(*) FROM "AI$GRAPH$ENT_{name}" WHERE summary_state='DIRTY')
                + (SELECT COUNT(*) FROM "AI$GRAPH$REL_{name}"
                    WHERE summary_state='DIRTY') AS stale,
            (SELECT COUNT(*) FROM "AI$GRAPH$ENT_{name}" WHERE summary_state='FAILED')
                + (SELECT COUNT(*) FROM "AI$GRAPH$REL_{name}"
                    WHERE summary_state='FAILED') AS unsummarized,
            JSON_SERIALIZE(DBMS_AI_GRAPHRAG.GET_KNOWLEDGE_GRAPH_STATUS(kg_name=>:kg)
                RETURNING CLOB) AS info
        FROM dual""",
        {"kg": name},
    )
    if not row:
        raise CandidateUnconfirmed
    status = json.loads(str(row["info"]))
    failures = {key for key, value in status.items() if key.startswith("failed_") and value}
    if failures - {"failed_llm_extraction_count"} or _int_value(row["unsummarized"]):
        return "FAILED"
    pending = ("waiting", "leaving", "extracting", "embedding", "stale")
    if any(_int_value(row[key]) for key in pending):
        return "WAITING"
    # 断片を適用した後も、要約が残っている間は READY_PARTIAL になる。
    return "DONE" if status.get("kg_status") == "READY" or failures else "WAITING"
