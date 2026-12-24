"""切り替えずに確認を待つ候補（待ち・適用・破棄・置き換え。#4170。実 Oracle）。"""

from __future__ import annotations

import json
from dataclasses import dataclass
from uuid import uuid4

import pytest

from app.clients.chunk_carryover_store import ChunkCarryoverStore
from app.clients.chunk_set_version_store import ChunkSetVersionStore, VersionSwitchBlockedError
from app.clients.oracle import (
    IngestionJobFence,
    OracleClient,
    RecipeActivationConflictError,
    RecipeActivationFencedError,
)
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.document import (
    DocumentPreprocessArtifact,
    DocumentProcessingConfig,
    FileStatus,
    IngestionJobPhase,
    IngestionJobStatus,
    VersionIssue,
)
from app.schemas.extraction import IngestionQualityReport, StructuredExtraction
from tests.test_chunk_set_retention_oracle import _expire, _new_document, _switch, _version
from tests.test_chunk_set_versions_oracle import (
    _discards,
    _execute_sql,
    _history,
    _restore,
    _state,
)
from tests.test_extraction_revisions_oracle import _parse, _save
from tests.test_recipe_activation_baseline_oracle import _running_job

pytestmark = pytest.mark.usefixtures("oracle_db")

_LONG = "合成の本文です。" * 20


@dataclass
class _Case:
    """検索に出している版（``base``）と、その 1 つ前の戻せる版（``older``）を持つレシピ。"""

    client: OracleClient
    document_id: str
    recipe_id: str
    suffix: str
    base: str
    older: str
    base_chunk: str

    @property
    def store(self) -> ChunkSetVersionStore:
        return ChunkSetVersionStore(self.client)

    async def build(
        self, name: str, *, texts: tuple[str, ...] = (_LONG,), failed: int = 0, risk: str = "low"
    ) -> tuple[str, str, str]:
        """索引まで終えた候補を作る。job と同じくレシピの作業中の抽出も進める。"""
        chunk_set_id, extraction_id = f"{name}_{self.suffix}", f"ex_{name}_{self.suffix}"
        chunk = await _version(
            self.client, self.document_id, self.recipe_id, chunk_set_id, extraction_id, texts=texts
        )
        extraction = StructuredExtraction(raw_text=name)
        extraction.quality_report = IngestionQualityReport(
            risk_level=risk, failed_segment_count=failed
        )
        await self.client.upsert_document_extraction_artifact(
            document_id=self.document_id,
            extraction_recipe_id=extraction_id,
            source_sha256="a" * 64,
            extraction=extraction.to_document_payload(),
            status="materialized",
        )
        await self.client.update_document_recipe_status(
            recipe_id=self.recipe_id,
            status=FileStatus.INDEXING,
            active_extraction_recipe_id=extraction_id,
            preprocess_artifact=_artifact(name),
        )
        return chunk_set_id, extraction_id, chunk

    async def hold(
        self,
        chunk_set_id: str,
        *,
        base: str | None = None,
        lease_owner: str = "worker-a",
        issues: tuple[VersionIssue, ...] = (),
    ) -> str:
        job = await _running_job(
            self.client, self.document_id, self.recipe_id, lease_owner="worker-a"
        )
        try:
            await self.store.hold_candidate(
                self.recipe_id,
                chunk_set_id,
                base_chunk_set_id=base or self.base,
                job_fence=IngestionJobFence(
                    job_id=job.id, attempt_count=job.attempt_count, lease_owner=lease_owner
                ),
                recipe_revision=1,
                chunk_set_input_id=f"input_{self.suffix}",
                issues=issues,
                serving_artifact=_artifact("base"),
            )
        finally:
            await self.client.transition_ingestion_job(
                job.id,
                from_statuses=(IngestionJobStatus.RUNNING,),
                to_status=IngestionJobStatus.SUCCEEDED,
            )
        return job.id

    async def activate(self, chunk_set_id: str, expected: str | None = None) -> None:
        await _restore(
            self.client,
            self.document_id,
            self.recipe_id,
            chunk_set_id,
            expected or self.base,
            artifact=_artifact("applied"),
        )

    async def recipe(self) -> dict[str, object]:
        row = await self.client.get_document_recipe(self.document_id, self.recipe_id)
        assert row is not None
        return row

    async def held(self) -> object:
        hold = (await self.recipe())["activation_hold"]
        return hold["chunk_set_id"] if isinstance(hold, dict) else None


