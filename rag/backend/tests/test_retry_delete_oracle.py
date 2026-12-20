"""再取込の実行権を取り直した直後の取消・削除と、遅れて届く更新を独立した接続で検査する。"""

import asyncio
import socket
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import uvicorn
from fastapi import Depends, FastAPI, Request

from app.api.routes import documents
from app.clients.document_cleanup_store import DocumentCleanupStore, DocumentCleanupTargets
from app.clients.object_storage import ObjectStorageClient, PrefixDeleteResult
from app.clients.oracle import IngestionJobFence, OracleClient, RecipeActivationFencedError
from app.config import get_settings
from app.rag.ingestion import document_artifact_prefixes
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.document import IngestionJob, IngestionJobProgress, IngestionJobStatus
from tests.test_ingestion_attempt_fence_oracle import _running_job_reclaimed_by_same_worker
from tests.test_reingest_keeps_served_output_oracle import _chunk_set


@dataclass
class Retry:
    http: httpx.AsyncClient
    doc: str
    uri: str
    recipe: str
    old: str
    new: str
    original: str
    candidate: str
    stale: IngestionJobFence
    current: IngestionJobFence

    async def publish(self, fence: IngestionJobFence) -> None:
        await OracleClient().activate_recipe_chunk_set(
            recipe_id=self.recipe,
            chunk_set_id=self.new,
            expected_base_chunk_set_id=self.old,
            extraction_recipe_id="ex_" + self.new,
            job_fence=fence,
        )

    async def cancel(self, status: int = 200) -> None:
        reply = await self.http.post(f"ingestion-jobs/{self.current.job_id}/cancel")
        assert reply.status_code == status, reply.text[:200]
        if status == 200:
            assert reply.json()["data"]["status"] == "CANCELLED"

    async def delete(self, status: int = 200, *, peer: bool = False) -> httpx.Response:
        reply = await self.http.delete(self.doc, headers={"actor": "peer"} if peer else None)
        assert reply.status_code == status, reply.text[:200]
        return reply

    async def verify_absent(self) -> None:
        reader = OracleClient()
        assert await reader.get_document(self.doc) is None
        assert await reader.get_ingestion_job(self.current.job_id) is None
        for version, chunk in ((self.old, self.original), (self.new, self.candidate)):
            assert await reader.get_chunk_set(version) is None
            assert await reader.retrievable_chunk(self.doc, chunk) is None
            assert await reader.readable_version_chunk(self.doc, chunk) is None


