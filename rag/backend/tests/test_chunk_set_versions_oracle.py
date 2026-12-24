"""索引の版の履歴と、保持している版へ戻す切替（#4170。実 Oracle）。"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.clients.chunk_set_version_store import (
    ChunkSetVersionStore,
    VersionExpiredError,
    VersionSwitchBlockedError,
    discards_unpublished_result,
    recipe_version_summaries,
)
from app.clients.oracle import OracleClient, RecipeActivationConflictError, _execute
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.document import (
    DocumentPreprocessArtifact,
    DocumentProcessingConfig,
    FileStatus,
    IngestionJob,
    IngestionJobPhase,
    IngestionJobStatus,
    RecipeVersionSummary,
)
from tests.test_chunk_set_retention_oracle import (
    _expire,
    _new_document,
    _retired_ago,
    _switch,
    _two_versions,
    _version,
)
from tests.test_extraction_revisions_oracle import _parse, _save

pytestmark = pytest.mark.usefixtures("oracle_db")


async def _restore(
    client: OracleClient,
    document_id: str,
    recipe_id: str,
    chunk_set_id: str,
    expected: str,
    *,
    artifact: DocumentPreprocessArtifact | None = None,
    days: int = 7,
    versions: int = 1,
) -> None:
    await ChunkSetVersionStore(client).activate_version(
        document_id,
        recipe_id,
        chunk_set_id,
        expected_active_chunk_set_id=expected,
        prepared_artifact=artifact,
        retention_days=days,
        retained_versions=versions,
    )


async def _history(
    client: OracleClient, document_id: str, recipe_id: str
) -> list[RecipeVersionSummary]:
    rows = await ChunkSetVersionStore(client).list_versions(
        document_id, recipe_id, retention_days=7, retained_versions=1
    )
    return recipe_version_summaries(
        rows, await client.list_recipe_version_log(document_id, recipe_id)
    )


async def _discards(client: OracleClient, document_id: str, recipe_id: str) -> bool:
    recipe = await client.get_document_recipe(document_id, recipe_id)
    assert recipe is not None
    return discards_unpublished_result(recipe, await client.recipe_served_extraction_ids(recipe_id))


async def _execute_sql(client: OracleClient, statement: str, binds: dict[str, object]) -> None:
    await client._run_transaction(lambda connection: _execute(connection, statement, binds))


async def _state(client: OracleClient, document_id: str, recipe_id: str) -> tuple[object, ...]:
    recipe = await client.get_document_recipe(document_id, recipe_id)
    assert recipe is not None
    log = await client.list_recipe_version_log(document_id, recipe_id)
    return (
        recipe["active_chunk_set_id"],
        recipe["status"],
        recipe["materialized_revision"],
        recipe["active_extraction_recipe_id"],
        len(log),
    )


async def test_restore_serves_the_old_version_and_can_return_to_the_new_one() -> None:
    """検索の対象・レシピ・履歴が一緒に戻り、戻した後の版も保持の間は再び選べる。"""
    client = OracleClient()
    document_id, recipe_id = await _new_document(client, "restore")
    suffix = uuid4().hex[:12]
    old_set, new_set = f"old_{suffix}", f"new_{suffix}"
    old_chunk = await _version(client, document_id, recipe_id, old_set, f"ex_o_{suffix}")
    await _switch(client, recipe_id, old_set, None, f"ex_o_{suffix}")
    # 設定を変えてから作った版。戻すと、設定の版も前の版の値に戻る。
    await client.update_document_recipe_config(document_id, recipe_id, DocumentProcessingConfig())
    new_chunk = await _version(client, document_id, recipe_id, new_set, f"ex_n_{suffix}")
    await _switch(client, recipe_id, new_set, old_set, f"ex_n_{suffix}")

    # 比べる検索は、版を指定すれば退役した版も対象にする。
    for searched in (old_set, new_set):
        hits = await client.keyword_search(
            searched, 5, {"document_id": document_id, "chunk_set_id": searched}
        )
        assert {hit.metadata["chunk_set_id"] for hit in hits} == {searched}

    artifact = DocumentPreprocessArtifact(
        derivation_id="derivation-old",
        profile="passthrough",
        file_name="old.pdf",
        object_storage_path="synthetic/old.pdf",
    )
    await _restore(client, document_id, recipe_id, old_set, new_set, artifact=artifact)

    assert await client.retrievable_chunk(document_id, old_chunk) is not None
    assert await client.retrievable_chunk(document_id, new_chunk) is None
    assert await client.readable_version_chunk(document_id, new_chunk) is not None
    recipe = await client.get_document_recipe(document_id, recipe_id)
    assert recipe is not None
    assert (recipe["active_chunk_set_id"], recipe["status"]) == (old_set, "INDEXED")
    assert recipe["active_extraction_recipe_id"] == f"ex_o_{suffix}"
    assert (recipe["config_revision"], recipe["materialized_revision"]) == (2, 1)
    assert isinstance(recipe["preprocess_artifact"], dict)
    assert recipe["preprocess_artifact"]["object_storage_path"] == "synthetic/old.pdf"
    latest = (await client.list_recipe_version_log(document_id, recipe_id))[0]
    assert (latest["operation"], latest["chunk_set_id"], latest["parent_chunk_set_id"]) == (
        "ROLLBACK",
        old_set,
        new_set,
    )
    assert (latest["recipe_revision"], latest["job_id"]) == (1, None)

    newest, oldest = await _history(client, document_id, recipe_id)
    assert (newest.version_no, newest.chunk_set_id, newest.state) == (2, new_set, "retained")
    assert newest.restorable_until is not None
    assert (oldest.version_no, oldest.state, oldest.operation) == (1, "serving", "ROLLBACK")
    assert (oldest.chunk_count, oldest.text_chars) == (1, len(old_set))

    await _restore(client, document_id, recipe_id, new_set, old_set)
    assert (await _state(client, document_id, recipe_id))[:4] == (
        new_set,
        "INDEXED",
        2,
        f"ex_n_{suffix}",
    )


async def test_restore_rejects_stale_expired_and_foreign_versions_without_changes() -> None:
    client = OracleClient()
    document_id, recipe_id, old_set, new_set, *_ = await _two_versions(client, "reject")
    other_document, other_recipe, other_old, other_new, *_ = await _two_versions(client, "other")
    second = await client.create_document_recipe(document_id, copy_from_recipe_id=None)
    second_recipe = str(second["recipe_id"])
    candidate = f"cand_{uuid4().hex[:12]}"
    await _version(client, document_id, recipe_id, candidate, f"ex_{candidate}")
    before = await _state(client, document_id, recipe_id)

    # ほかの切替が先に入った・すでに検索に出している。
    with pytest.raises(RecipeActivationConflictError):
        await _restore(client, document_id, recipe_id, old_set, other_new)
    with pytest.raises(RecipeActivationConflictError):
        await _restore(client, document_id, recipe_id, new_set, new_set)
    # 別の文書の版・同じ文書の別のレシピ・一度も検索に出していない候補。
    for target in (other_old, candidate, "missing"):
        with pytest.raises(KeyError):
            await _restore(client, document_id, recipe_id, target, new_set)
    with pytest.raises(KeyError):
        await _restore(client, other_document, recipe_id, old_set, new_set)
    with pytest.raises(RecipeActivationConflictError):
        await _restore(client, document_id, second_recipe, old_set, new_set)
    # 保持を超えた版は、清掃の前で行が残っていても戻さない（版の数・日数）。
    with pytest.raises(VersionExpiredError):
        await _restore(client, document_id, recipe_id, old_set, new_set, versions=0)
    await _retired_ago(client, old_set, 8)
    with pytest.raises(VersionExpiredError):
        await _restore(client, document_id, recipe_id, old_set, new_set)

    assert await _state(client, document_id, recipe_id) == before
    assert await client.get_chunk_set(candidate) is not None
    assert (await _state(client, other_document, other_recipe))[0] == other_new


async def test_restore_needs_the_same_recipe_even_within_one_document() -> None:
    """同じ文書の別のレシピが検索に出していた版を、自分の版として取り込まない。"""
    client = OracleClient()
    document_id, recipe_id, old_set, *_ = await _two_versions(client, "two-recipes")
    second = await client.create_document_recipe(document_id, copy_from_recipe_id=None)
    second_recipe = str(second["recipe_id"])
    own_set = f"own_{uuid4().hex[:12]}"
    await _version(client, document_id, second_recipe, own_set, f"ex_{own_set}")
    await _switch(client, second_recipe, own_set, None, f"ex_{own_set}")

    with pytest.raises(KeyError):
        await _restore(client, document_id, second_recipe, old_set, own_set)

    assert (await _state(client, document_id, second_recipe))[0] == own_set
    stored = await client.get_chunk_set(old_set)
    assert stored is not None and stored["recipe_id"] == recipe_id


async def test_restore_needs_access_to_the_document() -> None:
    client = OracleClient()
    document_id, recipe_id, old_set, new_set, *_ = await _two_versions(client, "access")
    token = set_audit_request_context(AuditRequestContext(allowed_document_ids=frozenset()))
    try:
        with pytest.raises(KeyError):
            await _restore(client, document_id, recipe_id, old_set, new_set)
    finally:
        reset_audit_request_context(token)
    assert (await _state(client, document_id, recipe_id))[0] == new_set


@pytest.mark.parametrize("status", [IngestionJobStatus.QUEUED, IngestionJobStatus.RUNNING])
async def test_restore_waits_for_the_running_ingestion(status: IngestionJobStatus) -> None:
    client = OracleClient()
    document_id, recipe_id, old_set, new_set, *_ = await _two_versions(client, "running")
    await client.create_ingestion_job(
        IngestionJob(
            id=f"job-{uuid4().hex[:16]}",
            document_id=document_id,
            recipe_id=recipe_id,
            recipe_revision=1,
            parser_profile="generic",
            status=status,
            phase=IngestionJobPhase.EXTRACT,
            queued_at=datetime.now(UTC),
        )
    )
    with pytest.raises(VersionSwitchBlockedError) as caught:
        await _restore(client, document_id, recipe_id, old_set, new_set)
    assert caught.value.reason == "processing"
    assert (
        await ChunkSetVersionStore(client).switch_blocked_reason(recipe_id, "INDEXED")
        == "processing"
    )
    assert (await _state(client, document_id, recipe_id))[0] == new_set


async def test_restore_keeps_results_awaiting_review_but_recovers_from_a_failure() -> None:
    """確認待ちの結果は捨てない。再処理の失敗の後は、前の版へ戻して使い続けられる。"""
    client = OracleClient()
    document_id, recipe_id, old_set, new_set, *_ = await _two_versions(client, "review")
    await client.update_document_recipe_status(recipe_id=recipe_id, status=FileStatus.REVIEW)
    with pytest.raises(VersionSwitchBlockedError) as caught:
        await _restore(client, document_id, recipe_id, old_set, new_set)
    assert caught.value.reason == "awaiting_review"

    await client.update_document_recipe_status(
        recipe_id=recipe_id,
        status=FileStatus.ERROR,
        failed_phase=IngestionJobPhase.EXTRACT,
        error_message="解析に失敗しました。",
    )
    await _restore(client, document_id, recipe_id, old_set, new_set)
    recipe = await client.get_document_recipe(document_id, recipe_id)
    assert recipe is not None
    assert (recipe["active_chunk_set_id"], recipe["status"]) == (old_set, "INDEXED")
    assert (recipe["failed_phase"], recipe["error_message"]) == (None, None)


@pytest.mark.parametrize(
    ("status", "failed_phase"),
    [
        # 修正を承認した後の Chunk 作成が失敗した・取り消された（取消はレシピを INDEXED に戻す）。
        (FileStatus.ERROR, IngestionJobPhase.CHUNK),
        (FileStatus.INDEXED, None),
    ],
)
async def test_restore_leaves_unpublished_edits_only_in_their_history(
    status: FileStatus, failed_phase: IngestionJobPhase | None
) -> None:
    """未公開の修正があるときに戻すと、作業中の抽出から外れて修正の履歴だけに残る。"""
    client = OracleClient()
    document_id, recipe_id, old_set, new_set, *_ = await _two_versions(client, "unpublished")
    assert not await _discards(client, document_id, recipe_id)
    await _parse(client, document_id, recipe_id, "A0")
    edited = await _save(client, document_id, recipe_id, "A1")
    await client.update_document_recipe_status(
        recipe_id=recipe_id, status=status, failed_phase=failed_phase
    )
    assert (await _state(client, document_id, recipe_id))[3] == edited
    assert await _discards(client, document_id, recipe_id)

    await _restore(client, document_id, recipe_id, old_set, new_set)

    assert not await _discards(client, document_id, recipe_id)
    assert (await _state(client, document_id, recipe_id))[3] != edited
    revisions = await client.list_document_recipe_extraction_revisions(recipe_id)
    assert revisions[0]["extraction_recipe_id"] == edited


async def test_history_keeps_removed_versions_and_versions_before_the_log() -> None:
    """中身を消した版は履歴だけに残る。履歴を取り始める前の版も、一覧と戻す操作の対象になる。"""
    client = OracleClient()
    document_id, recipe_id, old_set, new_set, *_ = await _two_versions(client, "history")
    # 最初の版が履歴（#4167）より前に作られた文書と同じ形にする。
    await _execute_sql(
        client,
        "DELETE FROM rag_recipe_version_log WHERE recipe_id = :r AND chunk_set_id = :c",
        {"r": recipe_id, "c": old_set},
    )
    newest, oldest = await _history(client, document_id, recipe_id)
    assert (newest.version_no, newest.state, newest.operation) == (2, "serving", "REPROCESS")
    assert (oldest.version_no, oldest.state, oldest.operation) == (1, "retained", None)

    await client.update_document_recipe_config(document_id, recipe_id, DocumentProcessingConfig())
    await _restore(client, document_id, recipe_id, old_set, new_set)
    # 作った設定が分からないので、今の設定（第 2 版）で作ったことにはしない。
    assert (await _state(client, document_id, recipe_id))[:3] == (old_set, "INDEXED", 1)

    await _expire(client, recipe_id, days=0, versions=0)
    newest, oldest = await _history(client, document_id, recipe_id)
    assert (newest.version_no, newest.state, newest.text_chars) == (2, "expired", None)
    assert (newest.chunk_count, newest.restorable_until, newest.quality) == (1, None, None)
    assert (oldest.version_no, oldest.state) == (1, "serving")