def _artifact(name: str) -> DocumentPreprocessArtifact:
    return DocumentPreprocessArtifact(
        derivation_id=f"d-{name}",
        profile="passthrough",
        file_name=f"{name}.pdf",
        object_storage_path=f"synthetic/{name}.pdf",
    )


async def _case(name: str) -> _Case:
    client = OracleClient()
    document_id, recipe_id = await _new_document(client, name)
    suffix = uuid4().hex[:12]
    older, base = f"older_{suffix}", f"base_{suffix}"
    await _version(client, document_id, recipe_id, older, f"ex_older_{suffix}", texts=(_LONG,))
    await _switch(client, recipe_id, older, None, f"ex_older_{suffix}")
    chunk = await _version(
        client, document_id, recipe_id, base, f"ex_base_{suffix}", texts=(_LONG,)
    )
    await _switch(client, recipe_id, base, older, f"ex_base_{suffix}")
    return _Case(client, document_id, recipe_id, suffix, base, older, chunk)


async def test_waiting_candidate_is_not_searched_and_survives_the_cleanup() -> None:
    """待ちの間は使用中の版で検索し、候補は清掃でも消えず、ID でだけ読める。"""
    case = await _case("waiting")
    client = case.client
    candidate, extraction, chunk = await case.build("cand")
    await case.hold(candidate, issues=("text_decreased",))

    recipe = await case.recipe()
    assert (recipe["active_chunk_set_id"], recipe["status"]) == (case.base, "INDEXED")
    # レシピの行は検索に出している版にそろう（画面と続きの工程が候補を今の版と読まない）。
    assert recipe["active_extraction_recipe_id"] == f"ex_base_{case.suffix}"
    assert not await _discards(client, case.document_id, case.recipe_id)
    assert isinstance(recipe["preprocess_artifact"], dict)
    assert recipe["preprocess_artifact"]["file_name"] == "base.pdf"
    assert await case.held() == candidate
    hits = await client.keyword_search("合成", 10, {"document_id": case.document_id})
    assert {hit.metadata["chunk_set_id"] for hit in hits} == {case.base}
    # 比べる検索は候補も読め、その原文も ID で開ける。
    hits = await client.keyword_search(
        "合成", 10, {"document_id": case.document_id, "chunk_set_id": candidate}
    )
    assert {hit.metadata["chunk_set_id"] for hit in hits} == {candidate}
    assert await client.retrievable_chunk(case.document_id, chunk) is None
    assert await client.readable_version_chunk(case.document_id, chunk) is not None
    assert await client.recipe_version_exists(
        document_id=case.document_id, recipe_id=case.recipe_id, chunk_set_id=candidate
    )
    # 再取込が候補の抽出を上書きしない。
    assert extraction in await client.served_extraction_ids(case.document_id)

    newest, serving, older = await _history(client, case.document_id, case.recipe_id)
    assert (newest.version_no, newest.state, newest.chunk_set_id) == (3, "candidate", candidate)
    assert (newest.issues, newest.operation, newest.chunk_count) == (["text_decreased"], None, 1)
    # 候補は、保持する版の数（1）を使わない。
    assert (serving.state, older.state) == ("serving", "retained")

    await _expire(client, case.recipe_id, days=0, versions=0)
    states = [v.state for v in await _history(client, case.document_id, case.recipe_id)]
    assert states == ["candidate", "serving", "expired"]
    assert await client.readable_version_chunk(case.document_id, chunk) is not None


