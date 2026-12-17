"""公開時に非表示を復元できない場合の明示確認。"""

from unittest.mock import Mock

import pytest

from app.clients import graph_hidden as hidden
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_rematch import Match, Preview
from app.schemas.graph_governance import GraphEdit, SaveEdit


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    state = Mock()
    state.jobs.actor = "actor"
    state.jobs.kb_id = "kb"
    state.row = {"hidden_count": 1, "total": 2, "revision_sum": 4}
    monkeypatch.setattr(hidden, "_fetch_one", Mock(return_value=state.row))
    state.preview = Preview(build_id="new", items=[], partial=False)
    monkeypatch.setattr(hidden, "rematch", Mock(return_value=state.preview))
    monkeypatch.setattr(hidden, "_execute", state.execute)
    return state


def test_retry_must_confirm_the_same_actor_version_and_edits(db: Mock) -> None:
    def confirm() -> str:
        with pytest.raises(hidden.HiddenReview) as error:
            hidden.carry_hidden(db.jobs, "new", 1, None)
        return error.value.confirmation

    token = confirm()
    db.jobs.actor = "other"
    assert confirm() != token
    db.jobs.actor = "actor"
    db.row["revision_sum"] += 1
    with pytest.raises(hidden.HiddenReview):
        hidden.carry_hidden(db.jobs, "new", 1, token)
    db.jobs._event.assert_not_called()
    hidden.carry_hidden(db.jobs, "new", 1, confirm())
    db.jobs._event.assert_called_once_with("new", "HIDDEN_RESTORE_CONFIRMED")
    db.execute.assert_not_called()


def test_confirming_an_unknown_item_does_not_unhide_matching_edges(db: Mock) -> None:
    db.row["hidden_count"] = 2
    edit = GraphEdit(hidden=True, description="以前の修正")
    request = SaveEdit(
        build_id="new",
        item_id="e_" + "a" * 64,
        expected_revision=0,
        expected_publication="manual",
        edit=edit,
    )
    db.preview.items.append(Match(label="関係", request=request, target_id=3))
    with pytest.raises(hidden.HiddenReview) as error:
        hidden.carry_hidden(db.jobs, "new", 1, None)
    db.execute.assert_not_called()
    hidden.carry_hidden(db.jobs, "new", 1, error.value.confirmation)
    assert db.execute.call_args.args[2]["item"] == 3
    assert "以前の修正" not in str(db.execute.call_args.args[2]["payload"])
    assert "target_id" not in db.preview.items[0].model_dump()


def test_confirming_a_stale_warning_is_refused(db: Mock) -> None:
    db.row["hidden_count"] = 0
    with pytest.raises(BuildConflict):
        hidden.carry_hidden(db.jobs, "new", 1, "old")
    hidden.carry_hidden(db.jobs, "new", 1, None)
    db.execute.assert_not_called()


@pytest.mark.asyncio
async def test_empty_post_retains_review_and_stale_confirmation_conflicts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from unittest.mock import AsyncMock

    from fastapi import HTTPException

    from app.api.routes import knowledge_graph_builds as api

    monkeypatch.setattr(api, "_run", AsyncMock(side_effect=hidden.HiddenReview("a" * 64)))
    response = await api.publish_build("kb", "new", api.RestoreConfirmation.model_validate({}))
    assert isinstance(response.data, api.HiddenReviewRequired)
    assert response.data.restore_confirmation == "a" * 64 and response.data.state == "REVIEW"
    with pytest.raises(HTTPException) as err:
        await api.publish_build("kb", "new", api.RestoreConfirmation(restore_unmatched="b" * 64))
    assert err.value.status_code == 409


def test_exhausted_evidence_budget_requires_a_separate_warning(db: Mock) -> None:
    with pytest.raises(hidden.HiddenReview) as mismatch:
        hidden.carry_hidden(db.jobs, "new", 1, None)
    db.preview.partial = True
    with pytest.raises(hidden.HiddenReview) as incomplete:
        hidden.carry_hidden(db.jobs, "new", 1, mismatch.value.confirmation)
    assert incomplete.value.all_hidden and incomplete.value.incomplete
    assert incomplete.value.confirmation != mismatch.value.confirmation
    db.execute.assert_not_called()
