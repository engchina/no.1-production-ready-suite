"""Graph 保守専用。公開版を戻せない契約に基づき、置き換えが確定した世代だけを回収する。"""

from dataclasses import dataclass

from app.clients.graph_candidate_cleanup import (
    CandidateUnconfirmed,
    _exclusive,
    _Job,
    _owned,
    _reclaim,
    _reserved,
)
from app.clients.oracle import OracleConnectionProtocol, _execute, _fetch_all, _fetch_one

# 置き換え済みの版は新しい探索で使わない。新しい公開から 1 時間は、切り替えに重なった
# 読み取りのために Oracle のグラフも行も残す。
_TABLES = """FROM rag_kb_graph_builds b
JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
LEFT JOIN rag_kb_graph_heads h ON h.knowledge_base_id=b.knowledge_base_id"""
_TERMINAL = """b.finished_at IS NOT NULL AND b.lease_token IS NULL AND b.lease_until IS NULL
    AND (h.build_id IS NULL OR h.build_id<>b.build_id)"""
_OLD = """b.state='PUBLISHED'
    AND h.published_at <= SYSTIMESTAMP-INTERVAL '1' HOUR
    AND h.generation > b.expected_generation+1"""
# 利用者が Graph を削除した版。行は履歴のため公開済みのまま残し、世代は 1 から数え直す。
# 公開から 1 時間を待たずに回収する。
DELETED = """b.state='PUBLISHED' AND EXISTS (SELECT 1 FROM rag_kb_graph_build_events d
    WHERE d.knowledge_base_id=b.knowledge_base_id AND d.build_id=b.build_id
    AND d.step_code='GRAPH_DELETED')"""
_CANDIDATE = f"""b.graph_name IS NOT NULL AND (
    b.state IN ('FAILED','CANCELLED','STALE') OR ({_OLD}) OR ({DELETED}))"""


@dataclass(frozen=True)
class Retired:
    kb: str
    build: str
    tenant: str | None
    objects: bool
    rows: bool


def _remaining(step: str) -> str:
    return f"""NOT EXISTS (SELECT 1 FROM rag_kb_graph_build_events e
        WHERE e.knowledge_base_id=b.knowledge_base_id AND e.build_id=b.build_id
        AND e.step_code='{step}')"""


def pending(conn: OracleConnectionProtocol, after: tuple[str, str] | None) -> list[Retired]:
    # 確認できない候補が残っても後続を妨げないよう、巡回の開始点を移動する。
    kb, build = after or (None, None)
    objects = f"({_CANDIDATE}) AND {_remaining('CANDIDATE_RECLAIMED')}"
    rows = f"({_OLD}) AND {_remaining('MATERIALIZATION_RECLAIMED')}"
    result = _fetch_all(
        conn,
        f"""SELECT * FROM (
      SELECT b.knowledge_base_id,b.build_id,k.tenant_id_hash,
         CASE WHEN {objects} THEN 1 ELSE 0 END AS has_objects,
         CASE WHEN {rows} THEN 1 ELSE 0 END AS has_rows
      {_TABLES} WHERE {_TERMINAL} AND
        (:kb IS NULL OR b.knowledge_base_id>:kb OR
         (b.knowledge_base_id=:kb AND b.build_id>:job))
    ) WHERE has_rows=1 OR has_objects=1
    ORDER BY knowledge_base_id,build_id FETCH FIRST 10 ROWS ONLY""",
        {"kb": kb, "job": build},
    )
    return [
        Retired(
            str(r["knowledge_base_id"]),
            str(r["build_id"]),
            str(r["tenant_id_hash"]) if r["tenant_id_hash"] else None,
            bool(r["has_objects"]),
            bool(r["has_rows"]),
        )
        for r in result
    ]


class _MaintenanceJob(_Job):
    @property
    def binds(self) -> dict[str, object]:
        # 元の構築者が失効していても、その人の操作としては記録しない。
        return {
            "tenant": self.tenant,
            "kb": self.kb,
            "build": self.build,
            "actor": "graph-maintenance",
        }

    def _check(self, condition: str) -> str | None:
        row = _fetch_one(
            self.connection,
            f"""SELECT b.graph_name {_TABLES}
            WHERE b.knowledge_base_id=:kb AND b.build_id=:build
            AND DECODE(k.tenant_id_hash,:tenant,1,0)=1 AND {_TERMINAL}
            AND ({condition}) FOR UPDATE OF b.graph_name NOWAIT""",
            self.binds,
        )
        if not row:
            raise CandidateUnconfirmed
        return str(row["graph_name"]) if row["graph_name"] else None

    def lock(self, lease: str | None = None) -> str | None:
        if lease is not None:
            raise CandidateUnconfirmed
        return self._check(_CANDIDATE)

    def retire_rows(self) -> None:
        with _exclusive(self):
            self._check(_OLD)
            if self.recorded("MATERIALIZATION_RECLAIMED"):
                return
            # 複合外部キーの CASCADE により当該版の辺も削除される。
            _execute(
                self.connection,
                """DELETE FROM rag_kb_graph_nodes
                WHERE knowledge_base_id=:kb AND build_id=:build""",
                self.binds,
            )
            self.record("MATERIALIZATION_RECLAIMED")


def retire(conn: OracleConnectionProtocol, target: Retired) -> None:
    """1 件ずつ独立した専用接続を使う。履歴、KB 所属、元文書は保持する。"""
    job = _MaintenanceJob(conn, target.tenant, target.kb, target.build)
    if target.rows:
        job.retire_rows()
    if target.objects:
        _reclaim(job)


class _RecreateJob(_MaintenanceJob):
    """確認語つきの全再作成。使用中でなければ、公開を終えた版も 1 時間を待たずに消す。"""

    def lock(self, lease: str | None = None) -> str | None:
        if lease is not None:
            raise CandidateUnconfirmed
        return self._check("b.graph_name IS NOT NULL")


def remove(conn: OracleConnectionProtocol, target: Retired) -> None:
    """全再作成のときだけ使う。作りかけで残ったものも、帰属を確かめて消す。"""
    _reclaim(_RecreateJob(conn, target.tenant, target.kb, target.build), any_status=True)


def check_removable(conn: OracleConnectionProtocol, target: Retired, name: str) -> None:
    """公開中の Graph を外す前に、後で消せるものかを確かめる。何も変えない。"""
    job = _RecreateJob(conn, target.tenant, target.kb, target.build)
    if not _reserved(job, name):
        raise CandidateUnconfirmed
    _owned(job, name, any_status=True)
