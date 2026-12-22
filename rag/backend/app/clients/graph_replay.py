"""再構築の公開トランザクション内で、直前の版の公開済みの訂正を引き継ぐ。"""

from app.clients.graph_authorized import MAX_EVIDENCE_ROWS, _Budget, _read
from app.clients.graph_governance import _check_types
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_manual_replay import Manual, restore
from app.clients.graph_rematch import Match, rematch
from app.clients.oracle import (
    _execute,
    _executemany,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
)
from app.rag.graph_build_config import GraphBuildConfig


def _write(jobs: GraphJobs, build: str, items: list[Match]) -> None:
    if not items:
        return
    _executemany(
        jobs.conn,
        """INSERT INTO rag_kb_graph_edits
        (knowledge_base_id,build_id,item_kind,item_id,revision,state,actor_uuid,edit_json)
        VALUES (:kb,:job,:kind,:item,1,'PUBLISHED',:actor,:payload)""",
        [
            {
                "kb": jobs.kb_id,
                "job": build,
                "kind": item.request.item_id[0],
                "item": item.target_id,
                "actor": jobs.actor,
                "payload": _json_bind(item.request.edit.model_dump(mode="json")),
            }
            for item in items
        ],
        input_sizes=_json_input_sizes("payload"),
    )


def carry_edits(jobs: GraphJobs, build: str, generation: int, config: GraphBuildConfig) -> None:
    """非表示の引継ぎが済んだ後、KB のロックを保持したまま実行する。"""
    jobs._writing()
    row = _fetch_one(
        jobs.conn,
        """SELECT COUNT(*) AS total FROM (
          SELECT e.edit_json,ROW_NUMBER() OVER (
            PARTITION BY e.item_kind,e.item_id ORDER BY e.revision DESC) AS rn
          FROM rag_kb_graph_edits e JOIN rag_kb_graph_builds b
            ON b.knowledge_base_id=e.knowledge_base_id AND b.build_id=e.build_id
          WHERE e.knowledge_base_id=:kb AND b.state='PUBLISHED'
            AND b.expected_generation=:generation - 1 AND e.state='PUBLISHED'
        ) WHERE rn=1 AND NVL(JSON_VALUE(edit_json,'$.hidden'),'false')='false'""",
        {"kb": jobs.kb_id, "generation": generation},
    )
    if not row:
        raise BuildConflict
    total = _int_value(row["total"])
    if not total:
        return
    manual: list[Manual] = []
    preview = rematch(jobs, manual=manual)
    if preview.build_id != build:
        raise BuildConflict
    plain: list[Match] = []
    typed: list[Match] = []
    if not preview.partial:
        for item in preview.items:
            request, edit = item.request, item.request.edit
            if request.build_id != build or request.expected_revision:
                raise BuildConflict
            if edit.hidden or edit.identifier or edit.merge_into:
                continue
            (typed if edit.type_id else plain).append(item)
    _write(jobs, build, plain)
    if typed:
        # 型の組み合わせは新しい関係で制約を破ることがある。関連する変更を一括で検査する。
        _execute(jobs.conn, "SAVEPOINT graph_replay_types", {})
        _write(jobs, build, typed)
        if config.mode == "strict":
            graph = _read(jobs.conn, jobs.kb_id, {}, _Budget(MAX_EVIDENCE_ROWS + 1), original=True)
            try:
                if graph.partial:
                    raise BuildConflict
                _check_types(jobs, build, config, graph)
            except BuildConflict:
                _execute(jobs.conn, "ROLLBACK TO graph_replay_types", {})
                typed.clear()
    restored = restore(jobs, build, config, manual) if manual and not preview.partial else 0
    if plain or typed or restored:
        jobs._event(build, "EDITS_INHERITED")
    if len(plain) + len(typed) + restored < total:
        # 旧版の対象や件数を返さず、照合できない修正が残ったことだけを記録する。
        jobs._event(build, "EDITS_REVIEW_REQUIRED")
