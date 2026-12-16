"""再構築の案内は現在の対象と公開待ちの版を再確認できた場合だけに限る。"""

from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from app.api.errors import GraphReviewOutdatedError
from app.api.routes import knowledge_graph_builds as routes
from app.clients import graph_build_inputs as inputs
from app.clients.graph_job_store import BuildConflict
from app.schemas.graph_jobs import GraphEstimate, estimate


@pytest.fixture
def observed() -> GraphEstimate:
    row: dict[str, object] = {
        "source_id": "d",
        "member_id": "d",
        "chunk_set_id": "v",
        "fingerprint": "sha",
    }
    return estimate("kb", [row], revision=2, generation=1, busy=False, available=True)


@pytest.mark.parametrize("field", ["config_revision", "generation", "manifest_digest"])
def test_new_version_is_confirmed(
    monkeypatch: pytest.MonkeyPatch, observed: GraphEstimate, field: str
) -> None:
    task: dict[str, object] = dict(
        config_revision=2, expected_generation=1, manifest_digest=observed.manifest_digest
    )
    task[{"generation": "expected_generation"}.get(field, field)] = (
        "old" if field == "manifest_digest" else 0
    )
    jobs = Mock(kb_id="kb")
    jobs.preview.return_value = observed
    monkeypatch.setattr(inputs, "GraphJobs", Mock(return_value=jobs))
    monkeypatch.setattr(inputs, "_fetch_one", Mock(return_value=task))
    with pytest.raises(inputs.ReviewOutdated):
        inputs._check_review(jobs, "build", observed)


def test_unknown_or_changing_scope_is_not_outdated(
    monkeypatch: pytest.MonkeyPatch, observed: GraphEstimate
) -> None:
    jobs = Mock(kb_id="kb")
    monkeypatch.setattr(inputs, "GraphJobs", Mock(return_value=jobs))
    read = Mock(return_value=None)
    monkeypatch.setattr(inputs, "_fetch_one", read)
    changes: list[dict[str, object]] = [
        {"blocked_document_ids": ["d"]},
        {"manifest_digest": "new"},
        {"config_revision": 0},
    ]
    for change in changes:
        jobs.preview.return_value = observed.model_copy(update=change)
        inputs._check_review(jobs, "build", observed)
    read.assert_not_called()
    jobs.preview.return_value = observed
    inputs._check_review(jobs, "build", observed)
    read.assert_called_once()
    jobs.preview.side_effect = KeyError
    with pytest.raises(KeyError):
        inputs._check_review(jobs, "build", observed)


@pytest.mark.asyncio
async def test_only_initial_review_requests_explain_mismatch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = Mock()

    async def reject(*_: object) -> None:
        raise inputs.ReviewOutdated

    client._run_transaction = reject
    monkeypatch.setattr(routes, "OracleClient", Mock(return_value=client))
    for action in (routes.inspect_candidate, routes.publish_build):
        with pytest.raises(GraphReviewOutdatedError) as result:
            await action("kb", "build")
        assert result.value.status_code == 409
        assert result.value.code == "graph_review_outdated"
    for token in [
        routes.RestoreConfirmation(acknowledge_drafts="a" * 64),
        routes.RestoreConfirmation(restore_unmatched="a" * 64),
    ]:
        with pytest.raises(HTTPException) as retry:
            await routes.publish_build("kb", "build", token)
        assert retry.value.status_code == 409 and not hasattr(retry.value, "code")

    async def transient(*_: object) -> None:
        raise BuildConflict

    client._run_transaction = transient
    with pytest.raises(HTTPException) as conflict:
        await routes.inspect_candidate("kb", "build")
    assert conflict.value.status_code == 409 and not hasattr(conflict.value, "code")


@pytest.mark.parametrize("worker", [True, False])
@pytest.mark.parametrize("manifest_change", [True, False])
def test_input_changes_are_explained_only_for_review(
    monkeypatch: pytest.MonkeyPatch, observed: GraphEstimate, worker: bool, manifest_change: bool
) -> None:
    jobs = Mock(kb_id="kb")
    jobs.preview.return_value = observed.model_copy(update={"config_revision": 3})
    monkeypatch.setattr(inputs, "GraphJobs", Mock(return_value=jobs))
    row = {
        "source_id": "d",
        "member_id": "d",
        "chunk_set_id": "v",
        "fingerprint": "sha",
        "chunk_count": 1,
    }
    task = {
        "tenant_id_hash": None,
        "config_revision": 2,
        "expected_generation": 1,
        "manifest_digest": "old" if manifest_change else observed.manifest_digest,
    }
    monkeypatch.setattr(inputs, "_fetch_one", Mock(return_value=task))
    monkeypatch.setattr(inputs, "_fetch_all", Mock(return_value=[row]))
    monkeypatch.setattr(inputs, "_settings", Mock(return_value=Mock(revision=2)))
    originals = Mock(return_value=({}, []))
    monkeypatch.setattr(inputs, "_originals", originals)
    with pytest.raises(BuildConflict) as result:
        inputs.load_graph_inputs(
            Mock(),
            knowledge_base_id="kb",
            build_id="build",
            lease_token="lease" if worker else None,
        )
    assert type(result.value) is (BuildConflict if worker else inputs.ReviewOutdated)
    assert originals.called is not manifest_change
