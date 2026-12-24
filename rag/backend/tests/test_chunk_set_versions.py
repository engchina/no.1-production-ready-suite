"""索引の版の一覧の組み立てと、版を戻す API の応答・後段（#4170）。

保持・競合・照合の SQL は ``test_chunk_set_versions_oracle.py`` が実 Oracle で確かめる。
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import HTTPException, Request

from app.api.routes import documents as documents_route
from app.clients.chunk_set_version_store import (
    ChunkSetVersionStore,
    VersionExpiredError,
    VersionSwitchBlockedError,
    _restored_revision,
    discards_unpublished_result,
    recipe_version_summaries,
)
from app.clients.oracle import RecipeActivationConflictError
from app.schemas.document import DocumentPreprocessArtifact, RecipeVersionActivateRequest

_NOW = datetime(2026, 12, 24, 3, 0, tzinfo=UTC)
_REQUEST = cast(Request, SimpleNamespace())


def _row(chunk_set_id: str, *, active: bool = False, expired: bool = False) -> dict[str, object]:
    return {
        "chunk_set_id": chunk_set_id,
        "is_active": int(active),
        "expired": int(expired),
        "restorable_until": None if active else _NOW + timedelta(days=7),
        "chunk_count": 12,
        "text_chars": 3400,
        "risk_level": "medium",
        "page_count": 3,
        "failed_segment_count": 1,
        "low_confidence_count": 2,
    }


def _log(
    chunk_set_id: str, parent: str | None, operation: str, *, minutes: int, chunks: int = 10
) -> dict[str, object]:
    return {
        "chunk_set_id": chunk_set_id,
        "parent_chunk_set_id": parent,
        "operation": operation,
        "activated_at": _NOW + timedelta(minutes=minutes),
        "chunk_count": chunks,
    }


def test_versions_are_numbered_by_first_appearance_and_keep_removed_ones() -> None:
    """戻しても番号は変わらず、中身を消した版は最初の切替の件数で残る。"""
    log = [
        _log("cs-2", "cs-3", "ROLLBACK", minutes=30),
        _log("cs-3", "cs-2", "REPROCESS", minutes=20),
        # 文書全体の要約の chunk を足した後の切替の記録（件数が 1 つ多い）。
        _log("cs-1", "cs-2", "ROLLBACK", minutes=15, chunks=11),
        _log("cs-2", "cs-1", "REPROCESS", minutes=10),
        _log("cs-1", None, "INITIAL", minutes=0),
    ]
    rows = [_row("cs-2", active=True), _row("cs-3")]

    three, two, one = recipe_version_summaries(rows, log)

    assert (three.version_no, three.chunk_set_id, three.state) == (3, "cs-3", "retained")
    assert three.restorable_until == _NOW + timedelta(days=7)
    assert three.quality is not None and three.quality.risk_level == "medium"
    assert (two.version_no, two.state, two.operation) == (2, "serving", "ROLLBACK")
    assert two.activated_at == _NOW + timedelta(minutes=30) and two.restorable_until is None
    assert (one.version_no, one.state, one.operation) == (1, "expired", "ROLLBACK")
    assert (one.chunk_count, one.text_chars, one.quality) == (10, None, None)


@pytest.mark.parametrize(
    ("working", "pending", "expected"),
    [
        ("er-served", None, False),
        (None, None, False),
        ("er-edited", None, True),
        ("er-served", "cs-candidate", True),
    ],
)
def test_unpublished_result_is_reported_before_restoring(
    working: str | None, pending: str | None, expected: bool
) -> None:
    """検索に出している版の抽出でない作業中の抽出か、未公開の分割の候補があるときだけ知らせる。"""
    recipe = {"active_extraction_recipe_id": working, "pending_chunk_set_id": pending}
    assert discards_unpublished_result(recipe, {"er-served"}) is expected


def test_versions_before_the_log_are_listed_without_a_switch_record() -> None:
    assert recipe_version_summaries([], []) == []

    [only] = recipe_version_summaries([_row("cs-1", active=True)], [])
    assert (only.version_no, only.state, only.operation, only.activated_at) == (
        1,
        "serving",
        None,
        None,
    )

    two, one = recipe_version_summaries(
        [_row("cs-2", active=True), _row("cs-1", expired=True)],
        [_log("cs-2", "cs-1", "REPROCESS", minutes=0)],
    )
    # 保持を過ぎた版は、清掃の前でも戻せない。件数は残っている行から読む。
    assert (one.version_no, one.state, one.restorable_until, one.chunk_count) == (
        1,
        "expired",
        None,
        12,
    )
    assert two.version_no == 2

    # 親としてだけ記録があり、行も消えた版は件数が分からない。
    [_, removed] = recipe_version_summaries(
        [_row("cs-2", active=True)], [_log("cs-2", "cs-1", "REPROCESS", minutes=0)]
    )
    assert (removed.version_no, removed.state, removed.chunk_count) == (1, "expired", None)


@pytest.mark.parametrize(
    ("logged", "saved", "expected"),
    [
        ({"recipe_revision": 2}, None, 2),
        (None, {"chunking_strategy": "fixed"}, 5),
        ({"recipe_revision": None}, {"chunking_strategy": "markdown"}, 4),
        (None, None, 4),
    ],
)
def test_restored_revision_never_hides_changed_settings(
    logged: Mapping[str, object] | None, saved: object, expected: int
) -> None:
    recipe = {"config_revision": 5, "processing_config": {"chunking_strategy": "fixed"}}
    target = {"recipe_subset": {"processing_config": saved} if saved else None}
    assert _restored_revision(recipe, target, logged) == expected


class _Oracle:
    async def get_document(self, document_id: str) -> SimpleNamespace | None:
        return SimpleNamespace(id=document_id) if document_id == "doc-1" else None

    async def get_document_recipe(self, document_id: str, recipe_id: str) -> dict[str, object]:
        return {"document_id": document_id, "recipe_id": recipe_id}


@pytest.fixture
def activation(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """API の外側（切替・章節・要約）を記録に置き換える。``error`` を入れると切替が失敗する。"""
    calls: dict[str, Any] = {"after": [], "error": None}
    artifact = DocumentPreprocessArtifact(
        derivation_id="d-1", profile="passthrough", file_name="a.pdf"
    )

    async def restore(_store: object, *args: object, **kwargs: object) -> None:
        calls["restore"] = (args, kwargs)
        if calls["error"] is not None:
            raise calls["error"]

    async def prepared(*_args: object) -> DocumentPreprocessArtifact:
        return artifact

    async def sections(document_id: str, **_kwargs: object) -> bool:
        calls["after"].append(("sections", document_id))
        return True

    async def summary(document_id: str, **kwargs: object) -> bool:
        await asyncio.sleep(0)
        calls["after"].append(("summary", document_id, kwargs["recipe_id"]))
        return True

    async def view(_oracle: object, row: Mapping[str, object]) -> dict[str, object]:
        return dict(row)

    monkeypatch.setattr(ChunkSetVersionStore, "activate_version", restore)
    monkeypatch.setattr(documents_route, "OracleClient", _Oracle)
    monkeypatch.setattr(documents_route, "chunk_set_prepared_artifact", prepared)
    monkeypatch.setattr(documents_route, "refresh_document_section_map", sections)
    monkeypatch.setattr(documents_route, "refresh_document_summary", summary)
    monkeypatch.setattr(documents_route, "_document_recipe_view", view)
    monkeypatch.setattr(documents_route, "enforce_rate_limit", lambda *_args: None)
    calls["artifact"] = artifact
    return calls


async def _activate(document_id: str = "doc-1") -> object:
    return (
        await documents_route.activate_document_recipe_version(
            _REQUEST,
            document_id,
            "recipe-1",
            "cs-old",
            RecipeVersionActivateRequest(expected_active_chunk_set_id="cs-new"),
        )
    ).data


async def test_restoring_a_version_runs_the_same_follow_up_as_a_switch(
    activation: dict[str, Any],
) -> None:
    assert await _activate() == {"document_id": "doc-1", "recipe_id": "recipe-1"}

    args, kwargs = activation["restore"]
    assert args == ("doc-1", "recipe-1", "cs-old")
    assert kwargs["expected_active_chunk_set_id"] == "cs-new"
    assert kwargs["prepared_artifact"] is activation["artifact"]
    # 章節の対応は応答の前に作り、LLM を呼び得る要約は待たせない。
    assert activation["after"] == [("sections", "doc-1")]
    await asyncio.gather(*documents_route._version_switch_tasks)
    assert activation["after"][-1] == ("summary", "doc-1", "recipe-1")


@pytest.mark.parametrize(
    ("error", "status", "words"),
    [
        (KeyError("指定の版が見つかりません。"), 404, "指定の版が見つかりません"),
        (VersionSwitchBlockedError("processing"), 409, "取込の処理が終わるまで"),
        (VersionSwitchBlockedError("candidate"), 409, "確認待ちの版がある"),
        (VersionSwitchBlockedError("awaiting_review"), 409, "作成中の版の確認が終わるまで"),
        (VersionExpiredError(), 409, "期限が切れた"),
        (
            RecipeActivationConflictError(expected="cs-new", current="cs-newer"),
            409,
            "検索に使う版が変わりました",
        ),
    ],
)
async def test_rejected_restore_explains_why_and_runs_nothing_after(
    activation: dict[str, Any], error: Exception, status: int, words: str
) -> None:
    activation["error"] = error
    with pytest.raises(HTTPException) as caught:
        await _activate()
    assert caught.value.status_code == status
    assert words in str(caught.value.detail)
    assert activation["after"] == []


async def test_restoring_in_an_unreadable_document_is_not_found(
    activation: dict[str, Any],
) -> None:
    with pytest.raises(HTTPException) as caught:
        await _activate("doc-hidden")
    assert caught.value.status_code == 404
    assert "restore" not in activation
