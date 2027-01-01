"""取り込みの投入と実行が重なっても、ほかの job の記録を壊さない（実 Oracle。#7605・#7606）。

解析サービスと embedding は決定論のスタブ。worker は ``_run_ingestion_job``
の直接の呼び出しで代える。
"""

from __future__ import annotations

import asyncio
import hashlib
import threading
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from io import BytesIO
from typing import Any
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pypdf import PdfReader
from rag_parser_core.result import ParserRegistryResult

from app.api.routes import documents as route
from app.clients import oracle as oracle_module
from app.clients.object_storage import ObjectStorageClient
from app.clients.oracle import OracleClient, delete_document_rows
from app.config import get_settings
from app.schemas.document import FileStatus, IngestionJob, IngestionJobPhase, IngestionJobStatus
from app.schemas.extraction import StructuredExtraction
from tests.fixtures.synthetic_pdf import text_pdf

PARSER = "app.clients.parser_service.ParserServiceClient.runner"
WAIT_SECONDS = 60


@pytest.fixture(autouse=True)
def _deterministic_ingestion(oracle_db: None, monkeypatch: pytest.MonkeyPatch) -> None:
    """段ごとの解析（10 ページずつ）を使い、重なりと関係の無い後処理と自動の実行を止める。"""

    async def noop(*_args: object, **_kwargs: object) -> None:
        return None

    monkeypatch.setattr(route, "refresh_document_section_map", noop)
    monkeypatch.setattr(route, "refresh_document_summary", noop)
    monkeypatch.setattr(route, "_dispatch_ingestion_job", lambda *_args, **_kwargs: None)
    settings = get_settings()
    monkeypatch.setattr(settings, "rag_vision_enabled", False)
    monkeypatch.setattr(settings, "rag_field_extraction_enabled", False)
    monkeypatch.setattr(settings, "rag_pdf_max_pages_per_segment", 10)
    monkeypatch.setattr(PARSER, lambda _self, *args, **kwargs: _parse(*args, **kwargs))


def _parse(backend: Any, source_bytes: bytes, *_args: object, **_kwargs: object) -> Any:
    text = "\n".join(page.extract_text() for page in PdfReader(BytesIO(source_bytes)).pages)
    return ParserRegistryResult(
        extraction=StructuredExtraction(raw_text=text, confidence=0.9),
        parser_backend=backend,
        parser_version="stub",
        template="docling_layout",
    )


async def _document(client: OracleClient) -> str:
    """25 ページ（3 段）の合成の PDF。"""
    data = text_pdf([f"page {page} {uuid4().hex}" for page in range(25)])
    path = await ObjectStorageClient().put(
        key=f"uploaded/{uuid4().hex}/synthetic.pdf", data=data, content_type="application/pdf"
    )
    document = await client.create_document(
        file_name="synthetic.pdf",
        object_storage_path=path,
        content_type="application/pdf",
        file_size_bytes=len(data),
        content_sha256=hashlib.sha256(data).hexdigest(),
    )
    return document.id


async def _enqueue(
    document_id: str, phase: IngestionJobPhase = IngestionJobPhase.PREPROCESS
) -> IngestionJob:
    return await route._enqueue_ingestion_job_for_document(document_id, force=True, phase=phase)


async def _drain(client: OracleClient, document_id: str) -> None:
    """待機中の job が無くなるまで順に実行する。"""
    while queued := await client.list_document_ingestion_jobs(
        document_id, status=IngestionJobStatus.QUEUED
    ):
        await route._run_ingestion_job(queued[0].id, lease_owner="worker")


async def _rows(client: OracleClient, sql: str, document_id: str) -> list[dict[str, object]]:
    return await client._fetch_all(sql, {"document_id": document_id})


async def _segments(client: OracleClient, document_id: str) -> list[tuple[str | None, str]]:
    return [
        (segment.recipe_id, segment.status)
        for segment in await client.list_ingestion_segments(document_id)
    ]


