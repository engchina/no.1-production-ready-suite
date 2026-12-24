"""確認待ちの候補があるレシピの、途中の工程からの再処理（#4170。実 Oracle と実際の worker の処理）。

Object Storage・章節と要約の後段だけを置き換える（embedding は conftest のスタブ）。
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest

from app.api.routes import documents as documents_route
from app.clients.object_storage import ObjectStorageClient
from app.clients.oracle import OracleClient, RecipeActivationFencedError
from app.config import get_settings
from app.rag.ingestion import IngestionCancelledError, IngestionPipeline, IngestionUserError
from app.rag.published_language import initialized_release_store
from app.schemas.document import (
    DocumentProcessingConfig,
    IngestionJob,
    IngestionJobPhase,
    IngestionJobStatus,
)
from app.schemas.extraction import IngestionQualityReport, StructuredExtraction
from tests.test_chunk_set_candidate_oracle import _artifact, _Case, _case
from tests.test_chunk_set_versions_oracle import _discards, _execute_sql, _history
from tests.test_extraction_revisions_oracle import _parse, _save

pytestmark = pytest.mark.usefixtures("oracle_db")

_CHUNK, _INDEX = IngestionJobPhase.CHUNK, IngestionJobPhase.INDEX


@pytest.fixture(autouse=True)
def read_files(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """工程が読もうとした処理後ファイル。中身は返さず、解析の手前で job を失敗させる。"""
    paths: list[str] = []

    async def get(_client: object, path: str, **_kwargs: object) -> bytes:
        paths.append(path)
        raise FileNotFoundError(path)

    async def yes(*_args: object, **_kwargs: object) -> bool:
        return True

    monkeypatch.setattr(ObjectStorageClient, "get", get)
    for name in (
        "artifact_language_compatible",
        "refresh_document_section_map",
        "refresh_document_summary",
    ):
        monkeypatch.setattr(documents_route, name, yes)
    return paths


async def _waiting_case(name: str) -> tuple[_Case, str, str]:
    """旧い設定で作った使用中の版と、今の設定で作って確認を待つ候補を持つレシピ。"""
    case = await _case(name)
    await _execute_sql(
        case.client,
        "UPDATE rag_documents SET content_sha256 = :sha WHERE document_id = :d",
        {"sha": uuid4().hex * 2, "d": case.document_id},
    )
    await _make_readable(case, f"ex_base_{case.suffix}", "base")
    await case.client.update_document_recipe_config(
        case.document_id, case.recipe_id, DocumentProcessingConfig(activation_mode="confirm")
    )
    candidate, extraction, _ = await case.build("cand")
    await case.hold(candidate)
    return case, candidate, extraction


async def _make_readable(case: _Case, extraction_id: str, text: str) -> None:
    """抽出を、続きの工程が読める形（品質の記録つき）にする。"""
    extraction = StructuredExtraction(raw_text=text)
    extraction.quality_report = IngestionQualityReport(risk_level="low")
    await case.client.upsert_document_extraction_artifact(
        document_id=case.document_id,
        extraction_recipe_id=extraction_id,
        source_sha256="a" * 64,
        extraction=extraction.to_document_payload(),
        status="materialized",
    )


async def _run(case: _Case, phase: IngestionJobPhase) -> str:
    """利用者が ``phase`` から再処理したときの job を、投入から終わりまで実行する。"""
    recipe = await case.recipe()
    job = await case.client.create_ingestion_job(
        IngestionJob(
            id=f"job-{uuid4().hex[:16]}",
            document_id=case.document_id,
            recipe_id=case.recipe_id,
            recipe_revision=int(str(recipe["config_revision"])),
            parser_profile="generic",
            status=IngestionJobStatus.QUEUED,
            phase=phase,
            queued_at=datetime.now(UTC),
        )
    )
    await documents_route._run_ingestion_job(job.id, lease_owner="worker-a")
    return job.id


async def _job_status(case: _Case, job_id: str) -> IngestionJobStatus:
    job = await case.client.get_ingestion_job(job_id)
    assert job is not None
    return job.status


async def _input_of_held(case: _Case) -> tuple[object, str]:
    """今の候補を作った抽出の ID と本文。"""
    held = str(await case.held())
    row = await case.client.get_chunk_set(held)
    assert row is not None
    chunks = await case.client.list_chunk_set_chunks(held)
    return row["extraction_recipe_id"], "".join(chunk.text for chunk in chunks)


@pytest.mark.parametrize("phase", [_CHUNK, _INDEX])
async def test_reprocessing_builds_on_the_waiting_candidate(phase: IngestionJobPhase) -> None:
    """使用中の版の抽出から作った版が候補を置き換えると、解析の結果が失われる。"""
    case, candidate, extraction = await _waiting_case("reprocess")
    job_id = await _run(case, phase)

    assert await _job_status(case, job_id) == IngestionJobStatus.SUCCEEDED
    assert await case.held() != candidate
    used, text = await _input_of_held(case)
    assert used == extraction
    assert ("合成の本文" if phase == _INDEX else "cand") in text and "base" not in text
    # 切り替えるまで、レシピの行は検索に出している版を指す。
    recipe = await case.recipe()
    assert (recipe["active_chunk_set_id"], recipe["status"]) == (case.base, "INDEXED")
    assert recipe["active_extraction_recipe_id"] == f"ex_base_{case.suffix}"
    # 続けて再処理しても、候補の抽出から作る。
    await _run(case, _CHUNK)
    assert (await _input_of_held(case))[0] == extraction


async def test_reprocessing_reads_the_prepared_file_of_the_candidate(
    read_files: list[str],
) -> None:
    case, candidate, extraction = await _waiting_case("extract")
    job_id = await _run(case, IngestionJobPhase.EXTRACT)

    assert read_files == ["synthetic/cand.pdf"]
    # 失敗しても候補は残り、適用で失う結果は無い。
    assert await _job_status(case, job_id) == IngestionJobStatus.FAILED
    assert await case.held() == candidate
    assert not await _discards(case.client, case.document_id, case.recipe_id)
    # 失敗の後の再試行も同じ入力を使う。
    await _run(case, IngestionJobPhase.EXTRACT)
    assert read_files == ["synthetic/cand.pdf"] * 2
    await _run(case, _CHUNK)
    assert (await _input_of_held(case))[0] == extraction


async def test_edits_in_the_candidate_survive_reprocessing_the_chunks() -> None:
    case, *_ = await _waiting_case("edited")
    client = case.client
    # 解析し直した結果を直して承認する（解析の結果は worker と同じ書き方で入れる）。
    await _run(case, IngestionJobPhase.PREPROCESS)
    await _parse(client, case.document_id, case.recipe_id, "A0")
    edited = await _save(client, case.document_id, case.recipe_id, "A1")
    await _make_readable(case, edited, "A1")
    await _run(case, _CHUNK)
    assert (await _input_of_held(case))[0] == edited

    await _run(case, _CHUNK)

    used, text = await _input_of_held(case)
    assert used == edited and "A1" in text


async def test_newer_work_is_not_replaced_by_the_candidate() -> None:
    """候補の後に解析し直した結果があれば、続きの工程はその結果を使う。"""
    case, *_ = await _waiting_case("newer")
    # ファイル準備からの再処理。解析の結果は、確認の画面で止まったときと同じ書き方で入れる。
    await _run(case, IngestionJobPhase.PREPROCESS)
    newer = await _parse(case.client, case.document_id, case.recipe_id, "N0")
    await _make_readable(case, newer, "N0")
    await _run(case, _CHUNK)
    assert (await _input_of_held(case))[0] == newer


@pytest.mark.parametrize("phase", [_CHUNK, _INDEX])
async def test_retry_after_the_candidate_was_held_keeps_it(phase: IngestionJobPhase) -> None:
    """待ちにした後・成功を書く前に worker が落ちて再試行しても、候補を作り直さない。"""
    case, *_ = await _waiting_case("retry")
    job_id = await _run(case, phase)
    held = await case.held()
    await _execute_sql(
        case.client,
        "UPDATE rag_ingestion_jobs SET status = 'QUEUED', lease_owner = NULL WHERE job_id = :j",
        {"j": job_id},
    )

    await documents_route._run_ingestion_job(job_id, lease_owner="worker-b")

    assert await _job_status(case, job_id) == IngestionJobStatus.SUCCEEDED
    assert await case.held() == held
    recipe = await case.recipe()
    assert (recipe["active_chunk_set_id"], recipe["status"]) == (case.base, "INDEXED")


async def test_cancelled_reprocessing_keeps_the_candidate(monkeypatch: pytest.MonkeyPatch) -> None:
    case, candidate, extraction = await _waiting_case("cancel")

    async def cancelled(*_args: object, **_kwargs: object) -> bool:
        raise RecipeActivationFencedError

    with monkeypatch.context() as patched:
        patched.setattr(documents_route, "_hold_for_confirmation", cancelled)
        await _run(case, _CHUNK)
    assert await case.held() == candidate
    await _execute_sql(
        case.client,
        "UPDATE rag_ingestion_jobs SET status = 'CANCELLED' WHERE recipe_id = :r"
        " AND status = 'RUNNING'",
        {"r": case.recipe_id},
    )
    await _run(case, _CHUNK)
    assert (await _input_of_held(case))[0] == extraction


@pytest.mark.parametrize("failed_first", [False, True])
async def test_after_discarding_reprocessing_uses_the_serving_version(
    read_files: list[str], failed_first: bool
) -> None:
    case, candidate, _ = await _waiting_case("discarded")
    if failed_first:
        await _run(case, IngestionJobPhase.EXTRACT)
    await case.store.discard_candidate(case.document_id, case.recipe_id, candidate)

    recipe = await case.recipe()
    assert recipe["active_extraction_recipe_id"] == f"ex_base_{case.suffix}"
    assert isinstance(recipe["preprocess_artifact"], dict)
    assert recipe["preprocess_artifact"]["file_name"] == _artifact("base").file_name
    read_files.clear()
    await _run(case, IngestionJobPhase.EXTRACT)
    assert read_files == ["synthetic/base.pdf"]
    await _run(case, _INDEX)
    assert (await _input_of_held(case))[0] == f"ex_base_{case.suffix}"


async def test_discarding_keeps_chunks_waiting_to_be_indexed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """候補の後に作った分割結果があれば、破棄の後の索引もその分割結果と抽出を組にして使う。"""
    case, candidate, extraction = await _waiting_case("chunked")

    async def unavailable(*_args: object, **_kwargs: object) -> None:
        raise IngestionUserError("合成の失敗です。")

    with monkeypatch.context() as patched:
        patched.setattr(IngestionPipeline, "index_chunked", unavailable)
        await _run(case, _CHUNK)
    assert (await case.recipe())["pending_chunk_set_id"]
    await case.store.discard_candidate(case.document_id, case.recipe_id, candidate)

    await _run(case, _INDEX)

    used, text = await _input_of_held(case)
    assert used == extraction and "cand" in text


async def _chunked_before_a_new_release(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> tuple[_Case, str]:
    """Chunk 作成で止めた後に、言語資源の公開版が（内容は同じまま）変わったレシピ（#7133）。"""
    case = await _case(name)
    await _make_readable(case, f"ex_base_{case.suffix}", "base")
    await _execute_sql(
        case.client,
        "UPDATE rag_documents SET content_sha256 = :sha WHERE document_id = :d",
        {"sha": uuid4().hex * 2, "d": case.document_id},
    )
    monkeypatch.setattr(get_settings(), "rag_auto_index_after_chunk_enabled", False)
    assert await _job_status(case, await _run(case, _CHUNK)) == IngestionJobStatus.SUCCEEDED
    chunked = str((await case.recipe())["pending_chunk_set_id"])
    store = await initialized_release_store(case.client)
    state = await store.state()
    await store.restore(
        state.current.id,
        expected_revision=state.draft_revision,
        expected_current_id=state.current.id,
    )
    return case, chunked


