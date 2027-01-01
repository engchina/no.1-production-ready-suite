"""取り込みの投入と実行が重なっても、ほかの job の記録を壊さない（実 Oracle。#7605）。

解析サービスと embedding は決定論のスタブ。worker は ``_run_ingestion_job``
の直接の呼び出しで代える。
"""

from __future__ import annotations

import asyncio
import hashlib
import threading
import time
from collections.abc import Awaitable, Callable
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

    どちらが先に終わっても文書は消え、投入は登録できるか「無い」と断られるかのどちらかになる。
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
    assert isinstance(enqueued, IngestionJob | KeyError | HTTPException), repr(enqueued)
    if isinstance(enqueued, HTTPException):
        assert enqueued.status_code == 404
    assert await client.get_document(document_id) is None
