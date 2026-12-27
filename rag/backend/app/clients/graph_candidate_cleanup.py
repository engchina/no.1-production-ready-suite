"""未公開の Graph 候補の予約と回収。再試行しない専用の DB セッションで使う。

DDL は暗黙に commit するため、行ロックだけでは構築中の候補を保護できない。
予約から最後の Oracle 呼び出しまで同じセッションで排他を保つ。応答が不明な
ときはその接続を廃棄し、別の接続でこのジョブの記録から再照合する。
"""

import hashlib
import json
import re
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute,
    _execute_count,
    _fetch_one,
    _oracle_knowledge_base_access_predicate_sql,
    _with_tenant_bind,
)
from app.rag.request_context import current_audit_request_context


class CandidateUnconfirmed(Exception):
    """対象か状態を確認できない。モデルを再実行せず、後で照合し直す。"""


@dataclass(frozen=True)
class _Job:
    connection: OracleConnectionProtocol
    tenant: str | None
    kb: str
    build: str

    @property
    def binds(self) -> dict[str, object]:
        actor = current_audit_request_context().user_uuid
        if not actor or not self.kb or not self.build:
            raise CandidateUnconfirmed
        return _with_tenant_bind(
            {"tenant": self.tenant, "kb": self.kb, "build": self.build, "actor": actor}
        )

    def lock(self, lease: str | None = None) -> str | None:
        # 本番のテナント指定なしの KB は NULL。同じ KB と実行者の記録のみを認める。
        condition = (
            "b.state='RUNNING' AND b.lease_token=:lease AND b.lease_until>SYSTIMESTAMP"
            if lease is not None
            else """b.state IN ('FAILED','CANCELLED','STALE') AND b.finished_at IS NOT NULL
                AND b.lease_token IS NULL AND b.lease_until IS NULL"""
        )
        row = _fetch_one(
            self.connection,
            f"""SELECT b.graph_name FROM rag_kb_graph_builds b
            JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
            WHERE b.knowledge_base_id=:kb AND b.build_id=:build AND b.actor_uuid=:actor
            AND DECODE(k.tenant_id_hash,:tenant,1,0)=1
            AND {_oracle_knowledge_base_access_predicate_sql(alias="k")}
            AND {condition}
            AND NOT EXISTS (SELECT 1 FROM rag_kb_graph_heads h
                WHERE h.knowledge_base_id=b.knowledge_base_id AND h.build_id=b.build_id)
            FOR UPDATE OF b.graph_name""",
            self.binds | {"lease": lease},
        )
        if row is None:
            raise CandidateUnconfirmed
        return str(row["graph_name"]) if row["graph_name"] else None

    def recorded(self, step: str) -> bool:
        return (
            _fetch_one(
                self.connection,
                """SELECT 1 AS marked FROM rag_kb_graph_build_events
            WHERE knowledge_base_id=:kb AND build_id=:build AND step_code=:step""",
                self.binds | {"step": step},
            )
            is not None
        )

    def record(self, step: str) -> None:
        _execute(
            self.connection,
            """INSERT INTO rag_kb_graph_build_events
            (knowledge_base_id,build_id,event_no,actor_uuid,step_code)
            SELECT :kb,:build,NVL(MAX(event_no),0)+1,:actor,:step FROM rag_kb_graph_build_events
            WHERE knowledge_base_id=:kb AND build_id=:build""",
            self.binds | {"step": step},
        )
        self.connection.commit()


@contextmanager
def _exclusive(job: _Job) -> Iterator[None]:
    # Oracle の利用者ロック ID は 0..1073741823。衝突時は別の操作を待たず保留する。
    digest = hashlib.sha256(json.dumps(["rag_graph", job.kb, job.build]).encode()).digest()
    binds = {"lock_id": int.from_bytes(digest[:4], "big") % (1 << 30)}
    conn = job.connection
    if _fetch_one(conn, "SELECT DBMS_LOCK.REQUEST(:lock_id,6,0,FALSE) AS rc FROM dual", binds) != {
        "rc": 0
    }:
        raise CandidateUnconfirmed

    def release() -> None:
        conn.rollback()
        if _fetch_one(conn, "SELECT DBMS_LOCK.RELEASE(:lock_id) AS rc FROM dual", binds) != {
            "rc": 0
        }:
            raise CandidateUnconfirmed

    try:
        yield
    except BaseException as primary:
        try:
            release()
        except Exception:
            # 通信断では後始末にも失敗する。最初の失敗区分と候補名を失わない。
            primary.add_note("排他の解除を確認できません。専用接続を破棄してください。")
        raise
    else:
        release()


