"""新しい版への切り替えの設定・切替の前の検査・確認待ちの表示（#4170）。

job が切り替えるか確認待ちにするかは ``test_recipe_activation_baseline.py``、待ち・適用・破棄は
``test_chunk_set_candidate_oracle.py`` が確かめる。
"""

from __future__ import annotations

from collections.abc import Mapping

import pytest

from app.api.routes import documents as documents_route
from app.clients.chunk_set_version_store import (
    ChunkSetVersionStore,
    holds_for_confirmation,
    recipe_version_summaries,
    version_issues,
)
from app.config import get_settings
from app.main import app
from app.rag.kb_adapter_config import KnowledgeBaseIngestionConfig
from app.rag.variant_keys import compute_chunk_set_id
from app.schemas.document import (
    ActivationMode,
    DocumentProcessingConfig,
    VersionIssue,
)
from app.security.permissions import ROUTE_PERMISSIONS
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient
from tests.test_chunk_set_versions import _log, _row
from tests.test_file_type_defaults import _recipe_row, _snapshot, _view

client = AsgiTestClient(app)


@pytest.mark.parametrize(
    ("mode", "issues", "expected"),
    [
        ("auto", ["high_risk"], False),
        ("confirm_on_issue", [], False),
        ("confirm_on_issue", ["high_risk"], True),
        ("confirm", [], True),
    ],
)
def test_only_the_chosen_mode_waits(
    mode: ActivationMode, issues: list[VersionIssue], expected: bool
) -> None:
    assert holds_for_confirmation(mode, issues) is expected


def _measured(chunks: int, chars: int, **quality: object) -> dict[str, object]:
    return {"chunk_count": chunks, "text_chars": chars, **quality}


@pytest.mark.parametrize(
    ("candidate", "base", "ratio", "expected"),
    [
        (_measured(3, 500), _measured(3, 1000), 0.5, []),
        (_measured(3, 499), _measured(3, 1000), 0.5, ["text_decreased"]),
        (_measured(3, 1), _measured(3, 1000), 0.0, []),
        (_measured(0, 0), _measured(3, 1000), 0.5, ["no_chunks"]),
        (_measured(3, 10), None, 0.5, []),
        (
            _measured(3, 1000, failed_segment_count=1, risk_level="high"),
            _measured(3, 1000),
            0.5,
            ["failed_segments", "high_risk"],
        ),
        (_measured(3, 1000, risk_level="medium"), _measured(3, 1000), 0.5, []),
    ],
)
def test_inspection_lists_what_to_check(
    candidate: Mapping[str, object],
    base: Mapping[str, object] | None,
    ratio: float,
    expected: list[str],
) -> None:
    assert version_issues(candidate, base, min_text_ratio=ratio) == expected


def test_switch_method_is_a_recipe_setting_and_never_changes_the_output() -> None:
    assert "activation_mode" not in KnowledgeBaseIngestionConfig.model_fields
    default, effective = documents_route._merge_document_processing_config(
        DocumentProcessingConfig()
    )
    confirming, chosen = documents_route._merge_document_processing_config(
        DocumentProcessingConfig(activation_mode="confirm")
    )
    assert (effective.activation_mode, chosen.activation_mode) == ("auto", "confirm")
    assert compute_chunk_set_id("a" * 64, default) == compute_chunk_set_id("a" * 64, confirming)


def test_discarding_needs_the_same_permission_as_switching() -> None:
    path = "/documents/{document_id}/recipes/{recipe_id}/versions/{chunk_set_id}"
    assert ROUTE_PERMISSIONS[("DELETE", path)] == ROUTE_PERMISSIONS[("POST", f"{path}/activate")]