async def test_applying_the_candidate_switches_like_the_job_would() -> None:
    case = await _case("apply")
    client = case.client
    candidate, extraction, chunk = await case.build("cand")
    job_id = await case.hold(candidate)
    # 待ちの間に設定を変えると、適用の後も「再処理が必要」に残る。
    await client.update_document_recipe_config(
        case.document_id, case.recipe_id, DocumentProcessingConfig(chunk_size=500)
    )

    await case.activate(candidate)

    recipe = await case.recipe()
    assert recipe["active_chunk_set_id"] == candidate and recipe["status"] == "INDEXED"
    assert (recipe["config_revision"], recipe["materialized_revision"]) == (2, 1)
    assert recipe["active_extraction_recipe_id"] == extraction
    assert isinstance(recipe["preprocess_artifact"], dict)
    assert recipe["preprocess_artifact"]["file_name"] == "applied.pdf"
    assert await case.held() is None
    assert await client.retrievable_chunk(case.document_id, chunk) is not None
    assert await client.retrievable_chunk(case.document_id, case.base_chunk) is None
    latest = (await client.list_recipe_version_log(case.document_id, case.recipe_id))[0]
    assert (latest["operation"], latest["parent_chunk_set_id"]) == ("REPROCESS", case.base)
    assert (latest["job_id"], latest["chunk_set_input_id"]) == (job_id, f"input_{case.suffix}")
    newest, previous, _ = await _history(client, case.document_id, case.recipe_id)
    assert (newest.version_no, newest.state, newest.issues) == (3, "serving", [])
    assert previous.state == "retained"
    # 適用した後は、前の版へ戻せる。
    await case.activate(case.base, expected=candidate)
    assert (await case.recipe())["active_chunk_set_id"] == case.base


async def test_discarding_removes_only_the_waiting_candidate() -> None:
    case = await _case("discard")
    client = case.client
    residue, *_ = await case.build("residue")
    for not_waiting in (case.base, case.older, residue, "missing"):
        with pytest.raises(KeyError):
            await case.store.discard_candidate(case.document_id, case.recipe_id, not_waiting)
    candidate, extraction, _ = await case.build("cand")
    await case.hold(candidate)
    before = await _state(client, case.document_id, case.recipe_id)

    await case.store.discard_candidate(case.document_id, case.recipe_id, candidate)

    assert await _state(client, case.document_id, case.recipe_id) == before
    assert await case.held() is None
    assert await client.get_chunk_set(candidate) is None
    assert not await client.list_chunk_set_chunks(candidate)
    assert (
        await client.get_document_extraction_artifact(
            document_id=case.document_id, extraction_recipe_id=extraction
        )
        is None
    )
    assert await client.retrievable_chunk(case.document_id, case.base_chunk) is not None


async def test_next_success_replaces_the_candidate_but_a_failure_keeps_it() -> None:
    """成功した再取込だけが候補を置き換える。lease を失った job の残骸は候補として出さない。"""
    case = await _case("replace")
    client = case.client
    first, *_ = await case.build("first")
    await case.hold(first)
    # 次の再取込が、索引の後・待ちにする前に失敗した。
    residue, working, _ = await case.build("residue")
    await client.update_document_recipe_status(
        recipe_id=case.recipe_id, status=FileStatus.ERROR, failed_phase=IngestionJobPhase.INDEX
    )
    assert await case.held() == first
    versions = await _history(client, case.document_id, case.recipe_id)
    assert [v.chunk_set_id for v in versions if v.state == "candidate"] == [first]
    # 破棄しても、失敗した工程の再試行が使う作業中の抽出は残る。
    third, *_ = await case.build("third")
    await case.hold(third)
    assert await case.held() == third
    assert await client.get_chunk_set(first) is None and await client.get_chunk_set(residue) is None
    await client.update_document_recipe_status(
        recipe_id=case.recipe_id,
        status=FileStatus.ERROR,
        failed_phase=IngestionJobPhase.CHUNK,
        active_extraction_recipe_id=f"ex_older_{case.suffix}",
    )
    await case.store.discard_candidate(case.document_id, case.recipe_id, third)
    assert (await _state(client, case.document_id, case.recipe_id))[:4] == (
        case.base,
        "ERROR",
        1,
        f"ex_older_{case.suffix}",
    )
    assert working != f"ex_older_{case.suffix}"


async def test_automatic_switch_removes_the_waiting_candidate() -> None:
    """待ちの間に自動の切り替えへ変えて取り込み直すと、新しい版が検索に出て、候補は残らない。"""
    case = await _case("auto")
    candidate, *_ = await case.build("cand")
    await case.hold(candidate)
    newest, extraction, _ = await case.build("newest")
    await _switch(case.client, case.recipe_id, newest, case.base, extraction)
    assert (await case.recipe())["active_chunk_set_id"] == newest
    assert await case.held() is None
    assert await case.client.get_chunk_set(candidate) is None


