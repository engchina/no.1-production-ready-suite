"""Graph の手動構築。呼び出しごとに一つの Oracle トランザクションで扱う。"""

from enum import StrEnum
from uuid import uuid4

from pr_backend_core.api import paginate

from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute,
    _execute_count,
    _fetch_all,
    _fetch_one,
    _indexed_source_id_sql,
    _int_value,
    _json_bind,
    _json_input_sizes,
    _oracle_access_predicate_sql,
    _oracle_knowledge_base_access_predicate_sql,
    _with_tenant_bind,
)
from app.rag.request_context import current_audit_request_context
from app.schemas.common import Page
from app.schemas.graph_jobs import (
    Blocked,
    BuildConfirmation,
    GraphBuild,
    GraphBuildUsage,
    GraphDiff,
    GraphEstimate,
    estimate,
)
from app.schemas.graph_overview import member_digests

_COLUMNS = """build_id,CASE WHEN state='PUBLISHED' AND EXISTS (
                SELECT 1 FROM rag_kb_graph_build_events e
                WHERE e.knowledge_base_id=rag_kb_graph_builds.knowledge_base_id
                AND e.build_id=rag_kb_graph_builds.build_id AND e.step_code='GRAPH_DELETED')
                THEN 'DELETED' ELSE state END AS state,
              config_revision,attempt,actor_uuid,manifest_digest,
              SYS_EXTRACT_UTC(created_at) AS created_at,
              SYS_EXTRACT_UTC(started_at) AS started_at,
              SYS_EXTRACT_UTC(finished_at) AS finished_at,error_code,
              JSON_VALUE(usage_json,'$.document_count' RETURNING NUMBER) AS document_count,
              JSON_VALUE(usage_json,'$.input_characters' RETURNING NUMBER) AS input_characters,
              JSON_VALUE(usage_json,'$.extraction_model') AS extraction_model,
              JSON_VALUE(usage_json,'$.embedding_model') AS embedding_model,
              NVL(JSON_VALUE(usage_json,'$.kind'),'full') AS kind,
              JSON_VALUE(usage_json,'$.diff.added' RETURNING NUMBER) AS diff_added,
              JSON_VALUE(usage_json,'$.diff.removed' RETURNING NUMBER) AS diff_removed,
              JSON_VALUE(usage_json,'$.diff.changed' RETURNING NUMBER) AS diff_changed"""
_ACTIVE = "state IN ('QUEUED','RUNNING','CANCELLING','REVIEW')"


class BuildFailure(StrEnum):
    """構築履歴に記録してよい固定の理由。例外の本文やオブジェクト名は受け取らない。"""

    BUILD_FAILED = "BUILD_FAILED"
    INPUT_CHECK_FAILED = "INPUT_CHECK_FAILED"
    MANIFEST = "MANIFEST"
    ORACLE = "ORACLE"
    CREATION_UNKNOWN = "CREATION_UNKNOWN"
    ACCESS_OR_LEASE = "ACCESS_OR_LEASE"
    PUBLISH_FAILED = "PUBLISH_FAILED"
    # 上限の時間までに、差分の反映が終わらなかった。
    DIFF_UNFINISHED = "DIFF_UNFINISHED"


class BuildConflict(Exception):
    """確認のやり直しが必要、または状態が変わった。`reason` は構築できない理由。"""

    def __init__(self, reason: Blocked | None = None) -> None:
        super().__init__(reason)
        self.reason = reason