async def _outputs(client: OracleClient, document_id: str) -> dict[str, list[object]]:
    """前の結果（抽出・chunk_set・chunk）の ID。"""
    return {
        table: [
            row["id"]
            for row in await _rows(
                client,
                f"SELECT {column} AS id FROM {table} "
                f"WHERE document_id = :document_id ORDER BY {column}",
                document_id,
            )
        ]
        for table, column in (
            ("rag_document_extractions", "extraction_recipe_id"),
            ("rag_chunk_sets", "chunk_set_id"),
            ("rag_chunks", "chunk_id"),
        )
    }


async def _recipe_status(client: OracleClient, document_id: str) -> object:
    return (await client.ensure_default_document_recipe(document_id))["status"]


def _hold_after_check(monkeypatch: pytest.MonkeyPatch) -> tuple[asyncio.Event, asyncio.Event]:
    """``late`` の task が「処理中の job は無い」と確かめた直後に止まるようにする。"""
    checked, go = asyncio.Event(), asyncio.Event()
    original = route._raise_if_default_recipe_job_active

    async def check(oracle: OracleClient, document_id: str) -> None:
        await original(oracle, document_id)
        task = asyncio.current_task()
        if task is not None and task.get_name() == "late":
            checked.set()
            await go.wait()

    monkeypatch.setattr(route, "_raise_if_default_recipe_job_active", check)
    return checked, go


