"""D-6494 の KB 全体と実行者・リースの境界。"""

import asyncio
from collections.abc import Callable
from threading import Event
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest

from app.clients import graph_build_inputs as source
from app.clients.graph_candidate import CandidateError
from app.clients.graph_job_store import BuildConflict, BuildFailure
from app.rag import graph_build_worker as worker


def _chunk(key: str, **metadata: object) -> dict[str, object]:
    return dict(
        document_id="doc",
        chunk_set_id="v",
        chunk_id=key,
        chunk_index=1,
        chunk_text="合成原文",
        metadata_json=metadata,
    )


def test_originals_require_complete_set_and_skip_derived_text() -> None:
    rows = [_chunk("a"), _chunk("summary", nav_summary=True)]
    versions, chunks = source._originals(rows, {("doc", "v"): 2})
    assert versions == {("doc", "v"): 1}
    assert [c.chunk_id for c in chunks] == ["a"]
    assert chunks[0].metadata["chunk_set_id"] == "v"
    for invalid in (rows[:1], rows[1:] * 2, [_chunk("b", chunk_set_id="x"), rows[0]]):
        with pytest.raises(BuildConflict):
            source._originals(invalid, {("doc", "v"): 2})


@pytest.fixture
def harness(monkeypatch: pytest.MonkeyPatch) -> Mock:
    control = Mock()
    control.jobs.claim.return_value = "token"
    control.jobs.heartbeat.return_value = True
    control.authorize = AsyncMock(return_value=True)
    control.jobs.finish.return_value.state = "REVIEW"

    async def transaction(callback: Callable[..., Any]) -> Any:
        return callback(control.conn)

    control.db._run_transaction = transaction
    monkeypatch.setattr(worker, "OracleClient", lambda: control.db)
    monkeypatch.setattr(worker, "GraphJobs", lambda *args, **kwargs: control.jobs)
    monkeypatch.setattr(worker, "load_graph_inputs", control.load)
    monkeypatch.setattr(worker, "build_candidate", control.extract)
    monkeypatch.setattr(worker, "reclaim_candidate", control.reclaim)
    return control


async def _build(control: Mock) -> str:
    result = await worker.run_graph_build(
        "kb", "build", generation={}, embedding={}, authorize=control.authorize, lease_seconds=1
    )
    return result.state


@pytest.mark.asyncio
async def test_heartbeat_during_model_and_no_replay(harness: Mock) -> None:
    renewed = Event()

    def heartbeat(*args: Any, **kw: Any) -> bool:
        if harness.extract.called:
            renewed.set()
        return True

    harness.jobs.heartbeat.side_effect = heartbeat
    harness.extract.side_effect = lambda *args, **kw: renewed.wait(3)
    assert await _build(harness) == "REVIEW" and renewed.is_set()
    assert harness.authorize.await_count == 2
    harness.extract.assert_called_once()
    harness.jobs.finish.assert_called_once_with(
        "build", "token", failed=False, failure_code=BuildFailure.BUILD_FAILED
    )
    harness.db.open_dedicated_connection.return_value.close.assert_called_once()
    harness.reclaim.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["source", "permission", "lease", "model", "expired", "cancel"])
async def test_fail_closed_without_automatic_retry(harness: Mock, reason: str) -> None:
    expected = "CANCELLED" if reason == "cancel" else "FAILED"
    harness.jobs.finish.return_value.state = expected
    if reason == "source":
        harness.load.side_effect = BuildConflict
    elif reason == "permission":
        harness.authorize.return_value = False
    elif reason == "lease":
        harness.jobs.heartbeat.return_value = False
    elif reason == "model":
        harness.extract.side_effect = RuntimeError
        harness.reclaim.side_effect = RuntimeError
    elif reason == "expired":
        harness.jobs.finish.side_effect = BuildConflict
        harness.jobs.get.return_value.state = expected
    assert await _build(harness) == expected
    if reason in ("source", "permission", "lease"):
        assert harness.jobs.finish.call_args.kwargs["failure_code"] == (
            BuildFailure.INPUT_CHECK_FAILED if reason == "source" else BuildFailure.ACCESS_OR_LEASE
        )
        harness.extract.assert_not_called()
        harness.reclaim.assert_not_called()
    else:
        harness.extract.assert_called_once()
        harness.reclaim.assert_called_once()
    if reason == "expired":
        harness.jobs.expire.assert_called_once_with("build")


@pytest.mark.asyncio
async def test_cancellation_waits_for_driver_before_reclaim(harness: Mock) -> None:
    started, release = Event(), Event()

    def model(*args: Any, **kwargs: Any) -> None:
        started.set()
        release.wait(3)

    harness.extract.side_effect = model
    harness.jobs.finish.return_value.state = "FAILED"
    task = asyncio.create_task(_build(harness))
    assert await asyncio.to_thread(started.wait, 2)
    task.cancel()
    await asyncio.sleep(0)
    harness.jobs.finish.assert_not_called()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    harness.jobs.finish.assert_called_once_with(
        "build", "token", failed=True, failure_code=BuildFailure.BUILD_FAILED
    )
    harness.reclaim.assert_called_once()


