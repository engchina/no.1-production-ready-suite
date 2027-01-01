"""同じ内容の文書を同時に登録・取り込んでも、正本と索引は 1 件だけにする（実 Oracle。#7607）。

解析サービスと embedding は決定論のスタブ。worker は ``_run_ingestion_job``
の直接の呼び出しで代える。
"""

from __future__ import annotations

import asyncio
import hashlib
import threading
from io import BytesIO
from typing import Any
from uuid import uuid4

import pytest
from fastapi import UploadFile
from pypdf import PdfReader
from rag_parser_core.result import ParserRegistryResult
from starlette.datastructures import Headers

from app.api.routes import documents as route
from app.clients import oracle as oracle_module
from app.clients.object_storage import ObjectStorageClient
from app.clients.oracle import OracleClient, _execute
from app.config import get_settings
from app.rag.extracted_text_duplicate import extracted_text_sha256
from app.rag.ingestion import IngestionCancelledError, IngestionPipeline
from app.schemas.document import IngestionJobPhase, IngestionJobStatus, UploadResult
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


@pytest.mark.parametrize("phase", [IngestionJobPhase.CHUNK, IngestionJobPhase.INDEX])
@pytest.mark.parametrize("stopped_by", ["failure", "cancel"])
async def test_stopped_later_document_does_not_resume_beside_the_indexed_one(
    stopped_by: str, phase: IngestionJobPhase, monkeypatch: pytest.MonkeyPatch
) -> None:
    """後の文書が索引の前に止まったら先の文書を索引し、後の文書を続きから再実行しても増やさない。"""
    client = OracleClient()
    kb = await client.create_knowledge_base(name=f"same-text-{uuid4().hex[:12]}")
    earlier, later = await _pdf_pair(client, kb.id)

    async def stop(*_args: object, **_kwargs: object) -> None:
        if stopped_by == "failure":
            raise RuntimeError("合成の索引の失敗")
        running = await client.list_document_ingestion_jobs(
            later, status=IngestionJobStatus.RUNNING
        )
        await client.transition_ingestion_job(
            running[0].id,
            from_statuses=(IngestionJobStatus.RUNNING,),
            to_status=IngestionJobStatus.CANCELLED,
        )
        raise IngestionCancelledError("合成の取り消し")

    with monkeypatch.context() as patch:
        patch.setattr(IngestionPipeline, "index_chunked", stop)
        await _ingest(client, later)
    recipe = await client.ensure_default_document_recipe(later)
    # 取り消しは、分割の前の状態（確認待ち）へ戻る。
    assert recipe["status"] == ("ERROR" if stopped_by == "failure" else "REVIEW")
    await _ingest(client, earlier)
    assert await _indexed(client, earlier)

    job = await route._enqueue_ingestion_job_for_recipe(
        later, str(recipe["recipe_id"]), phase=phase
    )
    await route._run_ingestion_job(job.id, lease_owner="worker-resume")

    assert await _assert_one_is_indexed(client, (earlier, later)) == earlier


@pytest.mark.parametrize("target", ["earlier", "later"])
async def test_duplicates_follow_when_their_canonical_becomes_a_duplicate(target: str) -> None:
    """正本が別の文書の重複になったら、ぶら下がる重複も付け替える（検索は 1 段しか辿らない）。"""
    client = OracleClient()
    suffix = uuid4().hex[:12]
    kb = await client.create_knowledge_base(name=f"same-text-{suffix}")
    other_kb = await client.create_knowledge_base(name=f"same-text-other-{suffix}")
    pair = await _pdf_pair(client, kb.id)
    demoted, canonical = pair if target == "earlier" else pair[::-1]
    detail = await client.get_document(demoted)
    assert detail is not None

    async def upload_again() -> str | None:
        document = await client.create_document(
            file_name="synthetic-again.pdf",
            object_storage_path=f"local://same-text/{uuid4().hex}.pdf",
            content_type="application/pdf",
            content_sha256=detail.content_sha256,
            knowledge_base_ids=[other_kb.id],
            detect_duplicate=True,
        )
        again.append(document.id)
        return document.duplicate_of_document_id

    again: list[str] = []
    assert await upload_again() == demoted
    text_hash = extracted_text_sha256(f"合成の本文 {uuid4().hex}")
    assert (
        await client.record_extracted_text_hash(canonical, text_hash, judge_duplicate=True) is None
    )
    job = await route._enqueue_ingestion_job_for_document(
        canonical, force=True, phase=IngestionJobPhase.PREPROCESS
    )
    set_status = "UPDATE rag_ingestion_jobs SET status = :status WHERE job_id = :job_id"
    await _update(client, set_status, {"status": "RUNNING", "job_id": job.id})

    judged = await client.record_extracted_text_hash(demoted, text_hash, judge_duplicate=True)
    await _update(client, set_status, {"status": "CANCELLED", "job_id": job.id})

    assert judged == canonical
    followed = await client.get_document(again[0])
    assert followed is not None
    assert followed.duplicate_of_document_id == canonical
    # その後に同じファイルを登録しても、重複ではなく正本を指す。
    assert await upload_again() == canonical