@pytest.mark.parametrize("served", [False, True])
@pytest.mark.parametrize("position", ["second_segment", "extracted", "before_chunk_save"])
async def test_refused_enqueue_leaves_the_running_job_untouched(
    monkeypatch: pytest.MonkeyPatch, position: str, served: bool
) -> None:
    """確かめた後に別の job が始まっていたら 409 にし、その job の記録を消さない。"""
    client = OracleClient()
    document_id = await _document(client)
    if served:
        await _enqueue(document_id)
        await _drain(client, document_id)
        assert await _recipe_status(client, document_id) == FileStatus.INDEXED.value
    checked, go = _hold_after_check(monkeypatch)
    late = asyncio.create_task(_enqueue(document_id), name="late")
    await asyncio.wait_for(checked.wait(), WAIT_SECONDS)
    await _enqueue(document_id)

    loop = asyncio.get_running_loop()
    reached, resume = asyncio.Event(), threading.Event()
    calls = 0

    def runner(_self: object, *args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        if position == "second_segment" and calls == 2:
            loop.call_soon_threadsafe(reached.set)
            assert resume.wait(WAIT_SECONDS)
        return _parse(*args, **kwargs)

    def held(original: Callable[..., Awaitable[Any]]) -> Callable[..., Awaitable[Any]]:
        async def call(*args: Any, **kwargs: Any) -> Any:
            if not reached.is_set():
                reached.set()
                assert await asyncio.to_thread(resume.wait, WAIT_SECONDS)
            return await original(*args, **kwargs)

        return call

    monkeypatch.setattr(PARSER, runner)
    if position == "extracted":
        monkeypatch.setattr(
            route,
            "_finish_ingestion_job_unless_cancelled",
            held(route._finish_ingestion_job_unless_cancelled),
        )
    if position == "before_chunk_save":
        monkeypatch.setattr(
            OracleClient, "save_chunk_preview", held(OracleClient.save_chunk_preview)
        )

    running = asyncio.create_task(_drain(client, document_id))
    try:
        await asyncio.wait_for(reached.wait(), WAIT_SECONDS)
        before = await _segments(client, document_id), await _outputs(client, document_id)
        assert len(before[0]) == 3
        go.set()
        with pytest.raises(HTTPException) as refused:
            await late
        assert refused.value.status_code == 409
        after = await _segments(client, document_id), await _outputs(client, document_id)
        assert after == before
    finally:
        go.set()
        resume.set()
        await running

    assert await _recipe_status(client, document_id) == FileStatus.INDEXED.value
    assert [status for _, status in await _segments(client, document_id)] == ["SUCCEEDED"] * 3
    jobs = await client.list_document_ingestion_jobs(document_id)
    assert {job.status for job in jobs} == {IngestionJobStatus.SUCCEEDED}


@pytest.mark.parametrize("phase", [IngestionJobPhase.CHUNK, IngestionJobPhase.INDEX])
async def test_refused_later_phase_enqueue_deletes_nothing(
    monkeypatch: pytest.MonkeyPatch, phase: IngestionJobPhase
) -> None:
    """Chunk 作成・索引の投入も、断られたら何も消さない。"""
    client = OracleClient()
    document_id = await _document(client)
    await _enqueue(document_id)
    await _drain(client, document_id)
    checked, go = _hold_after_check(monkeypatch)
    late = asyncio.create_task(_enqueue(document_id, phase), name="late")
    await asyncio.wait_for(checked.wait(), WAIT_SECONDS)
    await _enqueue(document_id, IngestionJobPhase.CHUNK)
    before = await _segments(client, document_id), await _outputs(client, document_id)
    go.set()
    with pytest.raises(HTTPException) as refused:
        await late
    assert refused.value.status_code == 409
    assert (await _segments(client, document_id), await _outputs(client, document_id)) == before


@pytest.mark.parametrize("settings_changed", [False, True])
async def test_reingest_keeps_previous_result_until_the_new_version_is_ready(
    settings_changed: bool,
) -> None:
    """重なりの無い再処理: 区間だけを消して解析をやり直し、前の結果は新しい結果ができたら片付ける。

    レシピの設定が変わると抽出の ID も変わる。前の抽出も、どこからも指されないまま残らない。
    """
    client = OracleClient()
    document_id = await _document(client)
    first = await _enqueue(document_id)
    await route._run_ingestion_job(first.id, lease_owner="worker")
    chunk = await client.list_document_ingestion_jobs(document_id, status=IngestionJobStatus.QUEUED)
    await client.transition_ingestion_job(
        chunk[0].id,
        from_statuses=(IngestionJobStatus.QUEUED,),
        to_status=IngestionJobStatus.CANCELLED,
    )
    before = await _outputs(client, document_id)
    assert before["rag_document_extractions"] and len(before["rag_chunk_sets"]) == 1

    if settings_changed:

        def bump(connection: Any) -> None:
            with connection.cursor() as cursor:
                cursor.execute(
                    "UPDATE rag_document_recipes SET config_revision = config_revision + 1 "
                    "WHERE document_id = :document_id",
                    {"document_id": document_id},
                )

        await client._run_transaction(bump)
    await _enqueue(document_id)
    assert await _segments(client, document_id) == []
    assert await _outputs(client, document_id) == before

    await _drain(client, document_id)
    after = await _outputs(client, document_id)
    assert await _recipe_status(client, document_id) == FileStatus.INDEXED.value
    assert len(after["rag_chunk_sets"]) == len(after["rag_document_extractions"]) == 1
    assert after["rag_chunk_sets"] != before["rag_chunk_sets"]
    changed = after["rag_document_extractions"] != before["rag_document_extractions"]
    assert changed is settings_changed


async def test_enqueue_keeps_the_outputs_of_another_recipe() -> None:
    """レシピ1 の投入は、処理の途中の別のレシピの区間・抽出・chunk を消さない。"""
    client = OracleClient()
    document_id = await _document(client)
    other = str((await client.create_document_recipe(document_id))["recipe_id"])
    job = await route._enqueue_ingestion_job_for_recipe(
        document_id, other, phase=IngestionJobPhase.PREPROCESS
    )
    await route._run_ingestion_job(job.id, lease_owner="worker")
    before = await _segments(client, document_id), await _outputs(client, document_id)
    assert before[0] == [(other, "SUCCEEDED")] * 3

    await _enqueue(document_id)
    assert (await _segments(client, document_id), await _outputs(client, document_id)) == before

    await _drain(client, document_id)
    recipes = await client.list_document_recipes(document_id)
    assert {str(recipe["status"]) for recipe in recipes} == {FileStatus.INDEXED.value}


async def test_simultaneous_enqueues_register_one_job() -> None:
    """待ちを入れずに同時に投入しても、登録できるのは 1 件だけで、ほかは 409 になる。"""
    client = OracleClient()
    document_id = await _document(client)
    results = await asyncio.gather(
        *(_enqueue(document_id) for _ in range(4)), return_exceptions=True
    )
    refused = [result for result in results if isinstance(result, HTTPException)]
    assert [result.status_code for result in refused] == [409] * 3
    assert len(await client.list_document_ingestion_jobs(document_id)) == 1


async def test_enqueue_and_document_deletion_recover_from_a_deadlock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """文書の削除（区間 → レシピ）と投入（レシピ → 区間）が互いに待っても、deadlock で失敗しない。

    どちらが先に終わっても文書は消え、投入は登録できるか 404 になるかのどちらかになる。
    """
    client = OracleClient()
    document_id = await _document(client)
    await _enqueue(document_id)
    await _drain(client, document_id)
    segments_deleted, enqueue_waiting = threading.Event(), threading.Event()
    deadlocks: list[str] = []
    original_execute = oracle_module._execute

    def execute(connection: Any, sql: str, *args: Any, **kwargs: Any) -> Any:
        clearing = "DELETE FROM rag_ingestion_segments" in sql and "recipe_id" in sql
        if clearing:
            enqueue_waiting.set()
        try:
            return original_execute(connection, sql, *args, **kwargs)
        except Exception as exc:
            if "ORA-00060" in str(exc):
                deadlocks.append("enqueue" if clearing else "delete")
            raise

    def delete(connection: Any) -> bool:
        original_execute(
            connection,
            "DELETE FROM rag_ingestion_segments WHERE document_id = :document_id",
            {"document_id": document_id},
        )
        segments_deleted.set()
        assert enqueue_waiting.wait(WAIT_SECONDS)
        # 投入の DELETE が行の lock の待ちに入るまでの間（印は実行の直前に付く）。
        time.sleep(1)
        return delete_document_rows(connection, document_id)

    monkeypatch.setattr(oracle_module, "_execute", execute)
    deleting = asyncio.create_task(client._run_transaction(delete, retry_deadlocks=True))
    assert await asyncio.to_thread(segments_deleted.wait, WAIT_SECONDS)
    enqueued = (await asyncio.gather(_enqueue(document_id), return_exceptions=True))[0]

    assert await deleting
    assert deadlocks
    assert isinstance(enqueued, IngestionJob | HTTPException), repr(enqueued)
    if isinstance(enqueued, HTTPException):
        assert enqueued.status_code == 404
    assert await client.get_document(document_id) is None


# --- 取り消し・lease の喪失の後に動き続ける旧い実行（#7606） ---


class _TwoRuns:
    """旧い実行を 1 段目の解析で止め、job を手放させてから新しい実行を始める。"""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, client: OracleClient) -> None:
        self.client = client
        self.old_parsing, self.new_parsing = asyncio.Event(), asyncio.Event()
        self.old_go, self.new_go = threading.Event(), threading.Event()
        self.parsed = 0
        # 新しい実行を止める解析の番号（1 段目は旧い実行。2〜4 が新しい実行の 1〜3 段目）。
        self.hold_new_at: int | None = None
        self.fail_new_at: int | None = None
        loop = asyncio.get_running_loop()

        def runner(_self: object, *args: Any, **kwargs: Any) -> Any:
            self.parsed += 1
            number = self.parsed
            if number == 1:
                loop.call_soon_threadsafe(self.old_parsing.set)
                assert self.old_go.wait(WAIT_SECONDS)
            if number == self.hold_new_at:
                loop.call_soon_threadsafe(self.new_parsing.set)
                assert self.new_go.wait(WAIT_SECONDS)
            if number == self.fail_new_at:
                raise RuntimeError("synthetic parser failure")
            return _parse(*args, **kwargs)

        monkeypatch.setattr(PARSER, runner)

    async def hand_over(self, document_id: str, how: str) -> tuple[asyncio.Task[None], str]:
        """旧い実行の task と、新しい実行が動かす job の ID を返す。"""
        job = await _enqueue(document_id)
        old = asyncio.create_task(
            route._run_ingestion_job(job.id, lease_owner="worker-old"), name="old"
        )
        await asyncio.wait_for(self.old_parsing.wait(), WAIT_SECONDS)
        if how == "cancelled":
            await _cancel(self.client, job.id)
            # 旧い worker の時計が進んでいても、前後を取り違えない。
            await _update_job(
                self.client, job.id, "started_at = SYSTIMESTAMP + INTERVAL '10' MINUTE"
            )
            return old, (await _enqueue(document_id)).id
        await _lose_lease(self.client, job.id)
        return old, job.id