@pytest.mark.asyncio
async def test_changed_manifest_does_not_read_or_charge(harness: Mock) -> None:
    harness.jobs.claim.return_value = None
    harness.jobs.get.return_value.state = "STALE"
    assert await _build(harness) == "STALE"
    harness.load.assert_not_called()
    harness.extract.assert_not_called()
    harness.jobs.finish.assert_not_called()


def test_loader_rejects_revision_change_after_read(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.schemas.graph_jobs import estimate

    rows: list[dict[str, object]] = [
        {
            "member_id": "doc",
            "source_id": "doc",
            "chunk_set_id": "v",
            "chunk_count": 1,
            "fingerprint": "x",
        }
    ]
    approved = estimate("kb", rows, revision=1, generation=0, busy=False, available=True)
    store = Mock()
    store.return_value.preview.return_value = approved.model_copy(update={"config_revision": 2})
    monkeypatch.setattr(source, "GraphJobs", store)
    monkeypatch.setattr(source, "_settings", Mock(return_value=Mock(revision=1)))
    monkeypatch.setattr(
        source,
        "_fetch_one",
        Mock(
            return_value={
                "tenant_id_hash": None,
                "expected_generation": 0,
                "manifest_digest": approved.manifest_digest,
            }
        ),
    )
    monkeypatch.setattr(source, "_fetch_all", Mock(side_effect=[rows, [_chunk("a")]]))
    with pytest.raises(BuildConflict):
        source.load_graph_inputs(Mock(), knowledge_base_id="kb", build_id="build", lease_token="x")
    store.return_value.preview.assert_called_once()


@pytest.mark.asyncio
async def test_creation_unknown_is_diagnosable_without_payload(
    harness: Mock, caplog: pytest.LogCaptureFixture
) -> None:
    harness.extract.side_effect = CandidateError("creation_unknown", "private-name")
    harness.reclaim.side_effect = RuntimeError("private-message")
    harness.jobs.finish.return_value.state = "FAILED"
    assert await _build(harness) == "FAILED"
    assert "creation_unknown" in caplog.text and "RuntimeError" in caplog.text
    assert "private" not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("reason", "expected"),
    [
        ("manifest", BuildFailure.MANIFEST),
        ("oracle", BuildFailure.ORACLE),
        ("creation_unknown", BuildFailure.CREATION_UNKNOWN),
        ("private-detail", BuildFailure.BUILD_FAILED),
    ],
)
async def test_history_only_receives_safe_codes(
    harness: Mock, reason: str, expected: BuildFailure
) -> None:
    harness.extract.side_effect = CandidateError(reason, "private-name")
    harness.jobs.finish.return_value.state = "FAILED"
    assert await _build(harness) == "FAILED"
    harness.jobs.finish.assert_called_once_with(
        "build", "token", failed=True, failure_code=expected
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("reason", "logged"),
    [
        *((r, r) for r in ("incomplete", "counts", "fragment", "coverage", "evidence", "support")),
        ("private-detail", "CandidateError"),
    ],
)
async def test_failed_inspection_is_logged_without_payload(
    harness: Mock, caplog: pytest.LogCaptureFixture, reason: str, logged: str
) -> None:
    harness.extract.side_effect = CandidateError(reason, "private-name")
    harness.jobs.finish.return_value.state = "FAILED"
    assert await _build(harness) == "FAILED"
    assert f"（{logged}）" in caplog.text
    assert "private" not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize("exc", [BuildConflict(), KeyError("private")])
async def test_input_access_conflict_does_not_claim_document_change(
    harness: Mock, exc: Exception
) -> None:
    harness.load.side_effect = exc
    harness.jobs.finish.return_value.state = "FAILED"
    assert await _build(harness) == "FAILED"
    harness.jobs.finish.assert_called_once_with(
        "build", "token", failed=True, failure_code=BuildFailure.INPUT_CHECK_FAILED
    )
    harness.extract.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("error", [False, True])
async def test_last_model_call_is_followed_by_another_grant_check(
    harness: Mock, error: bool
) -> None:
    async def authorized() -> bool:
        if not harness.extract.called:
            return True
        if error:
            raise RuntimeError
        return False

    harness.authorize.side_effect = authorized
    harness.jobs.finish.return_value.state = "FAILED"
    assert await _build(harness) == "FAILED"
    harness.extract.assert_called_once()
    harness.jobs.finish.assert_called_once_with(
        "build", "token", failed=True, failure_code=BuildFailure.ACCESS_OR_LEASE
    )
    harness.reclaim.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("lost_after", ["extraction", "suggestion"])
async def test_mapping_must_keep_build_permission(
    harness: Mock, monkeypatch: pytest.MonkeyPatch, lost_after: str
) -> None:
    suggestion = Mock()
    monkeypatch.setattr(worker, "suggest", suggestion)

    async def authorized() -> bool:
        return not (harness.extract.called if lost_after == "extraction" else suggestion.called)

    harness.jobs.finish.return_value.state = "FAILED"
    result = await worker.run_graph_build(
        "kb", "build", generation={}, embedding={}, authorize=authorized, mapping_policy="digest"
    )
    assert result.state == "FAILED"
    assert suggestion.call_count == int(lost_after == "suggestion")
    harness.jobs.finish.assert_called_once_with(
        "build", "token", failed=True, failure_code=BuildFailure.ACCESS_OR_LEASE
    )
    harness.reclaim.assert_called_once()
