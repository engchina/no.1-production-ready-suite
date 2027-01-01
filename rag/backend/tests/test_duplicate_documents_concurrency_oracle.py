"""同じ内容の文書を同時に登録・取り込んでも、正本と索引は 1 件だけにする（実 Oracle。#7607）。

解析サービスと embedding は決定論のスタブ。worker は ``_run_ingestion_job``
の直接の呼び出しで代える。
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Awaitable, Callable
from io import BytesIO
from typing import Any
from uuid import uuid4

import pytest
from fastapi import UploadFile
from pypdf import PdfReader
from rag_parser_core.result import ParserRegistryResult
from starlette.datastructures import Headers

from app.api.routes import documents as route
from app.clients.object_storage import ObjectStorageClient
from app.clients.oracle import OracleClient, _execute
from app.config import get_settings
from app.rag.extracted_text_duplicate import extracted_text_sha256
from app.schemas.document import FileStatus, IngestionJobPhase, IngestionJobStatus, UploadResult
from app.schemas.extraction import StructuredExtraction
from tests.fixtures.synthetic_pdf import text_pdf

ROUNDS = 10


@pytest.fixture(autouse=True)
def _deterministic_ingestion(oracle_db: None, monkeypatch: pytest.MonkeyPatch) -> None:
    async def noop(*_args: object, **_kwargs: object) -> None:
        return None

    def parse(_self: object, backend: Any, source: bytes, *_args: object, **_kw: object) -> Any:
        text = "\n".join(page.extract_text() for page in PdfReader(BytesIO(source)).pages)
        return ParserRegistryResult(
            extraction=StructuredExtraction(raw_text=text, confidence=0.9),
            parser_backend=backend,
            parser_version="stub",
            template="docling_layout",
        )

    monkeypatch.setattr(route, "refresh_document_section_map", noop)
    monkeypatch.setattr(route, "refresh_document_summary", noop)
    monkeypatch.setattr(route, "_dispatch_ingestion_job", lambda *_args, **_kwargs: None)
    monkeypatch.setattr("app.clients.parser_service.ParserServiceClient.runner", parse)
    settings = get_settings()
    monkeypatch.setattr(settings, "rag_vision_enabled", False)
    monkeypatch.setattr(settings, "rag_field_extraction_enabled", False)


async def _upload(data: bytes, name: str, knowledge_base_id: str) -> UploadResult:
    file = UploadFile(BytesIO(data), filename=name, headers=Headers({"content-type": "text/plain"}))
    return await route._store_uploaded_document(file, [knowledge_base_id])


async def test_simultaneous_uploads_of_the_same_file_have_one_canonical() -> None:
    """保存と登録が重なっても正本は 1 件で、応答の重複の案内は登録した値と同じ。"""
    client = OracleClient()
    kb = await client.create_knowledge_base(name=f"same-upload-{uuid4().hex[:12]}")
    for _ in range(ROUNDS):
        data = f"合成の本文 {uuid4().hex}".encode()

        results = await asyncio.gather(
            *(_upload(data, f"synthetic-{index}.txt", kb.id) for index in range(3))
        )

        canonical = [result for result in results if result.duplicate_of_document_id is None]
        duplicates = [result for result in results if result.duplicate_of_document_id is not None]
        assert len(canonical) == 1
        assert {result.duplicate_of_document_id for result in duplicates} == {canonical[0].id}
        for result in results:
            assert result.source_profile is not None
            profile = result.source_profile
            assert profile.duplicate_of_document_id == result.duplicate_of_document_id
            assert ("duplicate_content" in profile.quality_warnings) == (result in duplicates)
            stored = await client.get_document(result.id)
            assert stored is not None
            assert stored.duplicate_of_document_id == result.duplicate_of_document_id
        # 1 つずつにするための行は残らない。
        assert await client.get_document(hashlib.sha256(data).hexdigest()) is None


async def _pdf_pair(client: OracleClient, knowledge_base_id: str) -> tuple[str, str]:
    """本文が同じでバイト列の違う PDF を 2 件。登録の順は 先 → 後。"""
    base = text_pdf([f"synthetic page {page} {uuid4().hex}" for page in range(2)])
    ids: list[str] = []
    for index, minutes_ago in enumerate((20, 10)):
        data = base + f"\n% variant {index}\n".encode()
        path = await ObjectStorageClient().put(
            key=f"uploaded/{uuid4().hex}/synthetic.pdf", data=data, content_type="application/pdf"
        )
        document = await client.create_document(
            file_name=f"synthetic-{index}.pdf",
            object_storage_path=path,
            content_type="application/pdf",
            file_size_bytes=len(data),
            content_sha256=hashlib.sha256(data).hexdigest(),
            knowledge_base_ids=[knowledge_base_id],
            detect_duplicate=True,
        )
        assert document.duplicate_of_document_id is None
        await _update(
            client,
            "UPDATE rag_documents"
            " SET uploaded_at = SYSTIMESTAMP - NUMTODSINTERVAL(:minutes_ago, 'MINUTE')"
            " WHERE document_id = :document_id",
            {"minutes_ago": minutes_ago, "document_id": document.id},
        )
        ids.append(document.id)
    return ids[0], ids[1]


async def _update(client: OracleClient, sql: str, binds: dict[str, object]) -> None:
    await client._run_transaction(lambda connection: _execute(connection, sql, binds))


async def _ingest(client: OracleClient, document_id: str) -> None:
    await route._enqueue_ingestion_job_for_document(
        document_id, force=True, phase=IngestionJobPhase.PREPROCESS
    )
    while queued := await client.list_document_ingestion_jobs(
        document_id, status=IngestionJobStatus.QUEUED
    ):
        await route._run_ingestion_job(queued[0].id, lease_owner=f"worker-{document_id}")


async def _indexed(client: OracleClient, document_id: str) -> bool:
    return any(
        recipe.get("active_chunk_set_id") is not None
        for recipe in await client.list_document_recipes(document_id)
    )


async def _assert_one_is_indexed(client: OracleClient, document_ids: tuple[str, str]) -> str:
    """索引は 1 件だけで、もう 1 件はその重複として SKIPPED。索引した文書を返す。"""
    indexed = [identity for identity in document_ids if await _indexed(client, identity)]
    assert len(indexed) == 1
    skipped = next(identity for identity in document_ids if identity not in indexed)
    detail = await client.get_document(skipped)
    assert detail is not None
    assert detail.duplicate_of_document_id == indexed[0]
    jobs = await client.list_document_ingestion_jobs(skipped)
    assert IngestionJobStatus.SKIPPED in {job.status for job in jobs}
    return indexed[0]


@pytest.mark.parametrize("first_to_finish", ["earlier", "later"])
async def test_same_text_is_indexed_once_whichever_finishes_first(first_to_finish: str) -> None:
    client = OracleClient()
    kb = await client.create_knowledge_base(name=f"same-text-{uuid4().hex[:12]}")
    pair = await _pdf_pair(client, kb.id)
    order = pair if first_to_finish == "earlier" else pair[::-1]

    for document_id in order:
        await _ingest(client, document_id)

    assert await _assert_one_is_indexed(client, pair) == order[0]


async def test_same_text_ingested_at_the_same_time_is_indexed_once() -> None:
    client = OracleClient()
    kb = await client.create_knowledge_base(name=f"same-text-{uuid4().hex[:12]}")
    for _ in range(ROUNDS):
        pair = await _pdf_pair(client, kb.id)

        await asyncio.gather(*(_ingest(client, document_id) for document_id in pair))

        await _assert_one_is_indexed(client, pair)


Prepare = Callable[[OracleClient, str, str], Awaitable[None]]


async def _stopped(client: OracleClient, _earlier: str, later: str, status: FileStatus) -> None:
    recipe = await client.ensure_default_document_recipe(later)
    await client.update_document_recipe_status(recipe_id=str(recipe["recipe_id"]), status=status)


async def _later_failed(client: OracleClient, earlier: str, later: str) -> None:
    await _stopped(client, earlier, later, FileStatus.ERROR)


async def _later_cancelled(client: OracleClient, earlier: str, later: str) -> None:
    await _stopped(client, earlier, later, FileStatus.UPLOADED)


async def _earlier_is_canonical(client: OracleClient, earlier: str, later: str) -> None:
    """先の文書は、既に別のアップロードの正本になっている。"""
    await _stopped(client, earlier, later, FileStatus.INGESTING)
    await client.create_document(
        file_name="synthetic-dependent.pdf",
        object_storage_path=f"local://same-text/{uuid4().hex}.pdf",
        content_type="application/pdf",
        duplicate_of_document_id=earlier,
    )


@pytest.mark.parametrize("prepare", [_later_failed, _later_cancelled, _earlier_is_canonical])
async def test_earlier_document_is_still_ingested(prepare: Prepare) -> None:
    """後の文書が索引まで進まない・先の文書に重複がぶら下がるときは、先の文書を取り込む。"""
    client = OracleClient()
    kb = await client.create_knowledge_base(name=f"same-text-{uuid4().hex[:12]}")
    earlier, later = await _pdf_pair(client, kb.id)
    text_hash = extracted_text_sha256(f"合成の本文 {uuid4().hex}")
    assert await client.record_extracted_text_hash(later, text_hash, judge_duplicate=True) is None
    await prepare(client, earlier, later)

    found = await client.record_extracted_text_hash(earlier, text_hash, judge_duplicate=True)

    assert found is None


@pytest.mark.parametrize("phase", [IngestionJobPhase.CHUNK, IngestionJobPhase.INDEX])
async def test_stopped_later_document_does_not_resume_beside_the_indexed_one(
    phase: IngestionJobPhase, monkeypatch: pytest.MonkeyPatch
) -> None:
    """索引で失敗した後の文書は、先の文書が索引された後に続きから再実行しても索引しない。"""
    client = OracleClient()
    kb = await client.create_knowledge_base(name=f"same-text-{uuid4().hex[:12]}")
    earlier, later = await _pdf_pair(client, kb.id)

    async def fail(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("合成の索引の失敗")

    with monkeypatch.context() as patch:
        patch.setattr(route.IngestionPipeline, "index_chunked", fail)
        await _ingest(client, later)
    recipe = await client.ensure_default_document_recipe(later)
    assert recipe["status"] == FileStatus.ERROR.value
    await _ingest(client, earlier)
    assert await _indexed(client, earlier)

    job = await route._enqueue_ingestion_job_for_recipe(
        later, str(recipe["recipe_id"]), phase=phase
    )
    await route._run_ingestion_job(job.id, lease_owner="worker-resume")

    assert await _assert_one_is_indexed(client, (earlier, later)) == earlier