async def _cancel(client: OracleClient, job_id: str) -> None:
    cancelled = await client.transition_ingestion_job(
        job_id,
        from_statuses=(IngestionJobStatus.QUEUED, IngestionJobStatus.RUNNING),
        to_status=IngestionJobStatus.CANCELLED,
    )
    assert cancelled is not None


async def _update_job(client: OracleClient, job_id: str, assignment: str) -> None:
    def update(connection: Any) -> None:
        with connection.cursor() as cursor:
            cursor.execute(
                f"UPDATE rag_ingestion_jobs SET {assignment} WHERE job_id = :job_id",
                {"job_id": job_id},
            )

    await client._run_transaction(update)


async def _lose_lease(client: OracleClient, job_id: str) -> None:
    """heartbeat を過去にし、別の worker の stale の回復で job を待機中へ戻す。"""

    await _update_job(client, job_id, "heartbeat_at = SYSTIMESTAMP - INTERVAL '1' HOUR")
    recovered = await client.recover_stale_ingestion_jobs(
        stale_before=datetime.now(UTC), limit=10, lease_ttl_seconds=60
    )
    assert [job.id for job in recovered] == [job_id]


@pytest.mark.parametrize("how", ["cancelled", "lease_lost"])
async def test_old_run_does_not_overwrite_the_running_job(
    monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    """新しい実行の途中で旧い実行が終わっても、区間とレシピの状態は変わらない。

    続けて新しい実行が失敗しても、終わっていた段は残り、再試行は残りの段だけを解析する。
    """
    client = OracleClient()
    document_id = await _document(client)
    runs = _TwoRuns(monkeypatch, client)
    runs.hold_new_at = runs.fail_new_at = 4
    old, job_id = await runs.hand_over(document_id, how)
    new = asyncio.create_task(route._run_ingestion_job(job_id, lease_owner="worker-new"))
    try:
        await asyncio.wait_for(runs.new_parsing.wait(), WAIT_SECONDS)
        before = await _segments(client, document_id), await _recipe_status(client, document_id)
        assert [status for _, status in before[0]] == ["SUCCEEDED", "SUCCEEDED", "RUNNING"]
        runs.old_go.set()
        await old
        after = await _segments(client, document_id), await _recipe_status(client, document_id)
        assert after == before
    finally:
        runs.old_go.set()
        runs.new_go.set()
        await asyncio.gather(old, new)

    assert await _recipe_status(client, document_id) == FileStatus.ERROR.value
    parsed = runs.parsed
    recipe_id = str((await client.ensure_default_document_recipe(document_id))["recipe_id"])
    await route._enqueue_ingestion_job_for_recipe(
        document_id, recipe_id, phase=IngestionJobPhase.PREPROCESS
    )
    await _drain(client, document_id)
    assert runs.parsed - parsed == 1
    assert await _recipe_status(client, document_id) == FileStatus.INDEXED.value


@pytest.mark.parametrize("how", ["cancelled", "lease_lost"])
async def test_old_run_does_not_undo_the_finished_job(
    monkeypatch: pytest.MonkeyPatch, how: str
) -> None:
    """新しい実行が抽出の確認待ちになった後に旧い実行が終わっても、確認から続けられる。"""
    monkeypatch.setattr(get_settings(), "rag_auto_chunk_after_extract_enabled", False)
    client = OracleClient()
    document_id = await _document(client)
    runs = _TwoRuns(monkeypatch, client)
    old, job_id = await runs.hand_over(document_id, how)
    try:
        await route._run_ingestion_job(job_id, lease_owner="worker-new")
        before = await _segments(client, document_id), await _recipe_status(client, document_id)
        assert before[1] == FileStatus.REVIEW.value
    finally:
        runs.old_go.set()
        await old
    after = await _segments(client, document_id), await _recipe_status(client, document_id)
    assert after == before


async def test_old_run_does_not_overwrite_a_job_requeued_by_shutdown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """新しい実行が worker の停止で待機中に戻った間も、終わった段を上書きしない。"""
    client = OracleClient()
    document_id = await _document(client)
    runs = _TwoRuns(monkeypatch, client)
    runs.hold_new_at = 4
    old, job_id = await runs.hand_over(document_id, "cancelled")
    new = asyncio.create_task(route._run_ingestion_job(job_id, lease_owner="worker-new"))
    try:
        await asyncio.wait_for(runs.new_parsing.wait(), WAIT_SECONDS)
        requeued = await client.requeue_leased_ingestion_jobs(lease_owner="worker-new")
        assert [(job.id, job.attempt_count) for job in requeued] == [(job_id, 0)]
        before = await _segments(client, document_id), await _recipe_status(client, document_id)
        runs.old_go.set()
        await old
        after = await _segments(client, document_id), await _recipe_status(client, document_id)
        assert after == before
    finally:
        runs.old_go.set()
        runs.new_go.set()
        await asyncio.gather(old, new)
    parsed = runs.parsed
    await _drain(client, document_id)
    assert runs.parsed - parsed == 1
    assert await _recipe_status(client, document_id) == FileStatus.INDEXED.value


async def test_old_run_does_not_reopen_a_job_failed_by_recovery(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """試行を使い切って回復が失敗にした後、旧い実行は「処理中」を書き戻さない。"""
    monkeypatch.setattr(get_settings(), "ingestion_job_max_attempts", 1)
    client = OracleClient()
    document_id = await _document(client)
    writing, write = asyncio.Event(), asyncio.Event()
    original = OracleClient.update_document_recipe_status

    async def update(self: OracleClient, **kwargs: Any) -> Any:
        if not writing.is_set():
            writing.set()
            await write.wait()
        return await original(self, **kwargs)

    monkeypatch.setattr(OracleClient, "update_document_recipe_status", update)
    job = await _enqueue(document_id)
    old = asyncio.create_task(route._run_ingestion_job(job.id, lease_owner="worker-old"))
    await asyncio.wait_for(writing.wait(), WAIT_SECONDS)
    before = await _recipe_status(client, document_id)
    await _lose_lease(client, job.id)
    write.set()
    await old
    failed = await client.get_ingestion_job(job.id)
    assert failed is not None and failed.status == IngestionJobStatus.FAILED
    assert await _recipe_status(client, document_id) == before


@pytest.mark.parametrize("position", ["start", "restore"])
async def test_old_run_checks_the_job_when_it_writes(
    monkeypatch: pytest.MonkeyPatch, position: str
) -> None:
    """旧い実行が確かめた後・レシピの状態を書く前に新しい実行が始まっても、上書きしない。"""
    client = OracleClient()
    document_id = await _document(client)
    runs = _TwoRuns(monkeypatch, client)
    runs.hold_new_at = 2 if position == "restore" else 1
    writing, write = asyncio.Event(), asyncio.Event()
    original = OracleClient.update_document_recipe_status

    async def update(self: OracleClient, **kwargs: Any) -> Any:
        task = asyncio.current_task()
        if (
            task is not None
            and task.get_name() == "old"
            and (position == "start" or runs.old_go.is_set())
            and not writing.is_set()
        ):
            writing.set()
            await write.wait()
        return await original(self, **kwargs)

    monkeypatch.setattr(OracleClient, "update_document_recipe_status", update)
    job = await _enqueue(document_id)
    old = asyncio.create_task(
        route._run_ingestion_job(job.id, lease_owner="worker-old"), name="old"
    )
    if position == "restore":
        await asyncio.wait_for(runs.old_parsing.wait(), WAIT_SECONDS)
        await _cancel(client, job.id)
    runs.old_go.set()
    await asyncio.wait_for(writing.wait(), WAIT_SECONDS)
    if position == "start":
        await _cancel(client, job.id)
    new_job = await _enqueue(document_id)
    new = asyncio.create_task(route._run_ingestion_job(new_job.id, lease_owner="worker-new"))
    try:
        await asyncio.wait_for(runs.new_parsing.wait(), WAIT_SECONDS)
        assert await _recipe_status(client, document_id) == FileStatus.INGESTING.value
        write.set()
        await old
        assert await _recipe_status(client, document_id) == FileStatus.INGESTING.value
    finally:
        write.set()
        runs.new_go.set()
        await asyncio.gather(old, new)
    await _drain(client, document_id)
    assert await _recipe_status(client, document_id) == FileStatus.INDEXED.value


@pytest.mark.parametrize("waiting", [None, "same_recipe", "startup_failed", "other_recipe"])
async def test_cancelled_run_restores_the_recipe_when_no_newer_run_started(
    monkeypatch: pytest.MonkeyPatch, waiting: str | None
) -> None:
    """後から始まった実行が無ければ、今までどおり旧い実行が状態を戻す。

    待機中のままの job（始まる前に取り消されると誰も状態を戻さない）・起動に失敗しただけの job・
    別のレシピの実行は、戻すのを妨げない。
    """
    client = OracleClient()
    document_id = await _document(client)
    runs = _TwoRuns(monkeypatch, client)
    job = await _enqueue(document_id)
    old = asyncio.create_task(
        route._run_ingestion_job(job.id, lease_owner="worker-old"), name="old"
    )
    await asyncio.wait_for(runs.old_parsing.wait(), WAIT_SECONDS)
    await _cancel(client, job.id)
    other: asyncio.Task[None] | None = None
    if waiting in {"same_recipe", "startup_failed"}:
        queued = await _enqueue(document_id)
        if waiting == "startup_failed":
            assert await client.record_ingestion_startup_failure(queued, expected_attempt_count=0)
    if waiting == "other_recipe":
        runs.hold_new_at = 2
        recipe_id = str((await client.create_document_recipe(document_id))["recipe_id"])
        queued = await route._enqueue_ingestion_job_for_recipe(
            document_id, recipe_id, phase=IngestionJobPhase.PREPROCESS
        )
        other = asyncio.create_task(route._run_ingestion_job(queued.id, lease_owner="worker-new"))
        await asyncio.wait_for(runs.new_parsing.wait(), WAIT_SECONDS)
    runs.old_go.set()
    await old
    assert await _recipe_status(client, document_id) == FileStatus.UPLOADED.value
    recipe = str((await client.ensure_default_document_recipe(document_id))["recipe_id"])
    statuses = {status for owner, status in await _segments(client, document_id) if owner == recipe}
    assert statuses <= {"CANCELLED", "SUCCEEDED"}
    runs.new_go.set()
    if other is not None:
        await other
