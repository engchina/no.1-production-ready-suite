"""試行の二重実行を防ぎ、確認できた原文だけを応答する。"""

from dataclasses import dataclass
from uuid import uuid4

from app.clients import graph_limits
from app.clients.graph_candidate import Candidate, build_candidate
from app.clients.graph_candidate_cleanup import _exclusive, _Job
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_publication import _evidence, _sources, _type
from app.clients.graph_trial_inputs import TrialInputs, load
from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute,
    _execute_count,
    _fetch_all,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
)
from app.config import get_settings
from app.rag.graph_suggestions import suggest_types
from app.rag.graph_type_policy import Entity, Relation, review_types
from app.schemas.graph_trials import (
    EntityPreview,
    EstimateRequest,
    Operation,
    RelationPreview,
    Source,
    TrialConfirmation,
    TrialEstimate,
    TrialResult,
)


@dataclass(frozen=True)
class Trial:
    kb: str
    actor: str
    id: str
    token: str
    sample: TrialInputs

    def check(self, jobs: GraphJobs) -> None:
        estimate = self.sample.estimate
        if (
            jobs.kb_id != self.kb
            or jobs.actor != self.actor
            or load(
                jobs,
                EstimateRequest(operation=estimate.operation, document_ids=estimate.document_ids),
            ).estimate
            != estimate
        ):
            raise BuildConflict

    def renew(self, conn: OracleConnectionProtocol) -> None:
        # 期限切れや、別の試行が取得したリースを復活させない。
        if (
            _execute_count(
                conn,
                """UPDATE rag_kb_graph_trials
               SET lease_until=SYSTIMESTAMP+NUMTODSINTERVAL(15,'MINUTE')
               WHERE knowledge_base_id=:kb AND build_id=:id AND actor_uuid=:actor
               AND state='RUNNING' AND lease_token=:token AND lease_until>SYSTIMESTAMP""",
                {"kb": self.kb, "id": self.id, "actor": self.actor, "token": self.token},
            )
            != 1
        ):
            raise BuildConflict

    def finish(self, conn: OracleConnectionProtocol, *, success: bool) -> None:
        if (
            _execute_count(
                conn,
                """UPDATE rag_kb_graph_trials SET state=:state,
            lease_until=NULL,lease_token=NULL,finished_at=SYSTIMESTAMP
            WHERE knowledge_base_id=:kb AND build_id=:id AND actor_uuid=:actor
            AND state='RUNNING' AND lease_token=:token AND lease_until>SYSTIMESTAMP""",
                {
                    "kb": self.kb,
                    "id": self.id,
                    "actor": self.actor,
                    "token": self.token,
                    "state": "DONE" if success else "FAILED",
                },
            )
            != 1
        ):
            raise BuildConflict

        graph_limits.release(conn, knowledge_base_id=self.kb, build_id=self.id)


def estimate_trial(jobs: GraphJobs, request: EstimateRequest) -> TrialEstimate:
    estimate = load(jobs, request).estimate
    _, policy = graph_limits.policy(jobs.conn, get_settings())
    if not graph_limits.available(
        jobs.conn, policy, len(request.document_ids), estimate.characters
    ):
        raise BuildConflict
    return estimate


def reserve(jobs: GraphJobs, operation: Operation, request: TrialConfirmation) -> Trial:
    if not jobs.write or not request.accept_unknown_cost:
        raise BuildConflict
    graph_limits.lock(jobs.conn)
    sample = load(jobs, EstimateRequest(operation=operation, document_ids=request.document_ids))
    if request.digest != sample.estimate.digest:
        raise BuildConflict
    _expire(jobs)
    if _fetch_one(
        jobs.conn,
        """SELECT 1 AS busy FROM rag_kb_graph_trials
        WHERE knowledge_base_id=:kb AND (request_key=:rk OR state='RUNNING')
        UNION ALL SELECT 1 AS busy FROM rag_kb_graph_builds
        WHERE knowledge_base_id=:kb AND state IN ('QUEUED','RUNNING','CANCELLING','REVIEW')
        FETCH FIRST 1 ROW ONLY""",
        {"kb": jobs.kb_id, "rk": request.request_key},
    ):
        raise BuildConflict
    trial = Trial(jobs.kb_id, jobs.actor, uuid4().hex, uuid4().hex, sample)
    _execute(
        jobs.conn,
        """INSERT INTO rag_kb_graph_trials
        (knowledge_base_id,build_id,actor_uuid,request_key,operation,usage_json,
        state,lease_token,lease_until)
        VALUES (:kb,:id,:actor,:rk,:op,:usage,'RUNNING',:token,
            SYSTIMESTAMP+NUMTODSINTERVAL(15,'MINUTE'))""",
        {
            "kb": trial.kb,
            "id": trial.id,
            "actor": trial.actor,
            "rk": request.request_key,
            "op": operation,
            "usage": _json_bind(
                {
                    **sample.estimate.model_dump(exclude={"document_ids"}),
                    "document_count": len(request.document_ids),
                    "accept_unknown_cost": True,
                }
            ),
            "token": trial.token,
        },
        input_sizes=_json_input_sizes("usage"),
    )
    graph_limits.reserve(
        jobs.conn,
        knowledge_base_id=trial.kb,
        build_id=trial.id,
        operation=operation,
        documents=len(request.document_ids),
        characters=sample.estimate.characters,
    )
    return trial


