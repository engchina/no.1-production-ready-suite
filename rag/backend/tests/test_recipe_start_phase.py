"""再処理を始められる最も遅い工程の判定と、受付・実行・記録・表示での使い方（#7700）。

成果物を作った設定と今の設定が違うのに、前の成果物を使って「今の設定で作った」と記録しない。
"""

from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.api.routes import documents as routes
from app.api.routes import language_pack_reprocessing
from app.config import Settings, get_settings
from app.rag.ingestion import IngestionPipeline, IngestionUserError
from app.rag.preprocess_strategy import preprocess_options
from app.rag.variant_keys import extraction_recipe_subset
from app.schemas.document import (
    DocumentDetail,
    DocumentPreprocessArtifact,
    DocumentProcessingConfig,
    FileStatus,
    IngestionJob,
    IngestionJobPhase,
    IngestionJobStatus,
)
from tests.language_release_support import install_language_release_stub

PREPROCESS, EXTRACT, CHUNK, INDEX = (
    IngestionJobPhase.PREPROCESS,
    IngestionJobPhase.EXTRACT,
    IngestionJobPhase.CHUNK,
    IngestionJobPhase.INDEX,
)
EXCEL: dict[str, object] = {
    "preprocess_profile": "excel_to_jsonl",
    "parser_adapter_backend": "structured_records_jsonl",
}


def _built_row(config: dict[str, object], **overrides: object) -> dict[str, object]:
    """``config`` で索引まで作ったレシピの行。成果物の記録は製品と同じ関数で作る。"""
    recipe = DocumentProcessingConfig.model_validate(config)
    settings, effective = routes._merge_document_processing_config(recipe)
    profile = settings.rag_preprocess_profile
    subset = {
        **extraction_recipe_subset(settings),
        "rag_field_extraction_enabled": settings.rag_field_extraction_enabled,
        "rag_navigation_summary_enabled": settings.rag_navigation_summary_enabled,
    }
    now = datetime(2026, 6, 1, tzinfo=UTC)
    return {
        "recipe_id": "recipe-1",
        "document_id": "doc-1",
        "slot_no": 1,
        "status": FileStatus.INDEXED.value,
        "processing_config": config,
        "config_revision": 1,
        "materialized_revision": 1,
        "preprocess_artifact": DocumentPreprocessArtifact(
            derivation_id="derivation-1",
            profile=profile,
            file_name="synthetic__prepared.bin",
            object_storage_path="local://prepared/synthetic",
            excel_options=preprocess_options(settings, profile),
        ).model_dump(mode="json"),
        "active_extraction_recipe_id": "er-1",
        "working_extraction_subset": subset,
        "active_extraction_subset": subset,
        "active_chunk_set_id": "cs-1",
        "chunk_set_status": "INDEXED",
        "active_recipe_subset": routes._processing_recipe_snapshot(recipe, effective),
        "created_at": now,
        "updated_at": now,
        **overrides,
    }


def _changed(row: dict[str, object], config: dict[str, object]) -> dict[str, object]:
    """処理の後に、レシピの設定だけを保存し直した行。"""
    return {**row, "processing_config": config, "config_revision": 2}


@pytest.mark.parametrize(
    ("built", "current", "phase", "label"),
    [
        ({}, {}, INDEX, None),
        # JSONL でない前処理どうし・JSONL への変更・JSONL の読み方の変更。
        ({}, {"preprocess_profile": "office_to_pdf"}, PREPROCESS, "ファイル準備"),
        ({}, EXCEL, PREPROCESS, "ファイル準備"),
        (
            EXCEL,
            {**EXCEL, "excel_options": {"mode": "form"}},
            PREPROCESS,
            "ファイル準備",
        ),
        ({}, {"parser_adapter_backend": "docling"}, EXTRACT, "文書解析"),
        ({}, {"heading_level_inference_enabled": True}, EXTRACT, "文書解析"),
        ({}, {"field_extraction_enabled": True}, EXTRACT, "項目抽出"),
        ({}, {"navigation_summary_enabled": True}, EXTRACT, "章節の要約"),
        ({}, {"chunking_strategy": "fixed_delimiter"}, CHUNK, "文書分割"),
        ({}, {"chunk_size": 777}, CHUNK, "文書分割"),
        # 成果物を作り直さずに反映できる変更。
        ({}, {"entity_index_enabled": True}, INDEX, None),
        ({}, {"activation_mode": "confirm"}, INDEX, None),
        ({}, {"auto_chunk_after_extract_enabled": False}, INDEX, None),
        ({}, {"section_rules_mode": "legal"}, INDEX, None),
        # 使っていない解析エンジンの有効・無効と、JSONL でないときの Excel の読み方。
        ({}, {"parser_docling_enabled": True}, INDEX, None),
        ({}, {"excel_options": {"mode": "form"}}, INDEX, None),
    ],
)
def test_changed_setting_decides_the_latest_start_phase(
    built: dict[str, object],
    current: dict[str, object],
    phase: IngestionJobPhase,
    label: str | None,
) -> None:
    limit = routes.recipe_row_start_limit(_changed(_built_row(built), current))

    assert limit.phase == phase
    if label is None:
        assert limit.reason is None
    else:
        assert limit.reason is not None
        assert limit.reason.startswith(f"{label}の設定が変わっています。")
        assert limit.reason.endswith(f"{routes._START_PHASE_LABELS[phase]}から再処理してください。")