def _graph_manifest_sql() -> str:
    # 自前の索引を持つ重複は自分の原文を、持たない重複は正本を使う（#7022）。
    # 重複文書は所属と正本の両方で認可する。対象外を WHERE で落とすと、
    # 一部しか読めない KB が全件準備済みに見えるため、外部結合で欠落を検出する。
    # 所属する文書が旧版なら対象から外す（#7016）。読めない文書と、正本だけが旧版の文書は
    # 行を残し、欠けたまま公開しない。
    return f"""SELECT d.document_id AS member_id,
                src.document_id AS source_id,src.content_sha256 AS fingerprint,
                s.chunk_set_id,s.chunk_count
            FROM rag_document_knowledge_bases m
            JOIN rag_knowledge_bases kb ON kb.knowledge_base_id=m.knowledge_base_id
            LEFT JOIN (SELECT own.*,{_indexed_source_id_sql("own")} AS indexed_source_id
                FROM rag_documents own) d ON d.document_id=m.document_id
                AND DECODE(d.tenant_id_hash,kb.tenant_id_hash,1,0)=1
                AND DECODE(m.tenant_id_hash,kb.tenant_id_hash,1,0)=1
                AND {_oracle_access_predicate_sql(alias="d")}
            LEFT JOIN rag_documents src
                ON src.document_id=d.indexed_source_id
                AND DECODE(src.tenant_id_hash,kb.tenant_id_hash,1,0)=1
                AND {_oracle_access_predicate_sql(alias="src")}
            LEFT JOIN rag_chunk_sets s ON s.document_id=src.document_id
                AND src.status='INDEXED' AND src.superseded_by_document_id IS NULL
                AND s.status='INDEXED' AND s.is_active=1 AND s.chunk_count>0
                AND DECODE(s.tenant_id_hash,kb.tenant_id_hash,1,0)=1
                AND EXISTS (SELECT 1 FROM rag_document_recipes r WHERE r.recipe_id=s.recipe_id
                    AND r.document_id=s.document_id)
            WHERE m.knowledge_base_id=:kb
                AND d.superseded_by_document_id IS NULL"""


def limited_view() -> bool:
    """見られる範囲が絞られた利用者か。過去の版の件数から、見られない文書の有無が分かる。"""
    actor = current_audit_request_context()
    return any(
        scope is not None
        for scope in (
            actor.allowed_knowledge_base_ids,
            actor.allowed_document_ids,
            actor.allowed_category_names,
        )
    )