def property_graph(name: str) -> str:
    """構築ごとの専用のプロパティ・グラフの名前。"""
    return name + "_P"


def _source(conn: OracleConnectionProtocol, name: str) -> str | None:
    row = _fetch_one(
        conn,
        """SELECT USER AS owner_name, object_id FROM user_objects
        WHERE object_name=:source_name AND object_type='TABLE'
        AND SYS_CONTEXT('USERENV','CURRENT_SCHEMA')=USER""",
        {"source_name": name + "_S"},
    )
    if not row:
        return None
    # オブジェクトの再作成後は名前が同じでも別物。履歴には原文や表名を残さない。
    identity = json.dumps([row["owner_name"], name, str(row["object_id"])])
    return "SOURCE_" + hashlib.sha256(identity.encode()).hexdigest()[:48]


def _graph_exists(conn: OracleConnectionProtocol, name: str, *, any_status: bool = False) -> bool:
    """この製品が作った Graph が残っているか。`any_status` なら作りかけと失敗も認める。"""
    owner = _fetch_one(
        conn,
        "SELECT USER AS owner_name FROM dual WHERE SYS_CONTEXT('USERENV','CURRENT_SCHEMA')=USER",
        {},
    )
    if not owner:
        raise CandidateUnconfirmed
    try:
        status = _fetch_one(
            conn,
            """SELECT JSON_SERIALIZE(DBMS_AI_GRAPHRAG.GET_KNOWLEDGE_GRAPH_STATUS(
                kg_name=>:kg) RETURNING CLOB) AS info FROM dual""",
            {"kg": name},
        )
    except Exception as exc:
        # パッケージ独自のエラー番号だけでは不存在と断定しない。
        expected = f"ORA-20003: knowledge graph {owner['owner_name']}.{name} does not exist"
        if str(exc).splitlines()[:1] != [expected]:
            raise
        if _fetch_one(
            conn,
            """SELECT 1 AS leftover FROM user_objects WHERE INSTR(object_name,:kg)>0
            AND object_name<>:src FETCH FIRST 1 ROW ONLY""",
            {"kg": name, "src": name + "_S"},
        ):
            raise CandidateUnconfirmed from exc
        return False
    if not status:
        raise CandidateUnconfirmed
    data = json.loads(str(status["info"]))
    sources = data.get("sources")
    if (
        # 作成の途中か失敗なら、DB 側の処理の終了が明らかでないので自動回収しない。一部の抽出の
        # 失敗（READY_PARTIAL）と差分の処理中は、そのまま消せる（実機で確認。#7325）。
        (not any_status and data.get("kg_status") not in ("READY", "READY_PARTIAL"))
        or data.get("kg_name") != f'"{owner["owner_name"]}"."{name}"'
        or not isinstance(sources, list)
        or len(sources) != 1
        or sources[0].get("source_name") != f"{owner['owner_name']}.{name}_S"
        or sources[0].get("source_column") != "CONTENT"
        or (not any_status and sources[0].get("source_status") != "READY")
        or not isinstance(sources[0].get("dml_maintenance"), bool)
    ):
        raise CandidateUnconfirmed
    return True


def confirmed_source(
    conn: OracleConnectionProtocol, knowledge_base_id: str, build_id: str, name: str
) -> str | None:
    """構築が作った本物の原文の表なら、その記録の名前を返す。"""
    marker = _source(conn, name)
    if marker and _fetch_one(
        conn,
        """SELECT 1 AS confirmed FROM rag_kb_graph_build_events
        WHERE knowledge_base_id=:kb AND build_id=:job
            AND step_code IN ('CANDIDATE_RESERVED',:marker)
        HAVING COUNT(DISTINCT step_code)=2""",
        {"kb": knowledge_base_id, "job": build_id, "marker": marker},
    ):
        return marker
    return None