async def test_waiting_needs_the_same_base_and_the_running_job() -> None:
    case = await _case("fence")
    first, *_ = await case.build("first")
    await case.hold(first)
    before = await _state(case.client, case.document_id, case.recipe_id)
    second, *_ = await case.build("second")
    with pytest.raises(RecipeActivationConflictError):
        await case.hold(second, base=case.older)
    with pytest.raises(RecipeActivationFencedError):
        await case.hold(second, lease_owner="worker-b")
    # 断られた job は何も変えない。前の候補が残る。
    assert await case.held() == first
    assert (await _state(case.client, case.document_id, case.recipe_id))[0] == before[0]


async def test_applying_rechecks_the_job_the_base_and_the_target() -> None:
    case = await _case("recheck")
    client = case.client
    candidate, *_ = await case.build("cand")
    await case.hold(candidate)

    with pytest.raises(RecipeActivationConflictError):
        await case.activate(candidate, expected=case.older)
    # 候補がある間は、前の版へ戻さない（切替が候補を消すため）。
    with pytest.raises(VersionSwitchBlockedError) as caught:
        await case.activate(case.older)
    assert caught.value.reason == "candidate"
    residue, *_ = await case.build("residue")
    await client.update_document_recipe_status(recipe_id=case.recipe_id, status=FileStatus.INDEXED)
    with pytest.raises(VersionSwitchBlockedError):
        await case.activate(residue)
    await client.update_document_recipe_status(recipe_id=case.recipe_id, status=FileStatus.REVIEW)
    with pytest.raises(VersionSwitchBlockedError) as caught:
        await case.activate(candidate)
    assert caught.value.reason == "awaiting_review"
    # 再取込が失敗した後は適用できる。
    await client.update_document_recipe_status(
        recipe_id=case.recipe_id, status=FileStatus.ERROR, failed_phase=IngestionJobPhase.EXTRACT
    )
    job = await _running_job(client, case.document_id, case.recipe_id, lease_owner="worker-a")
    with pytest.raises(VersionSwitchBlockedError) as caught:
        await case.activate(candidate)
    assert caught.value.reason == "processing"
    assert await case.held() == candidate
    await client.transition_ingestion_job(
        job.id,
        from_statuses=(IngestionJobStatus.RUNNING,),
        to_status=IngestionJobStatus.FAILED,
    )
    # 印の基線が今の版と違えば、比べた相手が変わっているので適用しない。
    mark = """
        UPDATE rag_chunk_sets SET metrics_json = :hold WHERE chunk_set_id = :c
        """
    for base in (case.older, case.base):
        hold = {"chunk_set_id": candidate, "base_chunk_set_id": base, "recipe_revision": 1}
        await _execute_sql(
            client, mark, {"hold": json.dumps({"activation_hold": hold}), "c": candidate}
        )
        if base == case.older:
            with pytest.raises(RecipeActivationConflictError):
                await case.activate(candidate)
    await case.activate(candidate)
    assert (await _state(client, case.document_id, case.recipe_id))[:2] == (candidate, "INDEXED")


async def test_candidate_belongs_to_one_recipe_and_needs_access() -> None:
    case = await _case("scope")
    client = case.client
    candidate, *_ = await case.build("cand")
    await case.hold(candidate)
    other = await client.create_document_recipe(case.document_id)
    other_id = str(other["recipe_id"])
    other_set = f"other_{case.suffix}"
    await _version(client, case.document_id, other_id, other_set, f"ex_other_{case.suffix}")
    await _switch(client, other_id, other_set, None, f"ex_other_{case.suffix}")

    with pytest.raises(KeyError):
        await _restore(client, case.document_id, other_id, candidate, other_set)
    with pytest.raises(KeyError):
        await case.store.discard_candidate(case.document_id, other_id, candidate)
    token = set_audit_request_context(
        AuditRequestContext(allowed_document_ids=frozenset({"other-document"}))
    )
    try:
        with pytest.raises(KeyError):
            await case.activate(candidate)
        with pytest.raises(KeyError):
            await case.store.discard_candidate(case.document_id, case.recipe_id, candidate)
        assert await client.readable_version_chunk(case.document_id, case.base_chunk) is None
    finally:
        reset_audit_request_context(token)
    assert await case.held() == candidate


