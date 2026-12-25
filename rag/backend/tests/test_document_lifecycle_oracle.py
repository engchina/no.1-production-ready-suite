"""実 Oracle の文書の変更を、Wiki と Graph が読み直す境界で検査する。"""

import asyncio
from dataclasses import replace
from uuid import uuid4

import pytest

from app.clients.graph_build_inputs import load_graph_inputs
from app.clients.graph_config_store import GraphConfigStore
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.oracle import OracleClient, OracleConnectionProtocol
from app.clients.wiki_graph_store import WikiGraphStore
from app.clients.wiki_store import WikiStore
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.graph_config import GraphConfigUpdate
from app.schemas.graph_jobs import BuildConfirmation
from app.security.permissions import GRAPH_EDIT
from tests.support import test_audit_request_context as audit_context
from tests.test_document_summary_oracle import _indexed_document
from tests.test_rag_flow import NO_TENANT_HEADERS, _ingest_document, client
from tests.test_wiki_graph_store_oracle import _publish

pytestmark = pytest.mark.usefixtures("oracle_db")


def test_reingestion_invalidates_wiki_and_deletion_removes_rebuilt_pages() -> None:
    db = OracleClient()
    wiki = WikiStore(db)
    graph = WikiGraphStore(db)
    token = uuid4().hex
    with audit_context():
        kb = asyncio.run(db.create_knowledge_base(name=token))
        upload = client.post(
            "/api/documents/upload",
            headers=NO_TENANT_HEADERS,
            data={"knowledge_base_ids": kb.id},
            files={
                "file": (f"{token}.txt", f"合成文書 {token} の本文です。".encode(), "text/plain")
            },
        )
        assert upload.status_code == 200, upload.text
        did = upload.json()["data"]["id"]
        assert (
            _ingest_document(did, headers=NO_TENANT_HEADERS).json()["data"]["status"] == "INDEXED"
        )
        old, _ = asyncio.run(_publish(wiki, did, "初回の案内"))
        filters = {"knowledge_base_id": kb.id}
        scope = asyncio.run(wiki.resolve(filters))
        assert asyncio.run(wiki.pages(scope))
        assert asyncio.run(graph.document_count(kb.id)) == {"total": 1}

        assert (
            _ingest_document(did, force=True, headers=NO_TENANT_HEADERS).json()["data"]["status"]
            == "INDEXED"
        )
        assert not asyncio.run(wiki.pages(scope))
        assert asyncio.run(graph.document_count(kb.id)) == {"total": 0}
        # 原文を更新しても「要更新」のままで、ボタンで待機へ戻してから作り直す（#7162）。
        assert asyncio.run(wiki.status_counts(filters)) == {"STALE": 1}
        assert asyncio.run(wiki.queue_build(kb.id)) == 1
        new, _ = asyncio.run(_publish(wiki, did, "更新後の案内"))
        assert new.source_fingerprint != old.source_fingerprint
        current = asyncio.run(wiki.resolve(filters))
        assert {p.navigation.context for p in asyncio.run(wiki.pages(current))} == {"更新後の案内"}
        assert asyncio.run(graph.document_count(kb.id)) == {"total": 1}

        assert client.delete(f"/api/documents/{did}", headers=NO_TENANT_HEADERS).status_code == 200
        assert client.get(f"/api/documents/{did}", headers=NO_TENANT_HEADERS).status_code == 404
        assert not asyncio.run(wiki.pages(current))
        assert asyncio.run(graph.document_count(kb.id)) == {"total": 0}


async def test_graph_worker_rechecks_document_access_and_manifest_after_claim() -> None:
    db = OracleClient()
    token = uuid4().hex
    actor = replace(
        current_audit_request_context(), user_uuid=token, graph_actions=frozenset({GRAPH_EDIT})
    )
    context = set_audit_request_context(actor)
    try:
        kb = await db.create_knowledge_base(name=token)
        did, _, version = await _indexed_document(db, knowledge_base_id=kb.id, token=token)
        configs = GraphConfigStore(db)
        initial = await configs.get(kb.id)
        assert initial
        assert await configs.save(
            kb.id,
            GraphConfigUpdate(
                config=initial.config,
                display=initial.display,
                expected_revision=0,
                expected_display_revision=0,
            ),
        )

        def claim(conn: OracleConnectionProtocol) -> tuple[str, str]:
            jobs = GraphJobs(conn, kb.id, write=True)
            preview = jobs.preview(available=True)
            assert preview.can_start
            request = BuildConfirmation(
                request_key=uuid4().hex,
                manifest_digest=preview.manifest_digest,
                config_revision=preview.config_revision,
                generation=preview.generation,
            )
            job = jobs.enqueue(request, available=True)
            lease = jobs.claim(job.build_id, seconds=300)
            assert lease
            return job.build_id, lease

        build, lease = await db._run_transaction(claim)

        def read(conn: OracleConnectionProtocol) -> dict[tuple[str, str], int]:
            return load_graph_inputs(
                conn, knowledge_base_id=kb.id, build_id=build, lease_token=lease
            ).versions

        assert await db._run_transaction(read) == {(did, version): 3}
        restricted = set_audit_request_context(replace(actor, allowed_document_ids=frozenset()))
        try:
            with pytest.raises(KeyError):
                await db._run_transaction(read)
        finally:
            reset_audit_request_context(restricted)

        other, _, second = await _indexed_document(db, knowledge_base_id=kb.id, token=uuid4().hex)
        with pytest.raises(BuildConflict):
            await db._run_transaction(read)
        finished = await db._run_transaction(
            lambda conn: GraphJobs(conn, kb.id, write=True).finish(build, lease)
        )
        assert finished.state == "STALE"
        build, lease = await db._run_transaction(claim)
        assert await db._run_transaction(read) == {(did, version): 3, (other, second): 3}
        await db._run_transaction(lambda conn: GraphJobs(conn, kb.id, write=True).cancel(build))
        await db._run_transaction(
            lambda conn: GraphJobs(conn, kb.id, write=True).finish(build, lease)
        )
    finally:
        reset_audit_request_context(context)