def test_discard_route_reports_the_recipe_or_why_nothing_was_removed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """取込中でも破棄できるので、409 は無い。無い版・無いレシピは 404、権限が無ければ 403。"""
    discarded: list[tuple[str, ...]] = []

    class Oracle:
        async def get_document_recipe(self, *_args: str) -> dict[str, object]:
            return _recipe_row()

        async def list_document_ingestion_jobs(
            self, *_args: object, **_kwargs: object
        ) -> list[object]:
            return []

    async def discard(_store: object, *args: str) -> None:
        if args[2] == "missing":
            raise KeyError("指定の版が見つかりません。")
        discarded.append(args)

    monkeypatch.setattr(documents_route, "OracleClient", Oracle)
    monkeypatch.setattr(ChunkSetVersionStore, "discard_candidate", discard)
    path = "/api/documents/doc-a/recipes/recipe-a/versions"

    done = client.delete(f"{path}/cs-3")
    assert done.status_code == 200, done.text
    assert done.json()["data"]["active_chunk_set_id"] == "chunk-set-a"
    assert done.json()["data"]["candidate_chunk_set_id"] is None
    missing = client.delete(f"{path}/missing")
    assert missing.status_code == 404 and "指定の版が見つかりません。" in missing.text
    assert discarded == [("doc-a", "recipe-a", "cs-3")]

    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("denied", ["menu.settings_chunking"])
    assert client.delete(f"{path}/cs-3", headers=login(client, "denied")).status_code == 403
    assert len(discarded) == 1


def test_candidate_takes_the_next_number_and_keeps_its_issues() -> None:
    hold = {"activation_hold": {"chunk_set_id": "cs-3", "issues": ["text_decreased"]}}
    rows = [{**_row("cs-3"), "metrics_json": hold}, _row("cs-1"), _row("cs-2", active=True)]
    candidate, serving, older = recipe_version_summaries(
        rows, [_log("cs-2", "cs-1", "REPROCESS", minutes=0)]
    )
    assert (candidate.version_no, candidate.state, candidate.issues) == (
        3,
        "candidate",
        ["text_decreased"],
    )
    assert candidate.restorable_until is None and candidate.chunk_count == 12
    assert (serving.version_no, serving.state, serving.issues) == (2, "serving", [])
    assert (older.version_no, older.state) == (1, "retained")


def _reprocessing_row(hold: Mapping[str, object] | None) -> dict[str, object]:
    return {
        **_recipe_row(),
        "config_revision": 3,
        "materialized_revision": 2,
        "activation_hold": hold,
    }


def test_waiting_for_confirmation_is_not_shown_as_needing_reprocessing() -> None:
    """今の設定で作った版が待っているなら、必要なのは再処理ではない。設定がまた変われば出す。"""
    assert _view(_reprocessing_row(None)).needs_reprocessing
    waiting = _view(_reprocessing_row({"chunk_set_id": "cs-3", "recipe_revision": 3}))
    assert (waiting.needs_reprocessing, waiting.candidate_chunk_set_id) == (False, "cs-3")
    outdated = _view(_reprocessing_row({"chunk_set_id": "cs-3", "recipe_revision": 2}))
    assert (outdated.needs_reprocessing, outdated.candidate_chunk_set_id) == (True, "cs-3")


def test_changed_defaults_after_the_candidate_need_reprocessing() -> None:
    """設定の版が同じでも、候補を作った後に全体の既定が変われば再処理が要る。"""
    settings = get_settings()
    settings.rag_parser_adapter_backend = "docling"
    settings.rag_preprocess_profile = "passthrough"
    settings.rag_chunking_strategy = "small_to_big"
    row = {
        **_reprocessing_row({"chunk_set_id": "cs-3", "recipe_revision": 3}),
        # 使用中の版は旧い既定で作ってある。比べるのは候補。
        "active_recipe_subset": _snapshot(parser_adapter_backend="unstructured"),
        "candidate_recipe_subset": _snapshot(),
    }
    assert not _view(row).needs_reprocessing
    settings.rag_parser_adapter_backend = "unstructured"
    changed = _view(row)
    assert changed.needs_reprocessing
    assert changed.reprocessing_changed_fields == ["parser_adapter_backend"]
