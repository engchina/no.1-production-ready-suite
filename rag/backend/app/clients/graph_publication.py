"""構築の結果の公開。構築の終わりと同じトランザクションで確定する。"""

import json
import re
from collections import Counter, defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from hashlib import sha256
from typing import Protocol

from app.clients.graph_candidate import CandidateError, _verify
from app.clients.graph_candidate_cleanup import (
    CandidateUnconfirmed,
    _graph_exists,
    confirmed_source,
)
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute,
    _execute_count,
    _executemany,
    _fetch_all,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
)
from app.rag.graph_build_config import GraphBuildConfig
from app.rag.graph_source_evidence import GraphSourceRow, GraphSourceScope
from app.schemas.document import DocumentChunkView
from app.schemas.graph_jobs import GraphBuild
from app.schemas.graph_overview import member_key


class Inputs(Protocol):
    @property
    def tenant_id_hash(self) -> str | None: ...
    @property
    def versions(self) -> dict[tuple[str, str], int]: ...
    @property
    def chunks(self) -> list[DocumentChunkView]: ...
    @property
    def config(self) -> GraphBuildConfig: ...


class Loader(Protocol):
    def __call__(
        self, connection: OracleConnectionProtocol, /, *, knowledge_base_id: str, build_id: str
    ) -> Inputs: ...


def stored_digest(chunk: DocumentChunkView) -> str:
    """原文の写しに記録する本文の指紋。"""
    return sha256(chunk.text.encode()).hexdigest()


def current_chunks(inputs: Inputs) -> dict[tuple[str, str, str], DocumentChunkView]:
    """今の原文。鍵は、文書・解析結果の版・原文の ID。"""
    current = {
        (c.document_id, str(c.metadata.get("chunk_set_id")), c.chunk_id): c for c in inputs.chunks
    }
    if (
        not current
        or len(current) != len(inputs.chunks)
        or Counter((doc, version) for doc, version, _ in current) != inputs.versions
    ):
        raise BuildConflict
    return current


def _sources(
    conn: OracleConnectionProtocol, scope: GraphSourceScope, inputs: Inputs, *, diff: bool
) -> tuple[dict[int, GraphSourceRow], frozenset[int]]:
    """写しの行と、抽出に失敗した行の番号。全体の構築は、失敗があれば公開しない。"""
    current = current_chunks(inputs)
    rows: dict[int, GraphSourceRow] = {}
    chunks: dict[int, DocumentChunkView] = {}
    for stored in _fetch_all(
        conn,
        f"""SELECT id,document_id,chunk_set_id,chunk_id,element_ids,text_sha256
        FROM {scope.source} ORDER BY id""",
        {},
    ):
        version = str(stored["chunk_set_id"])
        chunk = current.pop((str(stored["document_id"]), version, str(stored["chunk_id"])), None)
        number = _int_value(stored["id"])
        # 差分の反映の後は、消した行の番号が抜ける。
        if not chunk or (not diff and number != len(rows) + 1):
            raise BuildConflict
        row = GraphSourceRow.capture(scope, number, version, chunk)
        if row.text_sha256 != stored["text_sha256"] or list(row.element_ids) != json.loads(
            str(stored["element_ids"])
        ):
            raise BuildConflict
        rows[number] = row
        chunks[number] = chunk
    if current:
        raise BuildConflict
    cursor = conn.cursor()
    try:
        candidate = _verify(
            cursor, scope.source.removesuffix("_S"), scope, rows, chunks, partial=diff
        )
    finally:
        cursor.close()
    return rows, candidate.failed


def _evidence(
    conn: OracleConnectionProtocol, name: str, rows: Mapping[int, GraphSourceRow]
) -> dict[tuple[str, int], list[dict[str, object]]]:
    refs: dict[tuple[str, int], list[dict[str, object]]] = defaultdict(list)
    links = _fetch_all(
        conn,
        f"""SELECT m.kind,m.item_id,m.chunk_pk,
        JSON_VALUE(JSON(c.doc_key),'$.KEY.ID' RETURNING NUMBER) AS row_no
        FROM (SELECT 'N' AS kind,entity_id AS item_id,chunk_pk FROM "AI$GRAPH$CE_{name}"
        UNION ALL SELECT 'E',relationship_id,chunk_pk FROM "AI$GRAPH$CR_{name}") m
        LEFT JOIN "AI$GRAPH$CH_{name}" c ON c.chunk_pk=m.chunk_pk ORDER BY m.chunk_pk""",
        {},
    )
    for link in links:
        index = _int_value(link["row_no"])
        if index not in rows:
            raise BuildConflict
        row = rows[index]
        refs[str(link["kind"]), _int_value(link["item_id"])].append(
            {
                "chunk_pk": link["chunk_pk"],
                "row_id": index,
                "document_id": row.document_id,
                "chunk_set_id": row.chunk_set_id,
                "chunk_id": row.chunk_id,
                "element_ids": row.element_ids,
                "text_sha256": row.text_sha256,
            }
        )
    return refs


def _type(value: object) -> str | None:
    return str(value) if value is not None else None


