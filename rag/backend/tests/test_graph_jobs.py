"""KB の事前確認、要求の冪等性とリース（D-6494）。"""

import json
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.clients.graph_authorized import _rows
from app.clients.graph_job_store import BuildConflict, GraphJobs, _graph_manifest_sql
from app.clients.oracle import (
    OracleClient,
    OracleConnectionProtocol,
    _execute,
    _fetch_all,
    _fetch_one,
    _json_loads,
    _with_tenant_bind,
)
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.graph_jobs import BuildConfirmation, FullBuild, estimate
from app.schemas.graph_overview import member_digests
from app.security.permissions import GRAPH_BUILD, GRAPH_PUBLISH, permission_for_route


def _row(member: str = "a", version: str | None = "v") -> dict[str, object]:
    return {"member_id": member, "source_id": "s", "chunk_set_id": version, "fingerprint": "f"}


def test_complete_manifest_is_order_independent_and_bound_to_version_and_kb() -> None:
    def digest(kb: str, *rows: dict[str, object]) -> str:
        return estimate(
            kb, list(rows), revision=1, generation=0, busy=False, available=True
        ).manifest_digest

    first, second = _row(), _row(version="v2")
    baseline = digest("x", first, second)
    assert baseline == digest("x", second, first)
    assert baseline != digest("x", first)
    assert baseline != digest("y", first, second)
    assert baseline != digest("x", first, _row("b", "v2"))
    assert baseline != digest("x", first, dict(second, fingerprint="different"))


@pytest.mark.parametrize(
    ("rows", "revision", "busy", "reason"),
    [
        ([], 0, False, "NO_CONFIG"),
        ([], 1, False, "EMPTY"),
        ([_row()], 1, True, "BUSY"),
        ([_row()], 1, False, "WORKER_UNAVAILABLE"),
        ([_row(), _row("b", None)], 1, False, "INCOMPLETE"),
    ],
)
def test_incomplete_input_blocks_start(
    rows: list[dict[str, object]], revision: int, busy: bool, reason: str
) -> None:
    state = estimate("x", rows, revision=revision, generation=0, busy=busy, available=False)
    assert not state.can_start and state.blocking_reason == reason
    if reason == "INCOMPLETE":
        assert state.blocked_document_ids == ["b"]
        assert state.document_count == 2 and state.ready_count == 1


@pytest.mark.parametrize("missing", ["member_id", "source_id"])
def test_hidden_sources_do_not_produce_partial_counts(missing: str) -> None:
    with pytest.raises(KeyError):
        estimate(
            "x",
            [_row(), {**_row("b"), missing: None}],
            revision=1,
            generation=0,
            busy=False,
            available=True,
        )


@pytest.mark.parametrize("field", ["document_ids", "tenant_id_hash", "available", "actor_uuid"])
def test_scope_and_capability_are_not_input(field: str) -> None:
    with pytest.raises(ValidationError):
        FullBuild.model_validate({field: True})
    with pytest.raises(ValidationError):
        BuildConfirmation.model_validate(
            {
                "request_key": "a",
                "manifest_digest": "a" * 64,
                "config_revision": 1,
                "generation": 0,
                field: True,
            }
        )


@pytest.mark.parametrize(
    ("method", "suffix"),
    [
        ("POST", "estimates"),
        ("POST", "builds"),
        ("GET", "builds"),
        ("GET", "builds/{build_id}"),
        ("POST", "builds/{build_id}/cancel"),
    ],
)
def test_management_permission(method: str, suffix: str) -> None:
    path = "/knowledge-bases/{knowledge_base_id}/graph/" + suffix
    assert permission_for_route(method, path) == frozenset(
        {GRAPH_BUILD, GRAPH_PUBLISH} if method == "GET" else {GRAPH_BUILD}
    )


