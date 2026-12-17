"""期限の切れた実行は再送しない。試行の専用オブジェクトだけを回収する。"""

from dataclasses import dataclass

from app.clients.graph_candidate_cleanup import CandidateUnconfirmed, _exclusive, _Job, _reclaim
from app.clients.oracle import OracleConnectionProtocol, _execute_count, _fetch_all, _fetch_one

_TRIAL = """b.state='RUNNING' AND b.lease_until<=SYSTIMESTAMP"""
_BUILD = """((b.state IN ('RUNNING','CANCELLING') AND b.lease_until<=SYSTIMESTAMP)
         OR (b.state='QUEUED' AND b.created_at<=SYSTIMESTAMP-INTERVAL '5' MINUTE))"""
_READY = """b.operation='previews' AND b.state IN ('DONE','FAILED')
         AND b.lease_token IS NULL AND b.lease_until IS NULL AND b.finished_at IS NOT NULL
         AND b.graph_name IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM rag_kb_graph_builds a WHERE a.graph_name=b.graph_name)"""


@dataclass(frozen=True, order=True)
class Pending:
    kb: str
    build: str
    trial: bool
    tenant: str | None
    expired: bool


def pending(conn: OracleConnectionProtocol, after: Pending | None) -> list[Pending]:
    rows = _fetch_all(
        conn,
        f"""
      SELECT x.knowledge_base_id,x.build_id,x.trial,x.expired,k.tenant_id_hash FROM (
        SELECT b.knowledge_base_id,b.build_id,0 AS trial,1 AS expired
        FROM rag_kb_graph_builds b WHERE {_BUILD}
        UNION ALL
        SELECT b.knowledge_base_id,b.build_id,1,CASE WHEN {_TRIAL} THEN 1 ELSE 0 END
        FROM rag_kb_graph_trials b WHERE ({_TRIAL}) OR (({_READY}) AND NOT EXISTS (
            SELECT 1 FROM rag_kb_graph_trial_events e WHERE e.knowledge_base_id=b.knowledge_base_id
            AND e.build_id=b.build_id AND e.step_code='CANDIDATE_RECLAIMED'))
      ) x JOIN rag_knowledge_bases k ON k.knowledge_base_id=x.knowledge_base_id
      WHERE :kb IS NULL OR x.knowledge_base_id>:kb OR (x.knowledge_base_id=:kb AND
        (x.build_id>:job OR (x.build_id=:job AND x.trial>:trial)))
      ORDER BY x.knowledge_base_id,x.build_id,x.trial FETCH FIRST 10 ROWS ONLY""",
        {
            "kb": after.kb if after else None,
            "job": after.build if after else None,
            "trial": int(after.trial) if after else 0,
        },
    )
    return [
        Pending(
            str(r["knowledge_base_id"]),
            str(r["build_id"]),
            bool(r["trial"]),
            str(r["tenant_id_hash"]) if r["tenant_id_hash"] else None,
            bool(r["expired"]),
        )
        for r in rows
    ]


class _ExpiredJob(_Job):
    @property
    def binds(self) -> dict[str, object]:
        return {
            "kb": self.kb,
            "build": self.build,
            "actor": "graph-maintenance",
            "tenant": self.tenant,
        }

    def _check(self, condition: str) -> dict[str, object]:
        row = _fetch_one(
            self.connection,
            f"""SELECT b.graph_name,b.state FROM {self.table} b
          JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
          WHERE b.knowledge_base_id=:kb AND b.build_id=:build
          AND DECODE(k.tenant_id_hash,:tenant,1,0)=1 AND ({condition})
          AND NOT EXISTS (SELECT 1 FROM rag_kb_graph_heads h
            WHERE h.knowledge_base_id=b.knowledge_base_id AND h.build_id=b.build_id)
          FOR UPDATE OF b.graph_name NOWAIT""",
            self.binds,
        )
        if row is None:
            raise CandidateUnconfirmed
        return row

    def lock(self, lease: str | None = None) -> str | None:
        if not self.trial or lease is not None:
            raise CandidateUnconfirmed
        return str(self._check(_READY)["graph_name"])

    def expire(self) -> None:
        with _exclusive(self):
            row = self._check(_TRIAL if self.trial else _BUILD)
            step = "START_EXPIRED" if row["state"] == "QUEUED" else "LEASE_EXPIRED"
            error = "" if self.trial else ",error_code=:step"
            state = "CANCELLED" if row["state"] == "CANCELLING" else "FAILED"
            if (
                _execute_count(
                    self.connection,
                    f"""UPDATE {self.table}
                SET state=:state,lease_token=NULL,lease_until=NULL,finished_at=SYSTIMESTAMP{error}
                WHERE knowledge_base_id=:kb AND build_id=:build AND state=:previous""",
                    self.binds | {"state": state, "step": step, "previous": row["state"]},
                )
                != 1
            ):
                raise CandidateUnconfirmed
            self.record(step)


def process(conn: OracleConnectionProtocol, target: Pending) -> None:
    """期限切れの処理と試行の回収は別の巡回で行い、回収直前に確定状態を再確認する。"""
    job = _ExpiredJob(conn, target.tenant, target.kb, target.build, target.trial)
    if target.expired:
        job.expire()
    elif target.trial:
        _reclaim(job)