def _materialize(
    conn: OracleConnectionProtocol, scope: GraphSourceScope, inputs: Inputs, *, diff: bool
) -> set[str]:
    """抽出の結果を写す。型を指定したときは、その型のエンティティと、その間の関係だけを残す。

    Oracle には型の一覧を抽出の目安としてしか渡せないので、外れた型はここで除く。関係の種類は
    渡せず、結果にも付かないので、条件に使わない（#7184）。

    抽出に失敗した原文がある文書を返す。
    """
    name = scope.source.removesuffix("_S")
    rows, failed = _sources(conn, scope, inputs, diff=diff)
    refs = _evidence(conn, name, rows)
    types = inputs.config.type_ids
    typed = inputs.config.mode == "typed"
    binds = {"kb": scope.knowledge_base_id, "job": scope.build_id}
    kept: set[int] = set()
    nodes = []
    edges = []
    for item in _fetch_all(
        conn, f'SELECT entity_id,entity_type,entity_title FROM "AI$GRAPH$ENT_{name}"', {}
    ):
        key, type_name = _int_value(item["entity_id"]), _type(item["entity_type"])
        type_id = types.get(type_name or "")
        if typed and not type_id:
            continue
        if not refs["N", key] or not str(item["entity_title"] or "").strip():
            raise BuildConflict
        kept.add(key)
        nodes.append(
            {
                **binds,
                "item": key,
                "payload": _json_bind(
                    {
                        "title": item["entity_title"],
                        "type_id": type_id,
                        "type_name": type_name,
                        "evidence": refs["N", key],
                    }
                ),
            }
        )
    if not nodes:
        raise BuildConflict
    for item in _fetch_all(
        conn,
        f"""SELECT relationship_id,relationship_type,source_entity_id,target_entity_id,
        relationship_summary FROM "AI$GRAPH$REL_{name}" """,
        {},
    ):
        key = _int_value(item["relationship_id"])
        source, target = _int_value(item["source_entity_id"]), _int_value(item["target_entity_id"])
        if not {source, target} <= kept:
            continue
        if not refs["E", key]:
            raise BuildConflict
        edges.append(
            {
                **binds,
                "item": key,
                "src": source,
                "tgt": target,
                "payload": _json_bind(
                    {
                        "type_id": None,
                        "type_name": _type(item["relationship_type"]),
                        # 差分の反映の途中は、Oracle の側の説明に、まだ根拠の権限を確かめていない
                        # 原文の内容が混ざる。検索では、根拠と一緒に写したこの説明を使う（#7325）。
                        "summary": str(item["relationship_summary"] or ""),
                        "evidence": refs["E", key],
                    }
                ),
            }
        )
    _executemany(
        conn,
        """INSERT INTO rag_kb_graph_nodes (knowledge_base_id,build_id,node_id,node_json)
        VALUES (:kb,:job,:item,:payload)""",
        nodes,
        input_sizes=_json_input_sizes("payload"),
    )
    if edges:
        _executemany(
            conn,
            """INSERT INTO rag_kb_graph_edges
            (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
            VALUES (:kb,:job,:item,:src,:tgt,:payload)""",
            edges,
            input_sizes=_json_input_sizes("payload"),
        )
    return {rows[number].document_id for number in failed}


@dataclass(frozen=True)
class _Review:
    scope: GraphSourceScope
    candidate: Mapping[str, object]
    # 差分の反映なら、同じ Graph を使ってきた公開中の構築。
    previous: str | None
    marker: str


def _review_scope(jobs: GraphJobs, build_id: str, inputs: Inputs) -> _Review:
    """抽出元の所有者を照合し、構築の行をロックする。"""
    conn = jobs.conn
    binds = {"kb": jobs.kb_id, "job": build_id}
    candidate = _fetch_one(
        conn,
        """SELECT b.graph_name,b.expected_generation,b.manifest_digest,
        JSON_VALUE(b.usage_json,'$.kind') AS kind,
        h.build_id AS live_build,live.graph_name AS live_name,
        c.config_digest,k.tenant_id_hash,USER AS owner_name FROM rag_kb_graph_builds b
        JOIN rag_kb_graph_configs c ON c.knowledge_base_id=b.knowledge_base_id
            AND c.revision=b.config_revision
        JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
        LEFT JOIN rag_kb_graph_heads h ON h.knowledge_base_id=b.knowledge_base_id
        LEFT JOIN rag_kb_graph_builds live ON live.knowledge_base_id=h.knowledge_base_id
            AND live.build_id=h.build_id
        WHERE b.knowledge_base_id=:kb AND b.build_id=:job AND b.state='REVIEW'
        FOR UPDATE OF b.state""",
        binds,
    )
    if (
        not candidate
        or candidate["tenant_id_hash"] != inputs.tenant_id_hash
        or candidate["config_digest"] != inputs.config.digest
    ):
        raise BuildConflict
    diff = candidate["kind"] == "diff"
    owner = str(candidate["live_build"]) if diff else build_id
    name = str(candidate["live_name" if diff else "graph_name"])
    if not re.fullmatch(r"RAG_G_[0-9A-F]{20}", name):
        raise BuildConflict
    marker = confirmed_source(conn, jobs.kb_id, owner, name)
    if not marker or not _graph_exists(conn, name):
        raise BuildConflict
    scope = GraphSourceScope(
        inputs.tenant_id_hash, jobs.kb_id, build_id, str(candidate["owner_name"]), name + "_S", 1
    )
    return _Review(scope, candidate, owner if diff else None, marker)