async def _assert_indexed_from_the_chunks(case: _Case, chunked: str) -> None:
    """分割結果とは別の版として索引まで終わり、検索に出ている。"""
    recipe = await case.recipe()
    active = str(recipe["active_chunk_set_id"])
    assert recipe["status"] == "INDEXED" and active not in {case.base, chunked}
    chunks = await case.client.list_chunk_set_chunks(active)
    assert ["base" in chunk.text for chunk in chunks] == [True]
    assert recipe["pending_chunk_set_id"] is None


async def test_chunks_saved_before_a_new_release_can_be_indexed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case, chunked = await _chunked_before_a_new_release(monkeypatch, "release")

    job_id = await _run(case, _INDEX)

    assert await _job_status(case, job_id) == IngestionJobStatus.SUCCEEDED
    await _assert_indexed_from_the_chunks(case, chunked)


async def _fail_to_copy(monkeypatch: pytest.MonkeyPatch, case: _Case) -> None:
    """索引の job の複製が 0 件で失敗し、chunk の無い分割結果が残った状態にする。"""
    clone = case.client.clone_recipe_chunk_set_chunks

    async def missing(_client: OracleClient, **kwargs: str) -> None:
        await clone(**{**kwargs, "source_chunk_set_id": f"missing_{case.suffix}"})

    with monkeypatch.context() as patched:
        patched.setattr(OracleClient, "clone_recipe_chunk_set_chunks", missing)
        failed = await case.client.get_ingestion_job(await _run(case, _INDEX))
    assert failed is not None and failed.status == IngestionJobStatus.FAILED
    assert "Chunk 作成から再開してください" in str(failed.error_message)
    left = await case.client.list_document_chunk_sets(case.document_id)
    assert [row["chunk_count"] for row in left if row["status"] == "CHUNKED"][-1] == 0