def test_partly_rebuilt_outputs_move_the_start_phase_forward() -> None:
    """ファイル準備だけやり直して止まったレシピは、抽出から始められる。"""
    config: dict[str, object] = {"preprocess_profile": "office_to_pdf"}
    row = _changed(_built_row({}), config)
    row["preprocess_artifact"] = _built_row(config)["preprocess_artifact"]
    assert routes.recipe_row_start_limit(row).phase == EXTRACT

    row["working_extraction_subset"] = _built_row(config)["working_extraction_subset"]
    assert routes.recipe_row_start_limit(row).phase == CHUNK

    row["pending_chunk_set_id"] = "cs-2"
    row["pending_recipe_subset"] = _built_row(config)["active_recipe_subset"]
    assert routes.recipe_row_start_limit(row).phase == INDEX


def test_candidate_waiting_for_confirmation_is_what_the_next_phase_reads() -> None:
    """確認待ちの版（#4170）があれば、検索に出している版ではなくその版と比べる。"""
    config: dict[str, object] = {"parser_adapter_backend": "docling"}
    built = _built_row(config)
    row = {
        **_changed(_built_row({}), config),
        "activation_hold": {
            "chunk_set_id": "cs-2",
            "recipe_revision": 2,
            "preprocess_artifact": built["preprocess_artifact"],
        },
        "candidate_recipe_subset": built["active_recipe_subset"],
    }
    assert routes.recipe_row_start_limit(row).phase == INDEX
    assert routes.recipe_row_start_limit(_changed(row, {})).phase == EXTRACT


def test_outputs_without_a_record_are_not_reported_as_changed() -> None:
    """記録ができる前の成果物は、違いがあると決めつけない。"""
    row = _changed(
        _built_row(
            {},
            preprocess_artifact=None,
            working_extraction_subset=None,
            active_extraction_subset=None,
            active_recipe_subset={},
        ),
        {"parser_adapter_backend": "docling"},
    )
    assert routes.recipe_row_start_limit(row).phase == INDEX


class _Oracle:
    """レシピの行と文書だけを返す。書き込みは記録する。"""

    def __init__(self, row: dict[str, object]) -> None:
        self.row = row
        self.jobs: list[IngestionJob] = []
        self.chunk_sets: list[dict[str, Any]] = []

    async def get_document(self, document_id: str) -> DocumentDetail:
        return DocumentDetail(
            id=document_id,
            file_name="synthetic.pdf",
            status=FileStatus.INDEXED,
            content_type="application/pdf",
            content_sha256="a" * 64,
            object_storage_path="local://synthetic.pdf",
            uploaded_at=datetime(2026, 6, 1, tzinfo=UTC),
        )

    async def get_document_recipe(self, document_id: str, recipe_id: str) -> dict[str, object]:
        return self.row

    async def ensure_default_document_recipe(self, document_id: str) -> dict[str, object]:
        return self.row

    async def list_document_ingestion_jobs(
        self, document_id: str, **_: object
    ) -> list[IngestionJob]:
        return []

    async def list_ingestion_segments(self, document_id: str) -> list[object]:
        return []

    async def create_ingestion_job(self, job: IngestionJob, **_: object) -> IngestionJob:
        self.jobs.append(job)
        return job

    async def upsert_chunk_set(self, **values: Any) -> None:
        self.chunk_sets.append(values)

    async def update_document_recipe_status(self, **_: object) -> None:
        return None