@pytest.mark.parametrize("same_file_as", ["canonical", "its_duplicate"])
async def test_upload_in_progress_follows_when_its_canonical_becomes_a_duplicate(
    same_file_as: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """正本を選んで登録する途中に、その正本が別の文書の重複になっても、参照は 1 段のまま。"""
    client = OracleClient()
    suffix = uuid4().hex[:12]
    kb = await client.create_knowledge_base(name=f"same-text-{suffix}")
    other_kb = await client.create_knowledge_base(name=f"same-text-other-{suffix}")
    first, demoted = await _pdf_pair(client, kb.id)
    duplicate_sha256 = hashlib.sha256(uuid4().bytes).hexdigest()
    duplicate = await client.create_document(
        file_name="synthetic-duplicate.pdf",
        object_storage_path=f"local://same-text/{uuid4().hex}.pdf",
        content_type="application/pdf",
        content_sha256=duplicate_sha256,
        knowledge_base_ids=[kb.id],
        detect_duplicate=True,
    )
    text_hash = extracted_text_sha256(f"合成の本文 {uuid4().hex}")

    async def judge(document_id: str) -> str | None:
        return await client.record_extracted_text_hash(document_id, text_hash, judge_duplicate=True)

    assert await judge(demoted) is None
    assert await judge(duplicate.id) == demoted
    assert await judge(first) is None
    detail = await client.get_document(demoted)
    assert detail is not None
    sha256 = detail.content_sha256 if same_file_as == "canonical" else duplicate_sha256

    chosen, go_on = threading.Event(), threading.Event()
    find = oracle_module._document_id_by_content_hash

    def find_then_wait(*args: Any) -> str | None:
        found = find(*args)
        chosen.set()
        assert go_on.wait(30)
        return found

    monkeypatch.setattr(oracle_module, "_document_id_by_content_hash", find_then_wait)
    upload = asyncio.create_task(
        client.create_document(
            file_name="synthetic-again.pdf",
            object_storage_path=f"local://same-text/{uuid4().hex}.pdf",
            content_type="application/pdf",
            content_sha256=sha256,
            knowledge_base_ids=[other_kb.id],
            detect_duplicate=True,
        )
    )
    assert await asyncio.to_thread(chosen.wait, 30)
    judging = asyncio.create_task(judge(demoted))
    # 登録を待たない作りなら、この間に判定が終わり、登録する重複を付け替えから漏らす。
    await asyncio.wait({judging}, timeout=1)
    go_on.set()

    uploaded = await upload
    assert await judging == first
    for document_id in (uploaded.id, duplicate.id, demoted):
        stored = await client.get_document(document_id)
        assert stored is not None
        assert stored.duplicate_of_document_id == first


@pytest.mark.parametrize("changed_by", ["judgement", "delete"])
async def test_upload_waits_for_the_change_of_its_canonical(changed_by: str) -> None:
    """選んだ正本が重複になる・削除される途中なら、終わるのを待って今の正本を選び直す。"""
    client = OracleClient()
    kb = await client.create_knowledge_base(name=f"same-text-{uuid4().hex[:12]}")
    first, changing = await _pdf_pair(client, kb.id)
    detail = await client.get_document(changing)
    assert detail is not None
    sha256 = detail.content_sha256

    async def upload_again() -> tuple[str, str | None]:
        document = await client.create_document(
            file_name="synthetic-again.pdf",
            object_storage_path=f"local://same-text/{uuid4().hex}.pdf",
            content_type="application/pdf",
            content_sha256=sha256,
            knowledge_base_ids=[kb.id],
            detect_duplicate=True,
        )
        return document.id, document.duplicate_of_document_id

    remaining, pointed = await upload_again()
    assert pointed == changing
    text_hash = extracted_text_sha256(f"合成の本文 {uuid4().hex}")
    await client.record_extracted_text_hash(first, text_hash, judge_duplicate=True)
    changed, commit = threading.Event(), threading.Event()

    def change(connection: Any) -> None:
        if changed_by == "delete":
            assert oracle_module.delete_document_rows(connection, changing)
        else:
            judged = oracle_module._record_extracted_text_hash(
                connection,
                document_id=changing,
                extracted_text_sha256=text_hash,
                judge_duplicate=True,
            )
            assert judged == first
        changed.set()
        assert commit.wait(30)

    changing_task = asyncio.create_task(client._run_transaction(change))
    assert await asyncio.to_thread(changed.wait, 30)
    upload = asyncio.create_task(upload_again())
    done, _ = await asyncio.wait({upload}, timeout=1)
    commit.set()
    await changing_task
    _, canonical = await upload

    assert not done
    # 削除のときは、残った同じファイルの文書が正本になる。
    assert canonical == (remaining if changed_by == "delete" else first)
