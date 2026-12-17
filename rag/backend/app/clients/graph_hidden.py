"""再構築後の公開と同じトランザクションで、前の版の非表示を引き継ぐ。"""

import hashlib
import json

from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_rematch import rematch
from app.clients.oracle import _execute, _fetch_one, _int_value, _json_bind, _json_input_sizes
from app.schemas.graph_governance import GraphEdit


class HiddenReview(BuildConflict):
    def __init__(
        self, confirmation: str, *, incomplete: bool = False, all_hidden: bool = False
    ) -> None:
        super().__init__()
        self.confirmation = confirmation
        self.incomplete = incomplete
        self.all_hidden = all_hidden


def carry_hidden(jobs: GraphJobs, build_id: str, generation: int, restore: str | None) -> None:
    """現行の指針を新しい版に移した直後、コミット前にだけ呼ぶ。"""
    row = _fetch_one(
        jobs.conn,
        """SELECT COUNT(*) AS total, NVL(SUM(revision),0) AS revision_sum,
            COUNT(CASE WHEN JSON_VALUE(edit_json,'$.hidden')='true' THEN 1 END) AS hidden_count
        FROM (
            SELECT e.edit_json,e.revision,ROW_NUMBER() OVER (
                 PARTITION BY e.item_id ORDER BY e.revision DESC) AS rn
            FROM rag_kb_graph_edits e JOIN rag_kb_graph_builds b
              ON b.knowledge_base_id=e.knowledge_base_id AND b.build_id=e.build_id
            WHERE e.knowledge_base_id=:kb AND b.state='PUBLISHED'
              AND b.expected_generation=:generation - 1 AND e.item_kind='e'
              AND e.state='PUBLISHED'
        ) WHERE rn=1""",
        {"kb": jobs.kb_id, "generation": generation},
    )
    if not row:
        raise BuildConflict
    count = _int_value(row["hidden_count"])
    if not count:
        if restore is not None:
            raise BuildConflict
        return
    preview = rematch(jobs)
    if preview.build_id != build_id:
        raise BuildConflict
    identifiers = sorted(item.request.item_id for item in preview.items if item.request.edit.hidden)
    if len(identifiers) != count:
        # 読めなくなった原文・旧版の件数・名称は応答に含めない。
        payload = [
            jobs.kb_id,
            jobs.actor,
            build_id,
            generation,
            _int_value(row["total"]),
            _int_value(row["revision_sum"]),
            count,
            identifiers,
            preview.partial,
        ]
        confirmation = hashlib.sha256(json.dumps(payload).encode()).hexdigest()
        if restore != confirmation:
            raise HiddenReview(confirmation, incomplete=preview.partial, all_hidden=not identifiers)
        jobs._event(build_id, "HIDDEN_RESTORE_CONFIRMED")
    elif restore is not None:
        raise BuildConflict
    for item in preview.items:
        if not item.request.edit.hidden:
            continue
        _execute(
            jobs.conn,
            """INSERT INTO rag_kb_graph_edits
            (knowledge_base_id,build_id,item_kind,item_id,revision,state,actor_uuid,edit_json)
            VALUES (:kb,:job,'e',:item,1,'PUBLISHED',:actor,:payload)""",
            {
                "kb": jobs.kb_id,
                "job": build_id,
                "item": item.target_id,
                "actor": jobs.actor,
                "payload": _json_bind(GraphEdit(hidden=True).model_dump(mode="json")),
            },
            input_sizes=_json_input_sizes("payload"),
        )
    if identifiers:
        jobs._event(build_id, "HIDDEN_INHERITED")