def _take_over(jobs: GraphJobs, build_id: str, review: _Review) -> None:
    """同じ Graph を使い続ける版に、Graph の名前と所有の記録を移す。

    名前を持つ構築は 1 つだけにする。前の版は履歴と行だけを残し、置き換え済みの版の回収や削除が、
    使用中の Graph を消さないようにする。
    """
    binds: dict[str, object] = {"kb": jobs.kb_id}
    name = review.scope.source.removesuffix("_S")
    for statement, values in (
        ("SET graph_name=NULL WHERE graph_name=:name", {"id": review.previous}),
        ("SET graph_name=:name WHERE graph_name IS NULL", {"id": build_id}),
    ):
        if (
            _execute_count(
                jobs.conn,
                f"""UPDATE rag_kb_graph_builds {statement}
                AND knowledge_base_id=:kb AND build_id=:id""",
                {**binds, **values, "name": name},
            )
            != 1
        ):
            raise BuildConflict
    for step in ("CANDIDATE_RESERVED", review.marker):
        jobs._event(build_id, step)


def _failed_members(jobs: GraphJobs, documents: set[str]) -> list[str]:
    """失敗した原文を使う所属文書。`member_digests` と同じ鍵で残し、文書の ID は保存しない。"""
    members: list[dict[str, object]] = []
    jobs.preview(capture=members)
    return sorted(
        {member_key(row["member_id"]) for row in members if str(row["source_id"]) in documents}
    )


def _publish(
    jobs: GraphJobs,
    build_id: str,
    load_inputs: Loader,
) -> GraphBuild:
    conn = jobs.conn
    binds = {"kb": jobs.kb_id, "job": build_id}
    build = jobs.get(build_id)
    if not jobs.active or build.state != "REVIEW":
        raise BuildConflict
    inputs = load_inputs(conn, knowledge_base_id=jobs.kb_id, build_id=build_id)
    review = _review_scope(jobs, build_id, inputs)
    candidate = review.candidate
    diff = review.previous is not None
    failed = _materialize(conn, review.scope, inputs, diff=diff)
    # 物化中に所属・解析結果・設定・公開先が変わった場合にも旧版を維持する。
    current = jobs.preview()
    if (
        not current.document_count
        or current.blocked_document_ids
        or current.generation != candidate["expected_generation"]
        or current.config_revision != build.config_revision
        or current.manifest_digest != candidate["manifest_digest"]
    ):
        raise BuildConflict
    if (
        _execute_count(
            conn,
            """UPDATE rag_kb_graph_builds SET state='PUBLISHED',finished_at=SYSTIMESTAMP,
            error_code=:code
            WHERE knowledge_base_id=:kb AND build_id=:job AND state='REVIEW'""",
            {**binds, "code": "DIFF_PARTIAL" if failed else None},
        )
        != 1
    ):
        raise BuildConflict
    if diff:
        _take_over(jobs, build_id, review)
    if failed:
        _execute(
            conn,
            """UPDATE rag_kb_graph_builds SET usage_json=JSON_MERGEPATCH(usage_json,
                JSON(:payload) RETURNING JSON ERROR ON ERROR)
            WHERE knowledge_base_id=:kb AND build_id=:job""",
            {**binds, "payload": _json_bind({"failed_members": _failed_members(jobs, failed)})},
            input_sizes=_json_input_sizes("payload"),
        )
    if current.generation:
        if (
            _execute_count(
                conn,
                """UPDATE rag_kb_graph_heads SET build_id=:job,generation=generation+1,
            published_at=SYSTIMESTAMP,publisher_uuid=:actor
            WHERE knowledge_base_id=:kb AND generation=:expected""",
                {**binds, "actor": jobs.actor, "expected": current.generation},
            )
            != 1
        ):
            raise BuildConflict
    else:
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_heads (knowledge_base_id,build_id,generation,publisher_uuid)
            VALUES (:kb,:job,1,:actor)""",
            {**binds, "actor": jobs.actor},
        )
    jobs._event(build_id, "PUBLISHED")
    return jobs.get(build_id)


def publish(
    connection: OracleConnectionProtocol,
    *,
    knowledge_base_id: str,
    build_id: str,
    load_inputs: Loader,
) -> GraphBuild:
    """現在の利用者が読める KB 全体を検査し、公開失敗時は部分的な書き込みも残さない。"""
    jobs = GraphJobs(connection, knowledge_base_id, write=True)
    _execute(connection, "SAVEPOINT graph_publish", {})
    try:
        return _publish(jobs, build_id, load_inputs)
    except Exception as exc:
        _execute(connection, "ROLLBACK TO graph_publish", {})
        if isinstance(exc, (CandidateError, CandidateUnconfirmed, ValueError)):
            raise BuildConflict from exc
        raise