class GraphJobs:
    """KB と要求者をトランザクション内で確認する。リースの時刻には DB を使う。"""

    def __init__(self, conn: OracleConnectionProtocol, kb_id: str, *, write: bool = False) -> None:
        self.created_build_id: str | None = None
        self.conn = conn
        self.kb_id = kb_id
        self.write = write
        actor = current_audit_request_context().user_uuid
        if not actor:
            raise KeyError
        self.actor = actor
        kb = _fetch_one(
            conn,
            f"""SELECT status FROM rag_knowledge_bases
            WHERE knowledge_base_id=:kb AND {_oracle_knowledge_base_access_predicate_sql()}
            {"FOR UPDATE" if write else ""}""",
            _with_tenant_bind({"kb": kb_id}),
        )
        if not kb:
            raise KeyError
        self.active = kb["status"] == "ACTIVE"

    def _writing(self) -> None:
        if not self.write:
            raise RuntimeError("書き込みには KB のロックが必要です。")

    def _views(self, rows: list[dict[str, object]]) -> list[GraphBuild]:
        # 原文のハッシュを含む JSON 全体は取得しない。
        builds = [GraphBuild.model_validate(r) for r in rows]
        if not builds:
            return builds
        digest = None
        if self.active:
            try:
                manifest = _fetch_all(
                    self.conn, _graph_manifest_sql(), _with_tenant_bind({"kb": self.kb_id})
                )
                digest = estimate(
                    self.kb_id, manifest, revision=0, generation=0, busy=False, available=False
                ).manifest_digest
            except KeyError:
                pass
        for build, row in zip(builds, rows, strict=True):
            # 未記録と失効を区別せず、対象外の文書の有無を推測させない。
            if (
                digest
                and digest == row.get("manifest_digest")
                and any(row.get(field) is not None for field in GraphBuildUsage.model_fields)
            ):
                build.usage = GraphBuildUsage.model_validate(row)
            if (
                digest
                and (digest == row.get("manifest_digest") or not limited_view())
                and row.get("diff_added") is not None
            ):
                build.diff = GraphDiff.model_validate(
                    {key: row[f"diff_{key}"] for key in GraphDiff.model_fields}
                )
        return builds

    def history(self, limit: int, offset: int) -> Page[GraphBuild]:
        count = _fetch_one(
            self.conn,
            """SELECT COUNT(*) AS n FROM rag_kb_graph_builds
            WHERE knowledge_base_id=:kb""",
            {"kb": self.kb_id},
        )
        rows = _fetch_all(
            self.conn,
            f"""SELECT {_COLUMNS} FROM rag_kb_graph_builds
            WHERE knowledge_base_id=:kb ORDER BY created_at DESC,build_id
            OFFSET :row_offset ROWS FETCH NEXT :row_limit ROWS ONLY""",
            {"kb": self.kb_id, "row_offset": offset, "row_limit": limit},
        )
        return paginate(
            self._views(rows),
            total=_int_value(count["n"]) if count else 0,
            limit=limit,
            offset=offset,
        )

    def get(self, build_id: str) -> GraphBuild:
        row = _fetch_one(
            self.conn,
            f"""SELECT {_COLUMNS} FROM rag_kb_graph_builds
            WHERE knowledge_base_id=:kb AND build_id=:id""",
            {"kb": self.kb_id, "id": build_id},
        )
        if not row:
            raise KeyError
        return self._views([row])[0]

    def preview(
        self,
        *,
        available: bool = False,
        capture: list[dict[str, object]] | None = None,
        archived: bool = False,
    ) -> GraphEstimate:
        if not self.active and not archived:
            raise BuildConflict
        snapshot = _fetch_one(
            self.conn,
            f"""SELECT
            (SELECT MAX(revision) FROM rag_kb_graph_configs WHERE knowledge_base_id=:kb) AS rev,
            (SELECT generation FROM rag_kb_graph_heads WHERE knowledge_base_id=:kb) AS generation,
            (SELECT COUNT(*) FROM rag_kb_graph_builds
                WHERE knowledge_base_id=:kb AND {_ACTIVE}) AS busy
            FROM dual""",
            {"kb": self.kb_id},
        )
        if snapshot is None:
            raise KeyError
        rows = _fetch_all(
            self.conn,
            _graph_manifest_sql(),
            _with_tenant_bind({"kb": self.kb_id}),
        )
        result = estimate(
            self.kb_id,
            rows,
            revision=_int_value(snapshot["rev"]),
            generation=_int_value(snapshot["generation"]),
            busy=bool(snapshot["busy"]),
            available=available,
        )

        if capture is not None:
            capture.extend(rows)
        return result

    def _event(self, build_id: str, step: str) -> None:
        _execute(
            self.conn,
            """INSERT INTO rag_kb_graph_build_events
            (knowledge_base_id, build_id, event_no, actor_uuid, step_code)
            SELECT :kb,:id,NVL(MAX(event_no),0)+1,:actor,:step FROM rag_kb_graph_build_events
            WHERE knowledge_base_id=:kb AND build_id=:id""",
            {"kb": self.kb_id, "id": build_id, "actor": self.actor, "step": step},
        )

    def enqueue(self, confirmation: BuildConfirmation, *, available: bool = False) -> GraphBuild:
        """実行手段を確認した呼び出し元だけが受付を有効にする。"""
        self._writing()
        prior = _fetch_one(
            self.conn,
            """SELECT build_id,actor_uuid,config_revision,manifest_digest,
            expected_generation,NVL(JSON_VALUE(usage_json,'$.kind'),'full') AS kind
            FROM rag_kb_graph_builds WHERE knowledge_base_id=:kb
            AND request_key=:req""",
            {"kb": self.kb_id, "req": confirmation.request_key},
        )
        if prior:
            if (
                prior["actor_uuid"] != self.actor
                or prior["config_revision"] != confirmation.config_revision
                or prior["manifest_digest"] != confirmation.manifest_digest
                or prior["expected_generation"] != confirmation.generation
                or prior["kind"] != confirmation.kind
            ):
                raise BuildConflict
            return self.get(str(prior["build_id"]))
        current = self.preview(available=available)
        if (
            not current.can_start
            or current.config_revision != confirmation.config_revision
            or current.manifest_digest != confirmation.manifest_digest
            or current.generation != confirmation.generation
        ):
            raise BuildConflict(current.blocking_reason)
        build_id = uuid4().hex
        _execute(
            self.conn,
            """INSERT INTO rag_kb_graph_builds
            (knowledge_base_id,build_id,actor_uuid,request_key,config_revision,manifest_digest,expected_generation)
            VALUES (:kb,:id,:actor,:req,:rev,:digest,:gen)""",
            {
                "kb": self.kb_id,
                "id": build_id,
                "actor": self.actor,
                "req": confirmation.request_key,
                "rev": current.config_revision,
                "digest": current.manifest_digest,
                "gen": current.generation,
            },
        )
        self.created_build_id = build_id
        self._event(build_id, "QUEUED")
        return self.get(build_id)

    def cancel(self, build_id: str) -> GraphBuild:
        self._writing()
        current = self.get(build_id)
        if current.state in ("CANCELLING", "CANCELLED"):
            return current
        # 差分の反映は取り消せない。原文の写しを戻しても、抽出の呼び出しは止まらない（D-7325）。
        if current.state not in ("QUEUED", "RUNNING") or current.kind == "diff":
            raise BuildConflict
        step = "CANCELLING" if current.state == "RUNNING" else "CANCELLED"
        _execute(
            self.conn,
            """UPDATE rag_kb_graph_builds SET state=:step,
            finished_at=CASE WHEN :step='CANCELLED' THEN SYSTIMESTAMP END
            WHERE knowledge_base_id=:kb AND build_id=:id""",
            {"kb": self.kb_id, "id": build_id, "step": step},
        )
        self._event(build_id, step)
        return self.get(build_id)

    def _current(self, build_id: str, *, capture: list[dict[str, object]] | None = None) -> bool:
        """取得と終了の両方で確認する。書き込み枠を占めているのはこの要求自身。"""
        row = _fetch_one(
            self.conn,
            """SELECT manifest_digest,config_revision,expected_generation
            FROM rag_kb_graph_builds WHERE knowledge_base_id=:kb AND build_id=:id
            AND actor_uuid=:actor""",
            {"kb": self.kb_id, "id": build_id, "actor": self.actor},
        )
        if not row or not self.active:
            return False
        try:
            current = self.preview(capture=capture)
        except KeyError:
            return False
        return (
            current.document_count > 0
            and not current.blocked_document_ids
            and current.config_revision == row["config_revision"]
            and current.generation == row["expected_generation"]
            and current.manifest_digest == row["manifest_digest"]
        )

    def claim(self, build_id: str, *, seconds: int) -> str | None:
        """確認後に対象が変わっていたら STALE を確定できるよう例外ではなく None を返す。"""
        self._writing()
        if seconds <= 0:
            raise BuildConflict
        if not self._current(build_id):
            changed = _execute_count(
                self.conn,
                """UPDATE rag_kb_graph_builds
                SET state='STALE',finished_at=SYSTIMESTAMP
                WHERE knowledge_base_id=:kb AND build_id=:id AND actor_uuid=:actor
                AND state='QUEUED'""",
                {"kb": self.kb_id, "id": build_id, "actor": self.actor},
            )
            if not changed:
                raise BuildConflict
            self._event(build_id, "STALE")
            return None
        token = uuid4().hex
        changed = _execute_count(
            self.conn,
            """UPDATE rag_kb_graph_builds SET
            state='RUNNING',lease_token=:token,lease_until=SYSTIMESTAMP+NUMTODSINTERVAL(:secs,'SECOND'),
            attempt=attempt+1,started_at=SYSTIMESTAMP
            WHERE knowledge_base_id=:kb AND build_id=:id AND state='QUEUED'
              AND actor_uuid=:actor""",
            {
                "kb": self.kb_id,
                "id": build_id,
                "actor": self.actor,
                "token": token,
                "secs": seconds,
            },
        )
        if not changed:
            raise BuildConflict
        self._event(build_id, "RUNNING")
        return token

    def heartbeat(self, build_id: str, token: str, *, seconds: int) -> bool:
        self._writing()
        return (
            self.active
            and seconds > 0
            and bool(
                _execute_count(
                    self.conn,
                    """UPDATE rag_kb_graph_builds
            SET lease_until=SYSTIMESTAMP+NUMTODSINTERVAL(:secs,'SECOND')
            WHERE knowledge_base_id=:kb AND build_id=:id AND actor_uuid=:actor
            AND state='RUNNING' AND lease_token=:token
            AND lease_until>SYSTIMESTAMP""",
                    {
                        "kb": self.kb_id,
                        "id": build_id,
                        "actor": self.actor,
                        "token": token,
                        "secs": seconds,
                    },
                )
            )
        )

    def finish(
        self,
        build_id: str,
        token: str,
        *,
        failed: bool = False,
        failure_code: BuildFailure = BuildFailure.BUILD_FAILED,
    ) -> GraphBuild:
        """REVIEW なら、呼び出し元が同じトランザクションで公開か失敗を確定する。

        取消要求を優先し、古い作業者は終了状態を変更できない。
        """
        self._writing()
        rows: list[dict[str, object]] = []
        changed = _execute_count(
            self.conn,
            """UPDATE rag_kb_graph_builds SET
            state=CASE WHEN state='CANCELLING' THEN 'CANCELLED' ELSE :step END,
            error_code=CASE WHEN state='RUNNING' AND :step='FAILED' THEN :failure_code END,
            finished_at=CASE WHEN state='CANCELLING' OR :step<>'REVIEW' THEN SYSTIMESTAMP END,
            lease_token=NULL,lease_until=NULL
            WHERE knowledge_base_id=:kb AND build_id=:id AND actor_uuid=:actor
            AND state IN ('RUNNING','CANCELLING') AND lease_token=:token
            AND lease_until>SYSTIMESTAMP""",
            {
                "kb": self.kb_id,
                "id": build_id,
                "actor": self.actor,
                "token": token,
                "failure_code": BuildFailure(failure_code).value,
                "step": "FAILED"
                if failed
                else ("REVIEW" if self._current(build_id, capture=rows) else "STALE"),
            },
        )
        if not changed:
            raise BuildConflict
        result = self.get(build_id)
        if result.state == "REVIEW":
            _execute(
                self.conn,
                """UPDATE rag_kb_graph_builds
                SET usage_json=JSON_MERGEPATCH(NVL(usage_json,JSON('{}')),
                    JSON(:payload) RETURNING JSON ERROR ON ERROR)
                WHERE knowledge_base_id=:kb AND build_id=:id AND state='REVIEW'""",
                {
                    "kb": self.kb_id,
                    "id": build_id,
                    "payload": _json_bind({"member_digests": member_digests(rows)}),
                },
                input_sizes=_json_input_sizes("payload"),
            )
        self._event(build_id, result.state)
        return result

    def reject(self, build_id: str) -> GraphBuild:
        """公開できなかった構築を失敗で終わらせる。公開中の Graph は変えない。"""
        self._writing()
        if not _execute_count(
            self.conn,
            """UPDATE rag_kb_graph_builds SET state='FAILED',finished_at=SYSTIMESTAMP,
            error_code=:failure_code
            WHERE knowledge_base_id=:kb AND build_id=:id AND state='REVIEW'""",
            {
                "kb": self.kb_id,
                "id": build_id,
                "failure_code": BuildFailure.PUBLISH_FAILED.value,
            },
        ):
            raise BuildConflict
        self._event(build_id, "FAILED")
        return self.get(build_id)

    def expire(self, build_id: str) -> bool:
        """課金済みの可能性があるため、期限切れを自動で再実行しない。"""
        self._writing()
        changed = _execute_count(
            self.conn,
            """UPDATE rag_kb_graph_builds SET
            state=CASE WHEN state='CANCELLING' THEN 'CANCELLED' ELSE 'FAILED' END,
            lease_token=NULL,lease_until=NULL,finished_at=SYSTIMESTAMP,error_code='LEASE_EXPIRED'
            WHERE knowledge_base_id=:kb AND build_id=:id
            AND state IN ('RUNNING','CANCELLING') AND lease_until<=SYSTIMESTAMP""",
            {"kb": self.kb_id, "id": build_id},
        )
        if changed:
            self._event(build_id, "LEASE_EXPIRED")
        return bool(changed)