async def test_failed_copies_do_not_hide_the_saved_chunks(monkeypatch: pytest.MonkeyPatch) -> None:
    """空の分割結果が残っても、画面と次の索引は保存した分割結果を使う。"""
    case, chunked = await _chunked_before_a_new_release(monkeypatch, "retry-copy")
    await _fail_to_copy(monkeypatch, case)
    assert (await case.recipe())["pending_chunk_set_id"] == chunked
    [listed] = await case.client.list_document_recipes(case.document_id)
    assert listed["pending_chunk_set_id"] == chunked

    job_id = await _run(case, _INDEX)

    assert await _job_status(case, job_id) == IngestionJobStatus.SUCCEEDED
    await _assert_indexed_from_the_chunks(case, chunked)


async def test_discarding_after_a_failed_copy_uses_the_serving_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """空の分割結果を「候補の後の分割結果」と数えると、抽出と Chunk の組が崩れる。"""
    case, candidate, _ = await _waiting_case("discard-copy")
    await _fail_to_copy(monkeypatch, case)
    await case.store.discard_candidate(case.document_id, case.recipe_id, candidate)

    await _run(case, _INDEX)

    used, text = await _input_of_held(case)
    assert used == f"ex_base_{case.suffix}" and "合成の本文" in text


@pytest.mark.parametrize("outcome", ["failed", "cancelled", "stopped"])
async def test_discarding_during_a_job_takes_effect_after_it(
    monkeypatch: pytest.MonkeyPatch, outcome: str
) -> None:
    """実行中の工程が読む抽出は替えず、job の後は使用中の版から作る。"""
    case, candidate, extraction = await _waiting_case("discard-running")
    chunk = IngestionPipeline.chunk_reviewed

    async def discard_then_end(
        pipeline: IngestionPipeline, document_id: str, **kwargs: Any
    ) -> object:
        await case.store.discard_candidate(case.document_id, case.recipe_id, candidate)
        recipe = await case.recipe()
        assert await case.held() is None
        assert recipe["active_extraction_recipe_id"] == extraction
        versions = await _history(case.client, case.document_id, case.recipe_id)
        assert candidate not in {version.chunk_set_id for version in versions}
        await chunk(pipeline, document_id, **kwargs)
        if outcome == "failed":
            raise IngestionUserError("合成の失敗です。")
        # 止まった worker の job は、利用者が取り消しても後始末が走らない。
        await _execute_sql(
            case.client,
            "UPDATE rag_ingestion_jobs SET status = 'CANCELLED' WHERE recipe_id = :r"
            " AND status = 'RUNNING'",
            {"r": case.recipe_id},
        )
        raise IngestionCancelledError if outcome == "cancelled" else KeyboardInterrupt

    with monkeypatch.context() as patched:
        patched.setattr(IngestionPipeline, "chunk_reviewed", discard_then_end)
        if outcome == "stopped":
            with pytest.raises(KeyboardInterrupt):
                await _run(case, _CHUNK)
        else:
            await _run(case, _CHUNK)
            recipe = await case.recipe()
            assert recipe["active_extraction_recipe_id"] == f"ex_base_{case.suffix}"
            assert await case.client.get_chunk_set(candidate) is None

    await _run(case, _CHUNK)

    used, text = await _input_of_held(case)
    assert used == f"ex_base_{case.suffix}" and "base" in text
    assert await case.client.get_chunk_set(candidate) is None