@pytest.mark.parametrize(
    ("texts", "failed", "risk", "expected"),
    [
        ((_LONG,), 0, "low", []),
        ((_LONG[: len(_LONG) // 2],), 0, "medium", []),
        ((_LONG[: len(_LONG) // 2 - 1],), 0, "low", ["text_decreased"]),
        ((_LONG,), 2, "high", ["failed_segments", "high_risk"]),
    ],
)
async def test_inspection_compares_with_the_serving_version(
    texts: tuple[str, ...], failed: int, risk: str, expected: list[str]
) -> None:
    case = await _case("inspect")
    candidate, *_ = await case.build("cand", texts=texts, failed=failed, risk=risk)
    issues = await case.store.inspect_candidate(
        case.document_id,
        case.recipe_id,
        candidate,
        base_chunk_set_id=case.base,
        min_text_ratio=0.5,
    )
    assert issues == expected


async def test_inspection_reports_a_version_without_chunks() -> None:
    case = await _case("empty")
    candidate, *_ = await case.build("cand")
    await _execute_sql(
        case.client, "DELETE FROM rag_chunks WHERE chunk_set_id = :c", {"c": candidate}
    )
    assert await case.store.inspect_candidate(
        case.document_id,
        case.recipe_id,
        candidate,
        base_chunk_set_id=case.base,
        min_text_ratio=0.5,
    ) == ["no_chunks"]


async def test_edits_used_by_the_candidate_stay_in_their_history(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """修正の版の数の上限を超えても、候補が使う修正の版は消さない。"""
    monkeypatch.setattr("app.clients.extraction_revision_store.max_extraction_revisions", lambda: 1)
    case = await _case("edits")
    client = case.client
    await _parse(client, case.document_id, case.recipe_id, "A0")
    edited = await _save(client, case.document_id, case.recipe_id, "A1")
    candidate = f"cand_{case.suffix}"
    await client.upsert_chunk_set(
        chunk_set_id=candidate,
        document_id=case.document_id,
        recipe_id=case.recipe_id,
        extraction_recipe_id=edited,
    )
    await client.mark_chunk_set_indexed(chunk_set_id=candidate, chunk_count=0, vector_count=0)
    await case.hold(candidate)
    await _parse(client, case.document_id, case.recipe_id, "B0")
    await _save(client, case.document_id, case.recipe_id, "B1")
    await _save(client, case.document_id, case.recipe_id, "B2")
    revisions = await client.list_document_recipe_extraction_revisions(case.recipe_id)
    assert edited in {row["extraction_recipe_id"] for row in revisions}


async def test_changing_only_the_switch_method_does_not_require_reprocessing() -> None:
    case = await _case("config")
    client = case.client

    async def save(config: DocumentProcessingConfig) -> object:
        await client.update_document_recipe_config(case.document_id, case.recipe_id, config)
        return (await case.recipe())["config_revision"]

    assert await save(DocumentProcessingConfig(activation_mode="confirm")) == 1
    assert (await case.recipe())["processing_config"] == {"activation_mode": "confirm"}
    assert await save(DocumentProcessingConfig()) == 1
    assert await save(DocumentProcessingConfig(activation_mode="confirm", chunk_size=500)) == 2


async def test_diff_reports_versions_without_text_hashes() -> None:
    case = await _case("hash")
    await _execute_sql(
        case.client,
        """
        UPDATE rag_chunks SET metadata_json = JSON_TRANSFORM(metadata_json, REMOVE '$.text_sha256')
        WHERE chunk_set_id = :c
        """,
        {"c": case.older},
    )
    store = ChunkCarryoverStore(case.client)
    diff = await store.chunk_set_diff(
        case.document_id,
        case.recipe_id,
        base_chunk_set_id=case.older,
        target_chunk_set_id=case.base,
    )
    same = await store.chunk_set_diff(
        case.document_id,
        case.recipe_id,
        base_chunk_set_id=case.base,
        target_chunk_set_id=case.base,
    )
    assert diff is not None and not diff.comparable
    assert same is not None and same.comparable