@dataclass(frozen=True)
class CandidateReservation:
    name: str
    _job: _Job
    _lease: str

    def check_lease(self) -> None:
        """原文の確定後に呼ぶ。モデルの待機中は行ロックを残さない。"""
        try:
            if self._job.lock(self._lease) != self.name:
                raise CandidateUnconfirmed
        finally:
            self._job.connection.rollback()

    def record_source(self) -> None:
        """専用原文表の CREATE 成功直後、Graph の作成要求の前に呼び出す。"""
        if self._job.lock(self._lease) != self.name:
            raise CandidateUnconfirmed
        marker = _source(self._job.connection, self.name)
        if not marker:
            raise CandidateUnconfirmed
        self._job.record(marker)


@contextmanager
def reserve_candidate(
    connection: OracleConnectionProtocol,
    *,
    tenant_id_hash: str | None,
    knowledge_base_id: str,
    build_id: str,
    lease_token: str,
) -> Iterator[CandidateReservation]:
    """新しいジョブだけに名前を発行し、呼び出し中はリース切れ後も回収を防ぐ。"""
    job = _Job(connection, tenant_id_hash, knowledge_base_id, build_id)
    with _exclusive(job):
        if not lease_token or job.lock(lease_token) is not None:
            raise CandidateUnconfirmed
        name = "RAG_G_" + secrets.token_hex(10).upper()
        if _source(connection, name) or _graph_exists(connection, name):
            raise CandidateUnconfirmed
        if (
            _execute_count(
                connection,
                """UPDATE rag_kb_graph_builds SET graph_name=:kg WHERE knowledge_base_id=:kb
            AND build_id=:build AND graph_name IS NULL AND state='RUNNING'
            AND lease_token=:lease AND lease_until>SYSTIMESTAMP""",
                job.binds | {"kg": name, "lease": lease_token},
            )
            != 1
        ):
            raise CandidateUnconfirmed
        job.record("CANDIDATE_RESERVED")
        yield CandidateReservation(name, job, lease_token)


def reclaim_candidate(
    connection: OracleConnectionProtocol,
    *,
    tenant_id_hash: str | None,
    knowledge_base_id: str,
    build_id: str,
) -> None:
    """失敗・取消・失効した同じ実行の候補だけを回収する。公開版には触れない。"""
    job = _Job(connection, tenant_id_hash, knowledge_base_id, build_id)
    _reclaim(job)


def _reserved(job: _Job, name: str | None) -> bool:
    return bool(
        name and re.fullmatch(r"RAG_G_[0-9A-F]{20}", name) and job.recorded("CANDIDATE_RESERVED")
    )


def _owned(job: _Job, name: str, *, any_status: bool) -> tuple[str | None, bool]:
    """原文の表の記録と、Graph の有無。この構築が作った物と確かめられなければ止める。"""
    marker = _source(job.connection, name)
    # 表作成と記録の間で停止した場合も、同名の別の表との区別がつかない。
    if marker and not job.recorded(marker):
        raise CandidateUnconfirmed
    exists = _graph_exists(job.connection, name, any_status=any_status)
    if exists and not marker:
        raise CandidateUnconfirmed
    return marker, exists


def _reclaim(job: _Job, *, any_status: bool = False) -> None:
    """呼び出し側の回収条件に加え、排他と実物の帰属を必ず確かめる。

    `any_status` は、作成の途中で切れて `FAILED` のまま残ったものも消す。作成したセッションがまだ
    あれば `CREATING` で、Oracle が `DROP_KNOWLEDGE_GRAPH` を断る（どちらも実機で確認。#7325）。
    """
    connection = job.connection
    with _exclusive(job):
        name = job.lock()
        if not name or not _reserved(job, name):
            raise CandidateUnconfirmed
        if job.recorded("CANDIDATE_RECLAIMED"):
            return
        marker, exists = _owned(job, name, any_status=any_status)
        if exists:
            # Graph の削除は実行中のトランザクションを拒否する。セッションの排他は残す。
            connection.rollback()
            _execute(connection, f'DROP PROPERTY GRAPH IF EXISTS "{property_graph(name)}"', {})
            _execute(
                connection,
                "BEGIN DBMS_AI_GRAPHRAG.DROP_KNOWLEDGE_GRAPH(kg_name=>:kg); END;",
                {"kg": name},
            )
            if job.lock() != name or _graph_exists(connection, name, any_status=any_status):
                raise CandidateUnconfirmed
        if marker:
            if _source(connection, name) != marker:
                raise CandidateUnconfirmed
            _execute(connection, f'DROP TABLE "{name}_S" PURGE', {})
        if job.lock() != name:
            raise CandidateUnconfirmed
        job.record("CANDIDATE_RECLAIMED")