def extract(conn: OracleConnectionProtocol, trial: Trial) -> TrialResult:
    inputs = trial.sample.inputs
    policy = trial.sample.policy
    trial.check(GraphJobs(conn, trial.kb))
    job = _Job(conn, inputs.tenant_id_hash, trial.kb, trial.id, trial=True)
    if trial.sample.estimate.operation == "suggestions":
        with _exclusive(job):
            job.lock(trial.token)
            conn.rollback()
            return suggest_types(conn, trial.id, trial.sample)
    candidate = build_candidate(
        conn,
        knowledge_base_id=trial.kb,
        build_id=trial.id,
        lease_token=trial.token,
        tenant_id_hash=inputs.tenant_id_hash,
        versions=inputs.versions,
        chunks=inputs.chunks,
        config=inputs.config,
        generation=policy.generation,
        embedding=policy.embedding,
        trial=True,
    )
    # 作成中の排他が切れた後に再確認し、試行結果を読み終えるまで回収と競合させない。
    with _exclusive(job):
        if job.lock(trial.token) != candidate.name:
            raise BuildConflict
        conn.rollback()
        return inspect_sample(conn, trial, candidate)


def inspect_sample(
    conn: OracleConnectionProtocol, trial: Trial, candidate: Candidate
) -> TrialResult:
    inputs = trial.sample.inputs
    scope = candidate.scope
    rows = _sources(conn, scope, inputs)
    refs = _evidence(conn, candidate.name, rows)

    def evidence(kind: str, key: int) -> list[int]:
        values = sorted({_int_value(x["row_id"]) for x in refs[kind, key]})
        if not values:
            raise BuildConflict
        return values

    raw = _fetch_all(
        conn,
        f"""SELECT entity_id,entity_type,entity_title
        FROM "AI$GRAPH$ENT_{candidate.name}" ORDER BY entity_id FETCH FIRST 100 ROWS ONLY""",
        {},
    )
    entities = [Entity(scope, _int_value(r["entity_id"]), _type(r["entity_type"])) for r in raw]
    keys = {e.key for e in entities}
    relations = [
        Relation(
            scope,
            _int_value(r["relationship_id"]),
            _type(r["relationship_type"]),
            _int_value(r["source_entity_id"]),
            _int_value(r["target_entity_id"]),
        )
        for r in _fetch_all(
            conn,
            f"""SELECT relationship_id,relationship_type,
        source_entity_id,target_entity_id FROM "AI$GRAPH$REL_{candidate.name}"
        ORDER BY relationship_id FETCH FIRST 100 ROWS ONLY""",
            {},
        )
        if _int_value(r["source_entity_id"]) in keys and _int_value(r["target_entity_id"]) in keys
    ]
    review = review_types(scope, inputs.config, entities, relations)
    return TrialResult(
        trial_id=trial.id,
        estimate=trial.sample.estimate,
        sources=[
            Source(id=i, document_id=c.document_id, chunk_id=c.chunk_id, text=c.text)
            for i, c in enumerate(inputs.chunks, 1)
        ],
        entities=[
            EntityPreview(
                id=e.key,
                title=str(r["entity_title"]),
                type_name=e.type_name,
                allowed=review.entities[e.key].allowed,
                refs=evidence("N", e.key),
            )
            for e, r in zip(entities, raw, strict=True)
        ],
        relations=[
            RelationPreview(
                id=r.key,
                source=r.source,
                target=r.target,
                type_name=r.type_name,
                allowed=review.relations[r.key].allowed,
                refs=evidence("E", r.key),
            )
            for r in relations
        ],
        truncated=candidate.entities > len(entities) or candidate.relationships > len(relations),
    )


def _expire(jobs: GraphJobs) -> None:
    if not jobs.write:
        raise BuildConflict
    _execute(
        jobs.conn,
        """UPDATE rag_kb_graph_trials SET state='FAILED',
        finished_at=SYSTIMESTAMP,lease_token=NULL,lease_until=NULL
        WHERE knowledge_base_id=:kb AND state='RUNNING' AND lease_until<=SYSTIMESTAMP""",
        {"kb": jobs.kb_id},
    )


def pending_cleanup(jobs: GraphJobs) -> list[tuple[str, str | None]]:
    """実行者に引き続き権限がある試行だけ、名前と所有者の照合に回す。"""
    _expire(jobs)
    rows = _fetch_all(
        jobs.conn,
        """SELECT t.build_id,k.tenant_id_hash
        FROM rag_kb_graph_trials t
        JOIN rag_knowledge_bases k ON t.knowledge_base_id=k.knowledge_base_id
        WHERE t.knowledge_base_id=:kb AND t.actor_uuid=:actor
        AND t.operation='previews' AND t.state IN ('DONE','FAILED')
        AND t.graph_name IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM rag_kb_graph_trial_events e
            WHERE e.knowledge_base_id=t.knowledge_base_id AND e.build_id=t.build_id
            AND e.step_code='CANDIDATE_RECLAIMED')
        ORDER BY t.finished_at,t.build_id""",
        {"kb": jobs.kb_id, "actor": jobs.actor},
    )
    return [
        (str(r["build_id"]), str(r["tenant_id_hash"]) if r["tenant_id_hash"] else None)
        for r in rows
    ]
