"""公開対象外の人工の下書きと、非表示の復元を独立に確認する。"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.api.routes import knowledge_graph_builds as api
from app.clients import graph_draft_review as review
from app.clients.graph_hidden import HiddenReview
from app.clients.graph_job_store import BuildConflict


def test_only_authorized_items_and_their_revisions_affect_confirmation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    node = dict(build_id="old", item_id=1, item_kind="n", revision=1)
    edge = dict(build_id="old", item_id=2, item_kind="e", revision=2, source_id=1, target_id=3)
    rows = Mock(return_value=[node, edge])
    read = Mock(
        return_value=SimpleNamespace(nodes=[SimpleNamespace(item_id=1)], edges=[], partial=False)
    )
    monkeypatch.setattr(review, "_fetch_all", rows)
    monkeypatch.setattr(review, "_read", read)
    jobs = Mock(kb_id="a", actor="reviewer")
    token = review.draft_token(jobs, "new", 3)
    assert token and read.call_args.kwargs["only"] == ({1, 3}, {2})
    assert read.call_args.kwargs["previous_build"] == "old"
    assert read.call_args.kwargs["original"]
    edge["revision"] = 3
    assert review.draft_token(jobs, "new", 3) == token
    node["revision"] = 2
    assert review.draft_token(jobs, "new", 3) != token
    node["revision"] = 1
    assert review.draft_token(jobs, "different", 3) != token
    jobs.actor = "other"
    assert review.draft_token(jobs, "new", 3) != token
    read.return_value.nodes = []
    assert review.draft_token(jobs, "new", 3) is None
    read.return_value.partial = True
    with pytest.raises(BuildConflict):
        review.draft_token(jobs, "new", 3)
    read.reset_mock()
    rows.return_value = []
    assert review.draft_token(jobs, "new", 3) is None
    read.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("both", [False, True])
async def test_single_review_for_all_risks_and_changed_risk_conflicts(
    monkeypatch: pytest.MonkeyPatch, both: bool
) -> None:
    hidden = HiddenReview("b" * 64, all_hidden=True) if both else None
    run = AsyncMock(side_effect=review.DraftReview("a" * 64, hidden))
    monkeypatch.setattr(api, "_run", run)
    response = await api.publish_build("kb", "new")
    assert isinstance(response.data, api.HiddenReviewRequired)
    assert response.data.draft_confirmation == "a" * 64
    assert response.data.restore_confirmation == ("b" * 64 if both else None)
    assert response.data.all_hidden is both
    with pytest.raises(HTTPException) as err:
        await api.publish_build("kb", "new", api.RestoreConfirmation(acknowledge_drafts="c" * 64))
    assert err.value.status_code == 409