@pytest.fixture
def oracle(monkeypatch: pytest.MonkeyPatch) -> _Oracle:
    install_language_release_stub(monkeypatch)
    fake = _Oracle(_changed(_built_row({}), {"preprocess_profile": "office_to_pdf"}))
    monkeypatch.setattr(routes, "OracleClient", lambda: fake)
    monkeypatch.setattr(routes, "_dispatch_ingestion_job", lambda *_, **__: None)
    return fake


@pytest.mark.parametrize("phase", [EXTRACT, CHUNK, INDEX])
@pytest.mark.parametrize("scope", ["recipe", "document"])
async def test_reception_rejects_phases_after_the_changed_setting(
    oracle: _Oracle, phase: IngestionJobPhase, scope: str
) -> None:
    """レシピ単位・文書単位のどちらの受付も、始める工程を添えた 409 で断り、job を作らない。"""
    with pytest.raises(HTTPException) as rejected:
        if scope == "recipe":
            await routes.enqueue_document_recipe_job("doc-1", "recipe-1", phase)
        else:
            await routes._enqueue_ingestion_job_for_document("doc-1", force=True, phase=phase)

    assert rejected.value.status_code == 409
    assert rejected.value.detail == (
        "ファイル準備の設定が変わっています。ファイル準備から再処理してください。"
    )
    assert oracle.jobs == []


@pytest.mark.parametrize("scope", ["recipe", "document"])
async def test_reception_accepts_the_phase_of_the_changed_setting(
    oracle: _Oracle, scope: str
) -> None:
    if scope == "recipe":
        await routes.enqueue_document_recipe_job("doc-1", "recipe-1", PREPROCESS)
    else:
        await routes._enqueue_ingestion_job_for_document("doc-1", force=True, phase=PREPROCESS)
    assert [job.phase for job in oracle.jobs] == [PREPROCESS]


async def test_approval_does_not_continue_from_outputs_of_the_previous_setting(
    oracle: _Oracle, monkeypatch: pytest.MonkeyPatch
) -> None:
    """確認待ちの間に設定を変えたら、承認しても前の成果物で先へ進まない。"""
    monkeypatch.setattr(routes, "enforce_rate_limit", lambda *_: None)
    oracle.row["status"] = FileStatus.REVIEW.value
    with pytest.raises(HTTPException) as rejected:
        await routes.approve_document_recipe(cast(Any, None), "doc-1", "recipe-1")
    assert rejected.value.status_code == 409
    assert oracle.jobs == []


async def test_bulk_reprocessing_returns_the_reason_and_the_start_phase(
    oracle: _Oracle, monkeypatch: pytest.MonkeyPatch
) -> None:
    from types import SimpleNamespace

    from rag_parser_core.language import builtin_pack

    from app.schemas.language_pack_reprocessing import (
        ReprocessingJobsRequest,
        ReprocessingJobTarget,
        ReprocessingSelection,
    )
    from tests.test_language_pack_releases import release

    published = release(builtin_pack())
    module = language_pack_reprocessing
    monkeypatch.setattr(module, "_current", AsyncMock(return_value=published))
    monkeypatch.setattr(module, "enforce_rate_limit", lambda *_: None)
    lookup = AsyncMock(return_value=[{**oracle.row, "file_name": "synthetic.pdf"}])
    monkeypatch.setattr(
        module, "OracleClient", lambda: SimpleNamespace(list_language_reprocessing_targets=lookup)
    )
    targets = await module.reprocessing_targets(
        ReprocessingSelection(document_ids=["doc-1"], expected_release_id=published.id)
    )
    assert targets.data is not None
    [target] = targets.data.targets
    assert target.latest_start_phase == PREPROCESS

    monkeypatch.setattr(
        routes, "_create_ingestion_job_record", AsyncMock(side_effect=AssertionError("投入しない"))
    )
    result = await module.reprocessing_jobs(
        ReprocessingJobsRequest(
            expected_release_id=published.id,
            targets=[
                ReprocessingJobTarget(
                    document_id="doc-1",
                    recipe_id="recipe-1",
                    phase=CHUNK,
                    expected_config_revision=2,
                )
            ],
        ),
        cast(Any, None),
    )
    assert result.data is not None
    assert result.data.rejected_count == 1
    assert result.data.items[0].reason == target.start_phase_reason


