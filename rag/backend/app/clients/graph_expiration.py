"""期限の切れた構築は再送せず、失敗か取消として記録する。候補の回収は graph_retention が行う。"""

from dataclasses import dataclass

from app.clients.graph_candidate_cleanup import CandidateUnconfirmed, _exclusive, _Job
from app.clients.oracle import OracleConnectionProtocol, _execute_count, _fetch_all, _fetch_one

_EXPIRED = """((b.state IN ('RUNNING','CANCELLING') AND b.lease_until<=SYSTIMESTAMP)
         OR (b.state='QUEUED' AND b.created_at<=SYSTIMESTAMP-INTERVAL '5' MINUTE))"""


@dataclass(frozen=True, order=True)
class Pending:
    kb: str
    build: str
    tenant: str | None


def pending(conn: OracleConnectionProtocol, after: Pending | None) -> list[Pending]:
    rows = _fetch_all(
        conn,
        f"""
      SELECT b.knowledge_base_id,b.build_id,k.tenant_id_hash
      FROM rag_kb_graph_builds b
      JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
      WHERE {_EXPIRED} AND (:kb IS NULL OR b.knowledge_base_id>:kb OR
        (b.knowledge_base_id=:kb AND b.build_id>:job))
      ORDER BY b.knowledge_base_id,b.build_id FETCH FIRST 10 ROWS ONLY""",
        {"kb": after.kb if after else None, "job": after.build if after else None},
    )
    return [
        Pending(
            str(r["knowledge_base_id"]),
            str(r["build_id"]),
            str(r["tenant_id_hash"]) if r["tenant_id_hash"] else None,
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

    def lock(self, lease: str | None = None) -> str | None:
        # 期限切れの記録だけを行い、このジョブから候補の回収へは進ませない。
        raise CandidateUnconfirmed

    def expire(self) -> None:
        with _exclusive(self):
            row = _fetch_one(
                self.connection,
                f"""SELECT b.state FROM rag_kb_graph_builds b
              JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
              WHERE b.knowledge_base_id=:kb AND b.build_id=:build
              AND DECODE(k.tenant_id_hash,:tenant,1,0)=1 AND ({_EXPIRED})
              AND NOT EXISTS (SELECT 1 FROM rag_kb_graph_heads h
                WHERE h.knowledge_base_id=b.knowledge_base_id AND h.build_id=b.build_id)
              FOR UPDATE OF b.graph_name NOWAIT""",
                self.binds,
            )
            if row is None:
                raise CandidateUnconfirmed
            step = "START_EXPIRED" if row["state"] == "QUEUED" else "LEASE_EXPIRED"
            state = "CANCELLED" if row["state"] == "CANCELLING" else "FAILED"
            if (
                _execute_count(
                    self.connection,
                    """UPDATE rag_kb_graph_builds SET state=:state,lease_token=NULL,
                lease_until=NULL,finished_at=SYSTIMESTAMP,error_code=:step
                WHERE knowledge_base_id=:kb AND build_id=:build AND state=:previous""",
                    self.binds | {"state": state, "step": step, "previous": row["state"]},
                )
                != 1
            ):
                raise CandidateUnconfirmed
            self.record(step)


def process(conn: OracleConnectionProtocol, target: Pending) -> None:
    _ExpiredJob(conn, target.tenant, target.kb, target.build).expire()