async def test_discarding_during_extraction_keeps_the_new_extraction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """同じ設定で解析し直す間に破棄しても、新しい解析の結果とそのファイルを続きの工程が使う。"""
    case, *_ = await _waiting_case("discard-extract")
    # 解析の結果を実際の ID で持つ候補にする。
    monkeypatch.setattr(ObjectStorageClient, "get", _return_text)
    await _run_to_review(case)
    await _run(case, _CHUNK)
    candidate = str(await case.held())
    extraction, _ = await _input_of_held(case)

    async def discard_then_read(_client: object, _path: str, **_kwargs: object) -> bytes:
        await case.store.discard_candidate(case.document_id, case.recipe_id, candidate)
        return "破棄の後に解析した合成の本文です。".encode()

    monkeypatch.setattr(ObjectStorageClient, "get", discard_then_read)
    await _run_to_review(case)
    newer = (await case.recipe())["active_extraction_recipe_id"]
    assert newer not in {extraction, f"ex_base_{case.suffix}"}

    await _run(case, _CHUNK)

    used, text = await _input_of_held(case)
    assert used == newer and "破棄の後に解析した" in text
    hold = (await case.recipe())["activation_hold"]
    assert isinstance(hold, dict)
    assert hold["preprocess_artifact"]["file_name"] == _artifact("cand").file_name


async def _return_text(_client: object, _path: str, **_kwargs: object) -> bytes:
    return "候補を作った合成の本文です。".encode()


async def _run_to_review(case: _Case) -> None:
    """文書解析から再処理し、自動で投入された Chunk 作成の job は取り消して、確認の手前に戻す。"""
    job_id = await _run(case, IngestionJobPhase.EXTRACT)
    assert await _job_status(case, job_id) == IngestionJobStatus.SUCCEEDED
    await _execute_sql(
        case.client,
        "DELETE FROM rag_ingestion_jobs WHERE recipe_id = :r AND status = 'QUEUED'",
        {"r": case.recipe_id},
    )