def _job(phase: IngestionJobPhase, config: dict[str, object]) -> IngestionJob:
    return IngestionJob(
        id="job-1",
        document_id="doc-1",
        recipe_id="recipe-1",
        recipe_revision=2,
        status=IngestionJobStatus.RUNNING,
        phase=phase,
        parser_profile="synthetic",
        queued_at=datetime.now(UTC),
        settings_overrides={"processing_config": config},
    )


@pytest.mark.parametrize("phase", [EXTRACT, CHUNK, INDEX])
async def test_job_stops_when_the_default_changed_while_it_was_queued(
    oracle: _Oracle, monkeypatch: pytest.MonkeyPatch, phase: IngestionJobPhase
) -> None:
    """受付の後に全体の既定が変わった job は、前の成果物を使わず、何も書かずに止まる。"""
    oracle.row = _built_row({})
    changed = get_settings().model_copy(update={"rag_preprocess_profile": "office_to_pdf"})
    changed._file_type_defaults = {}
    monkeypatch.setattr(routes, "get_settings", lambda: changed)
    with pytest.raises(IngestionUserError, match="ファイル準備から再処理してください。"):
        await routes._materialize_experiment_candidate(cast(Any, oracle), _job(phase, {}))
    assert oracle.chunk_sets == []


def test_snapshot_inherits_the_settings_of_reused_outputs() -> None:
    """再利用した工程の設定は、今の値ではなく元の成果物の記録を引き継ぐ。"""
    row = _changed(_built_row({}), {"parser_adapter_backend": "docling", "chunk_size": 777})
    config = DocumentProcessingConfig.model_validate(row["processing_config"])
    effective = routes._recipe_row_effective_config(row)

    def recorded(phase: IngestionJobPhase) -> tuple[object, object]:
        snapshot = routes._processing_recipe_snapshot(
            config, effective, reused=routes._reused_output_config(row, phase)
        )
        values = cast(dict[str, object], snapshot["effective_processing_config"])
        return values["parser_adapter_backend"], values["chunk_size"]

    before = routes._recipe_row_effective_config(_built_row({}))
    assert recorded(EXTRACT) == ("docling", 777)
    assert recorded(CHUNK) == (before.parser_adapter_backend, 777)
    assert recorded(INDEX) == (before.parser_adapter_backend, before.chunk_size)


async def test_view_marks_a_version_recorded_with_settings_it_was_not_built_with() -> None:
    """前の処理後ファイルから作ったのに今の設定で記録した版は、表示のときに見つけて印を出す。"""
    config: dict[str, object] = {"preprocess_profile": "office_to_pdf"}
    built = _built_row({})
    row = {
        **_changed(built, config),
        "materialized_revision": 2,
        "active_recipe_subset": _built_row(config)["active_recipe_subset"],
    }
    view = await routes._document_recipe_view(
        cast(Any, None), row, document_jobs=[], queue_positions={}
    )
    assert view.needs_reprocessing
    assert view.reprocessing_changed_fields == ["preprocess_profile"]
    assert view.latest_start_phase == PREPROCESS

    rebuilt = {**_built_row(config), "config_revision": 2, "materialized_revision": 2}
    view = await routes._document_recipe_view(
        cast(Any, None), rebuilt, document_jobs=[], queue_positions={}
    )
    assert not view.needs_reprocessing
    assert (view.latest_start_phase, view.start_phase_reason) == (INDEX, None)


@pytest.mark.parametrize("profile", ["passthrough", "excel_to_jsonl"])
async def test_prepared_file_records_the_excel_options_it_was_made_with(profile: str) -> None:
    from rag_parser_core.preprocess import SourceDerivation

    saved: list[dict[str, Any]] = []

    class _Recorder:
        async def update_document_recipe_status(self, **values: Any) -> None:
            saved.append(values)

    settings = Settings(rag_preprocess_profile=cast(Any, profile))
    pipeline = IngestionPipeline(
        oracle=cast(Any, _Recorder()), settings=settings, recipe_id="recipe-1", recipe_revision=1
    )
    artifact = await pipeline._save_preprocess_artifact(
        document_id="doc-1",
        source_derivation=SourceDerivation(derivation_id="d-1", preprocess_profile=profile),
        original_file_name="synthetic.xlsx",
        original_object_storage_path="local://synthetic.xlsx",
        fallback_content_type="application/octet-stream",
    )
    assert artifact.excel_options == preprocess_options(settings, profile)
    assert (artifact.excel_options is None) == (profile == "passthrough")