@pytest.fixture
async def retry(
    oracle_db: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[Retry]:
    settings = get_settings()
    monkeypatch.setattr(settings, "upload_storage_backend", "local")
    monkeypatch.setattr(settings, "local_storage_dir", str(tmp_path))
    uri = await ObjectStorageClient().put(
        "uploaded/" + uuid4().hex + ".txt", b"synthetic", "text/plain"
    )
    db = OracleClient()
    doc = await db.create_document(
        file_name="合成資料.txt", object_storage_path=uri, content_type="text/plain"
    )
    recipe = str((await db.ensure_default_document_recipe(doc.id))["recipe_id"])
    old, new = uuid4().hex, uuid4().hex
    await _chunk_set(db, doc.id, recipe, old, "ex_" + old)
    await db.activate_recipe_chunk_set(
        recipe_id=recipe,
        chunk_set_id=old,
        expected_base_chunk_set_id=None,
        extraction_recipe_id="ex_" + old,
    )
    [original] = await db.list_chunk_set_chunks(old)
    await _chunk_set(db, doc.id, recipe, new, "ex_" + new)
    [candidate] = await db.list_chunk_set_chunks(new)
    stale, current = await _running_job_reclaimed_by_same_worker(db, doc.id, uuid4().hex)
    owner = replace(
        current_audit_request_context(),
        user_id_hash=uuid4().hex + uuid4().hex,
        all_users_visible=False,
        allowed_document_ids=frozenset({doc.id}),
    )
    peer = replace(owner, user_id_hash=uuid4().hex + uuid4().hex, allowed_document_ids=frozenset())

    async def actor(request: Request) -> AsyncIterator[None]:
        token = set_audit_request_context(peer if request.headers.get("actor") == "peer" else owner)
        try:
            yield
        finally:
            reset_audit_request_context(token)

    app = FastAPI(dependencies=[Depends(actor)])
    app.post("/api/documents/ingestion-jobs/{job_id}/cancel")(documents.cancel_ingestion_job)
    app.delete("/api/documents/{document_id}")(documents.delete_document)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(
            uvicorn.Config(app, log_config=None, ws="none", lifespan="off", access_log=False)
        )
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    if task.done():
                        await task
                        pytest.fail("サーバーが起動しません")
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(
                base_url=f"http://127.0.0.1:{sock.getsockname()[1]}/api/documents/",
                timeout=30,
                trust_env=False,
            ) as client:
                yield Retry(
                    client,
                    doc.id,
                    uri,
                    recipe,
                    old,
                    new,
                    original.chunk_id,
                    candidate.chunk_id,
                    stale,
                    current,
                )
        finally:
            server.should_exit = True
            await task
            await db.transition_ingestion_job(
                current.job_id,
                from_statuses=(IngestionJobStatus.RUNNING,),
                to_status=IngestionJobStatus.CANCELLED,
            )
            store = DocumentCleanupStore(db)
            remaining = await store.find_for_document(doc.id)
            if remaining:
                await store.save_progress(
                    remaining.cleanup_id, DocumentCleanupTargets(), error_type=None
                )


async def test_deleted_document_never_returns_after_late_publication(retry: Retry) -> None:
    ready = asyncio.Event()
    resume = asyncio.Event()

    async def worker() -> None:
        ready.set()
        await resume.wait()
        with pytest.raises(KeyError, match="レシピ"):
            await retry.publish(retry.current)

    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(worker())
        await ready.wait()
        try:
            await retry.cancel()
            await retry.delete()
        finally:
            resume.set()
    await retry.verify_absent()
    with pytest.raises(FileNotFoundError):
        await ObjectStorageClient().get(retry.uri)


async def _transition(retry: Retry, status: IngestionJobStatus) -> bool:
    result = await OracleClient().transition_ingestion_job(
        retry.current.job_id,
        from_statuses=[IngestionJobStatus.RUNNING],
        to_status=status,
        fence=retry.current,
        finished_at=datetime.now(UTC) if status != IngestionJobStatus.QUEUED else None,
    )
    return result is not None


async def test_running_retry_blocks_delete_without_disturbing_publish(retry: Retry) -> None:
    await retry.delete(409)
    reader = OracleClient()
    assert await DocumentCleanupStore(reader).find_for_document(retry.doc) is None
    assert await reader.retrievable_chunk(retry.doc, retry.original) is not None
    assert await ObjectStorageClient().get(retry.uri) == b"synthetic"
    with pytest.raises(RecipeActivationFencedError):
        await retry.publish(retry.stale)
    await retry.publish(retry.current)
    assert await _transition(retry, IngestionJobStatus.SUCCEEDED)
    assert await reader.retrievable_chunk(retry.doc, retry.candidate) is not None
    await retry.cancel(409)


async def test_cancelled_retry_preserves_serving_version_before_delete(retry: Retry) -> None:
    await retry.cancel()
    with pytest.raises(RecipeActivationFencedError):
        await retry.publish(retry.current)
    reader = OracleClient()
    assert await reader.retrievable_chunk(retry.doc, retry.original)
    assert not await reader.retrievable_chunk(retry.doc, retry.candidate)
    [published] = await reader.list_recipe_version_log(retry.doc, retry.recipe)
    assert published["chunk_set_id"] == retry.old
    assert not await _transition(retry, IngestionJobStatus.SUCCEEDED)
    await retry.delete()


async def test_queued_retry_can_be_removed_before_another_claim(retry: Retry) -> None:
    assert await _transition(retry, IngestionJobStatus.QUEUED)
    await retry.delete()
    assert not await OracleClient().claim_ingestion_job(
        retry.current.job_id, started_at=datetime.now(UTC), lease_owner=uuid4().hex
    )
    await retry.verify_absent()


async def test_reclaim_after_http_precheck_still_blocks_transaction(
    retry: Retry, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert await _transition(retry, IngestionJobStatus.QUEUED)
    check = documents._list_delete_blocking_ingestion_jobs
    reader = OracleClient()

    async def reclaim(client: OracleClient, document_id: str) -> list[IngestionJob]:
        before = await check(client, document_id)
        assert before == []
        taken = await reader.claim_ingestion_job(
            retry.current.job_id, started_at=datetime.now(UTC), lease_owner=uuid4().hex
        )
        assert taken and taken.attempt_count == retry.current.attempt_count + 1
        return before

    with monkeypatch.context() as patch:
        patch.setattr(documents, "_list_delete_blocking_ingestion_jobs", reclaim)
        await retry.delete(409)
    assert await reader.retrievable_chunk(retry.doc, retry.original)
    assert not await DocumentCleanupStore(reader).find_for_document(retry.doc)
    await retry.cancel()
    await retry.delete()


async def test_published_candidate_removed_even_if_job_was_not_finalized(retry: Retry) -> None:
    await retry.publish(retry.current)
    assert await OracleClient().retrievable_chunk(retry.doc, retry.candidate)
    await retry.cancel()
    await retry.delete()
    assert not await _transition(retry, IngestionJobStatus.FAILED)
    await retry.verify_absent()


async def test_delayed_progress_and_heartbeat_cannot_restart_deleted_retry(retry: Retry) -> None:
    worker = OracleClient()
    progress = IngestionJobProgress(stage="parse", updated_at=datetime.now(UTC))
    assert await worker.update_ingestion_job_progress(
        retry.current.job_id, progress, fence=retry.current
    )
    await retry.cancel()
    await retry.delete()
    assert not await worker.update_ingestion_job_progress(
        retry.current.job_id, progress, fence=retry.current
    )
    assert retry.current.lease_owner
    assert not await worker.heartbeat_ingestion_jobs(lease_owner=retry.current.lease_owner)
    assert not await _transition(retry, IngestionJobStatus.QUEUED)
    await retry.cancel(404)


async def test_unrelated_user_cannot_cancel_or_delete(retry: Retry) -> None:
    reply = await retry.http.post(
        f"ingestion-jobs/{retry.current.job_id}/cancel", headers={"actor": "peer"}
    )
    assert reply.status_code == 404
    denied = await retry.delete(404, peer=True)
    assert retry.uri not in denied.text and retry.doc not in reply.text
    await retry.publish(retry.current)
    assert await _transition(retry, IngestionJobStatus.SUCCEEDED)


async def test_concurrent_delete_creates_single_cleanup_task(retry: Retry) -> None:
    await retry.cancel()

    async def remove() -> str | None:
        task = await DocumentCleanupStore(OracleClient()).delete_document_with_cleanup(
            retry.doc, "合成資料.txt", DocumentCleanupTargets(source_uri=retry.uri)
        )
        return task.cleanup_id if task else None

    tasks = await asyncio.gather(remove(), remove())
    [winner] = [item for item in tasks if item]
    store = DocumentCleanupStore(OracleClient())
    saved = await store.find_for_document(retry.doc)
    assert saved and saved.cleanup_id == winner
    await store.save_progress(winner, DocumentCleanupTargets(), error_type=None)
    assert not await store.find_for_document(retry.doc)
    await retry.verify_absent()


async def _cleanup_deferred(retry: Retry, monkeypatch: pytest.MonkeyPatch) -> str:
    async def fail(self: ObjectStorageClient, key: str) -> bool:
        assert key == retry.uri
        raise OSError("原本の一時的な削除失敗")

    await retry.cancel()
    with monkeypatch.context() as patch:
        patch.setattr(ObjectStorageClient, "delete", fail)
        response = await retry.delete()
    assert response.json()["warning_messages"]
    await retry.verify_absent()
    saved = await DocumentCleanupStore(OracleClient()).find_for_document(retry.doc)
    assert saved and saved.targets == DocumentCleanupTargets(source_uri=retry.uri)
    assert saved.attempt_count == 1
    return saved.cleanup_id


async def test_failed_source_cleanup_retries_only_pending_work(
    retry: Retry, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _cleanup_deferred(retry, monkeypatch)
    assert await ObjectStorageClient().get(retry.uri)
    response = await retry.delete()
    assert response.json()["data"]["object_deleted"]
    assert not await DocumentCleanupStore(OracleClient()).find_for_document(retry.doc)
    await retry.delete(404)


async def test_unrelated_reader_cannot_retry_or_inspect_cleanup(
    retry: Retry, monkeypatch: pytest.MonkeyPatch
) -> None:
    cleanup = await _cleanup_deferred(retry, monkeypatch)
    reply = await retry.delete(404, peer=True)
    assert (
        cleanup not in reply.text and retry.uri not in reply.text and "合成資料" not in reply.text
    )
    row = await DocumentCleanupStore(OracleClient()).find_for_document(retry.doc)
    assert row and row.attempt_count == 1
    assert await ObjectStorageClient().get(retry.uri)
    await retry.delete()


async def test_reused_source_is_protected_when_cleanup_retries(
    retry: Retry, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _cleanup_deferred(retry, monkeypatch)
    other = await OracleClient().create_document(
        file_name="再登録.txt", object_storage_path=retry.uri, content_type="text/plain"
    )
    response = await retry.delete()
    assert not response.json()["data"]["object_deleted"]
    assert await OracleClient().get_document(other.id)
    assert await ObjectStorageClient().get(retry.uri) == b"synthetic"
    assert not await DocumentCleanupStore(OracleClient()).find_for_document(retry.doc)


async def test_retry_cleanup_only_revisits_failed_artifact_prefix(
    retry: Retry, monkeypatch: pytest.MonkeyPatch
) -> None:
    prefix = document_artifact_prefixes(get_settings(), retry.doc)[0]
    storage = ObjectStorageClient()
    artifact = await storage.put(prefix + "segment.txt", b"content", "text/plain")
    original = ObjectStorageClient.delete_prefix

    async def partial(
        self: ObjectStorageClient, key: str, *, include_oci: bool = False
    ) -> PrefixDeleteResult:
        if key == prefix:
            return PrefixDeleteResult(deleted=0, failed=1)
        return await original(self, key, include_oci=include_oci)

    await retry.cancel()
    with monkeypatch.context() as patch:
        patch.setattr(ObjectStorageClient, "delete_prefix", partial)
        result = await retry.delete()
    assert result.json()["data"]["artifact_delete_failed_count"] == 1
    saved = await DocumentCleanupStore(OracleClient()).find_for_document(retry.doc)
    assert saved and saved.targets == DocumentCleanupTargets(prefixes=(prefix,))
    assert await storage.get(artifact) == b"content"
    with pytest.raises(FileNotFoundError):
        await storage.get(retry.uri)
    again = await retry.delete()
    assert again.json()["data"]["artifact_deleted_count"] == 1
    with pytest.raises(FileNotFoundError):
        await storage.get(artifact)


async def test_missing_source_does_not_schedule_endless_cleanup(retry: Retry) -> None:
    await retry.cancel()
    assert await ObjectStorageClient().delete(retry.uri)
    result = await retry.delete()
    assert not result.json()["data"]["object_deleted"]
    assert result.json()["warning_messages"]
    assert not await DocumentCleanupStore(OracleClient()).find_for_document(retry.doc)
    await retry.delete(404)


async def test_new_document_with_same_file_name_keeps_its_source(retry: Retry) -> None:
    storage = ObjectStorageClient()
    new_uri = await storage.put("uploaded/" + uuid4().hex + ".txt", b"separate", "text/plain")
    other = await OracleClient().create_document(
        file_name="合成資料.txt", object_storage_path=new_uri, content_type="text/plain"
    )
    await retry.cancel()
    await retry.delete()
    with pytest.raises(KeyError, match="レシピ"):
        await retry.publish(retry.stale)
    assert await OracleClient().get_document(other.id)
    assert await storage.get(new_uri) == b"separate"
    await retry.verify_absent()