def _check_read_sources(
    conn: OracleConnectionProtocol, kb: str, *, own: str, reuse: str, canonical: str, tenant: str
) -> None:
    """公開済みの Graph の読み込みが、構築と同じ側の原文を使うことを確かめる（#7022）。"""
    _execute(conn, "SAVEPOINT graph_read", {})
    base = {"kb": kb, "digest": "a" * 64}
    _execute(
        conn,
        """INSERT INTO rag_kb_graph_configs
        (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
        VALUES (:kb,1,:digest,JSON('{}'),'actor')""",
        base,
    )
    _execute(
        conn,
        """INSERT INTO rag_kb_graph_builds (knowledge_base_id,build_id,request_key,
            config_revision,manifest_digest,expected_generation,actor_uuid)
        VALUES (:kb,'read','read',1,:digest,0,'actor')""",
        base,
    )
    for number, source in enumerate((own, canonical), 1):
        _execute(
            conn,
            """INSERT INTO rag_chunks (chunk_id,document_id,chunk_set_id,chunk_index,
                chunk_text,search_text,tenant_id_hash)
            VALUES (:source,:source,:source,0,'合成原文','合成原文',:tenant)""",
            {"source": source, "tenant": tenant},
        )
        evidence = {
            "row_id": 1,
            "chunk_pk": 1,
            "document_id": source,
            "chunk_set_id": source,
            "chunk_id": source,
            "element_ids": [],
            "text_sha256": "a" * 64,
        }
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_nodes (knowledge_base_id,build_id,node_id,node_json)
            VALUES (:kb,'read',:id,JSON(:node))""",
            {"kb": kb, "id": number, "node": json.dumps({"title": "x", "evidence": [evidence]})},
        )

    def read() -> dict[object, object]:
        rows = _rows(conn, kb, "read", {}, edge=False, remaining=10)
        return {row["document_id"]: row["direct_member"] for row in rows}

    # 自分の原文は直接の所属として、正本の原文は写しを通したものとして読む。
    assert read() == {own: 1, canonical: 0}
    _execute(
        conn,
        "DELETE FROM rag_document_knowledge_bases WHERE knowledge_base_id=:kb AND document_id=:id",
        {"kb": kb, "id": reuse},
    )
    assert read() == {own: 1}
    _execute(conn, "ROLLBACK TO SAVEPOINT graph_read", {})


def _check(conn: OracleConnectionProtocol) -> None:
    kb, other, doc = (uuid4().hex for _ in range(3))
    tenant = uuid4().hex + uuid4().hex
    b = {"kb": kb, "other": other, "doc": doc, "tenant": tenant, "digest": "a" * 64}
    scope = AuditRequestContext(
        user_uuid="actor", tenant_id_hash=tenant, allowed_knowledge_base_ids=frozenset({kb, other})
    )
    token = set_audit_request_context(scope)
    try:
        for key in (kb, other):
            _execute(
                conn,
                """INSERT INTO rag_knowledge_bases (knowledge_base_id,name,tenant_id_hash)
            VALUES (:kb,:kb,:tenant)""",
                {**b, "kb": key},
            )
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_configs
        (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
        VALUES (:kb,1,:digest,JSON('{}'),'actor')""",
            b,
        )
        _execute(
            conn,
            """INSERT INTO rag_documents (document_id,file_name,tenant_id_hash,status)
        VALUES (:doc,:doc,:tenant,'INDEXED')""",
            b,
        )
        _execute(
            conn,
            """INSERT INTO rag_document_knowledge_bases
        (knowledge_base_id,document_id,tenant_id_hash) VALUES (:kb,:doc,:tenant)""",
            b,
        )
        _execute(
            conn,
            """INSERT INTO rag_document_recipes
        (recipe_id,document_id,slot_no,status,tenant_id_hash)
         VALUES (:doc,:doc,1,'INDEXED',:tenant)""",
            b,
        )
        store = GraphJobs(conn, kb, write=True)
        assert store.preview().blocked_document_ids == [doc]
        _execute(
            conn,
            """INSERT INTO rag_chunk_sets
        (chunk_set_id,document_id,recipe_id,tenant_id_hash,status,is_active,chunk_count)
        VALUES (:doc,:doc,:doc,:tenant,'INDEXED',1,1)""",
            b,
        )
        preview = store.preview()
        assert preview.ready_count == 1 and not preview.can_start
        # 旧版は未準備とも対象とも数えない（#7016）。正本だけが旧版の現行の文書は止める。
        superseded = uuid4().hex
        current = uuid4().hex
        for key, newer, canonical in (
            (superseded, doc, None),
            (uuid4().hex, doc, doc),
            (current, None, superseded),
        ):
            row = {"key": key, "tenant": tenant, "newer": newer, "canonical": canonical}
            _execute(
                conn,
                """INSERT INTO rag_documents (document_id,file_name,tenant_id_hash,status,
                    superseded_by_document_id,duplicate_of_document_id)
                VALUES (:key,:key,:tenant,'INDEXED',:newer,:canonical)""",
                row,
            )
            _execute(
                conn,
                """INSERT INTO rag_document_knowledge_bases
                (knowledge_base_id,document_id,tenant_id_hash) VALUES (:kb,:key,:tenant)""",
                {"kb": kb, "key": key, "tenant": tenant},
            )
            if key == superseded:
                # 解析済みの旧版にする。止まる理由を「正本が旧版」だけにする。
                _execute(
                    conn,
                    """INSERT INTO rag_document_recipes
                    (recipe_id,document_id,slot_no,status,tenant_id_hash)
                    VALUES (:key,:key,1,'INDEXED',:tenant)""",
                    {"key": key, "tenant": tenant},
                )
                _execute(
                    conn,
                    """INSERT INTO rag_chunk_sets (chunk_set_id,document_id,recipe_id,
                        tenant_id_hash,status,is_active,chunk_count)
                    VALUES (:key,:key,:key,:tenant,'INDEXED',1,1)""",
                    {"key": key, "tenant": tenant},
                )
            if newer:
                assert store.preview() == preview
        assert store.preview().blocked_document_ids == [current]
        _execute(
            conn,
            "DELETE FROM rag_document_knowledge_bases WHERE document_id=:key",
            {"key": current},
        )
        # 重複は、自前の索引があれば自分の原文、無ければ正本を使う（通常の検索と同じ。#7022）。
        own, reuse = uuid4().hex, uuid4().hex
        for key in (own, reuse):
            row = {"key": key, "tenant": tenant, "doc": doc}
            _execute(
                conn,
                """INSERT INTO rag_documents
                (document_id,file_name,tenant_id_hash,status,duplicate_of_document_id)
                VALUES (:key,:key,:tenant,'INDEXED',:doc)""",
                row,
            )
            _execute(
                conn,
                """INSERT INTO rag_document_knowledge_bases
                (knowledge_base_id,document_id,tenant_id_hash) VALUES (:other,:key,:tenant)""",
                {"other": other, "key": key, "tenant": tenant},
            )
        for statement in (
            """INSERT INTO rag_document_recipes
            (recipe_id,document_id,slot_no,status,tenant_id_hash)
            VALUES (:own,:own,1,'INDEXED',:tenant)""",
            """INSERT INTO rag_chunk_sets
            (chunk_set_id,document_id,recipe_id,tenant_id_hash,status,is_active,chunk_count)
            VALUES (:own,:own,:own,:tenant,'INDEXED',1,1)""",
        ):
            _execute(conn, statement, {"own": own, "tenant": tenant})
        used = _fetch_all(conn, _graph_manifest_sql(), _with_tenant_bind({"kb": other}))
        assert {row["member_id"]: row["chunk_set_id"] for row in used} == {own: own, reuse: doc}
        _check_read_sources(conn, other, own=own, reuse=reuse, canonical=doc, tenant=tenant)
        confirm = BuildConfirmation(
            request_key="a",
            manifest_digest=preview.manifest_digest,
            config_revision=1,
            generation=0,
        )
        with pytest.raises(BuildConflict):
            store.enqueue(confirm)
        for field, value in [
            ("generation", 1),
            ("manifest_digest", "b" * 64),
            ("config_revision", 2),
        ]:
            with pytest.raises(BuildConflict):
                store.enqueue(confirm.model_copy(update={field: value}), available=True)
        first = store.enqueue(confirm, available=True)
        job = first.build_id
        assert store.enqueue(confirm, available=True) == first
        with pytest.raises(BuildConflict):
            store.enqueue(confirm.model_copy(update={"generation": 1}), available=True)
        retry = confirm.model_copy(update={"request_key": "b"})
        with pytest.raises(BuildConflict) as busy:
            store.enqueue(retry, available=True)
        assert busy.value.reason == "BUSY"
        with pytest.raises(KeyError):
            GraphJobs(conn, other, write=True).cancel(job)
        assert GraphJobs(conn, other).history(10, 0).total == 0
        lease = store.claim(job, seconds=60)
        assert lease
        with pytest.raises(BuildConflict):
            store.claim(job, seconds=60)
        assert not store.heartbeat(job, "wrong", seconds=60)
        assert store.heartbeat(job, lease, seconds=60)
        assert store.cancel(job).state == "CANCELLING"
        assert not store.heartbeat(job, lease, seconds=60)
        assert store.finish(job, lease).state == "CANCELLED"
        assert store.cancel(job).state == "CANCELLED"
        job2 = store.enqueue(retry, available=True).build_id
        lease2 = store.claim(job2, seconds=60)
        assert lease2
        assert not store.expire(job2)
        _execute(
            conn,
            """UPDATE rag_kb_graph_builds SET lease_until=SYSTIMESTAMP-INTERVAL '1' SECOND
            WHERE knowledge_base_id=:kb AND build_id=:id""",
            {**b, "id": job2},
        )
        with pytest.raises(BuildConflict):
            store.finish(job2, lease2)
        assert not store.heartbeat(job2, lease2, seconds=60)
        assert store.expire(job2)
        assert store.get(job2).error_code == "LEASE_EXPIRED"
        assert not store.expire(job2)
        assert store.history(1, 1).total == 2
        third = store.enqueue(confirm.model_copy(update={"request_key": "c"}), available=True)
        assert store.cancel(third.build_id).state == "CANCELLED"
        fourth = store.enqueue(confirm.model_copy(update={"request_key": "d"}), available=True)
        key = fourth.build_id
        review_token = store.claim(key, seconds=60)
        assert review_token
        _execute(
            conn,
            """UPDATE rag_kb_graph_builds SET usage_json=JSON(
            '{"document_count":1,"policy_digest":"synthetic"}')
            WHERE knowledge_base_id=:kb AND build_id=:id""",
            {"kb": kb, "id": key},
        )
        before: list[dict[str, object]] = []
        store.preview(capture=before)
        assert before
        assert store.finish(key, review_token).state == "REVIEW"
        saved = _fetch_one(
            conn,
            """SELECT usage_json FROM rag_kb_graph_builds
            WHERE knowledge_base_id=:kb AND build_id=:id""",
            {"kb": kb, "id": key},
        )
        assert saved
        assert _json_loads(saved["usage_json"]) == {
            "document_count": 1,
            "policy_digest": "synthetic",
            "member_digests": member_digests(before),
        }
        # 公開できなかった構築は失敗で終わり、次の構築を受け付ける（#7174）。
        rejected = store.reject(key)
        assert (rejected.state, rejected.error_code) == ("FAILED", "PUBLISH_FAILED")
        with pytest.raises(BuildConflict):
            store.reject(key)
        assert not _fetch_one(
            conn, "SELECT 1 FROM rag_kb_graph_heads WHERE knowledge_base_id=:kb", b
        )
        fifth = store.enqueue(confirm.model_copy(update={"request_key": "e"}), available=True)
        _execute(conn, "UPDATE rag_chunk_sets SET is_active=0 WHERE chunk_set_id=:doc", b)
        assert store.claim(fifth.build_id, seconds=60) is None
        assert store.get(fifth.build_id).state == "STALE"
        _execute(conn, "UPDATE rag_chunk_sets SET is_active=1 WHERE chunk_set_id=:doc", b)
        hidden = store.enqueue(confirm.model_copy(update={"request_key": "hidden"}), available=True)
        restricted_actor = set_audit_request_context(
            AuditRequestContext(
                user_uuid="actor", tenant_id_hash=tenant, allowed_document_ids=frozenset()
            )
        )
        try:
            assert GraphJobs(conn, kb, write=True).claim(hidden.build_id, seconds=60) is None
            assert store.get(hidden.build_id).state == "STALE"
        finally:
            reset_audit_request_context(restricted_actor)
        sixth = store.enqueue(confirm.model_copy(update={"request_key": "f"}), available=True)
        final_token = store.claim(sixth.build_id, seconds=60)
        assert final_token
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_configs
        (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
        VALUES (:kb,2,:digest,JSON('{}'),'actor')""",
            b,
        )
        assert store.finish(sixth.build_id, final_token).state == "STALE"
        for restricted in [
            AuditRequestContext(user_uuid="actor", tenant_id_hash="f" * 64),
            AuditRequestContext(user_uuid="actor", allowed_knowledge_base_ids=frozenset({other})),
            AuditRequestContext(user_uuid="actor", allowed_document_ids=frozenset()),
        ]:
            denied = set_audit_request_context(restricted)
            try:
                with pytest.raises(KeyError):
                    GraphJobs(conn, kb).preview()
            finally:
                reset_audit_request_context(denied)
    finally:
        reset_audit_request_context(token)
        conn.rollback()


@pytest.mark.usefixtures("oracle_db")
async def test_build_lifecycle_on_oracle() -> None:
    await OracleClient()._run_transaction(_check)
