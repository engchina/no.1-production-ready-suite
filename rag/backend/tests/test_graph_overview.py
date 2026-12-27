"""公開版と現時点の差分。過去の出典が非公開なら件数を返さない。"""

import json
from datetime import UTC, datetime
from unittest.mock import Mock

import pytest

from app.clients import graph_overview as service
from app.clients.graph_diff import diff_blocked
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.graph_overview import GraphOverview, PublishedGraph, member_digests, member_key
from app.security.permissions import GRAPH_ACTIONS, permission_for_route


@pytest.fixture
def diff(monkeypatch: pytest.MonkeyPatch) -> Mock:
    control = Mock()
    control.state.return_value = None
    control.execution.return_value.result_digest = "result"
    monkeypatch.setattr(service, "diff_state", control.state)
    monkeypatch.setattr(service, "execution", control.execution)
    return control


def _row(member: str, version: str = "v1", source: str = "doc") -> dict[str, object]:
    return {
        "member_id": member,
        "source_id": source,
        "chunk_set_id": version,
        "fingerprint": "digest",
    }


def test_management_only_and_order_independent_manifest() -> None:
    assert permission_for_route(
        "GET", "/knowledge-bases/{knowledge_base_id}/graph/overview"
    ) == frozenset(GRAPH_ACTIONS)
    rows = [_row("a"), _row("b"), _row("a", "v2")]
    previous = member_digests(rows)
    assert len(previous) == 2
    assert previous == member_digests(list(reversed(rows)))
    assert previous != member_digests(rows[:2])
    assert "doc" not in str(previous) and "digest" not in str(previous)


@pytest.mark.parametrize(
    ("restricted", "keys", "reason", "counts"),
    [
        (False, [_row("a", "v2"), _row("c")], ["MEMBERSHIP", "CONTENT"], (1, 1, 1)),
        (True, [_row("a", "v2"), _row("b")], ["CONTENT"], (0, 0, 1)),
        (True, [_row("a"), _row("b"), _row("c")], ["MEMBERSHIP"], (1, 0, 0)),
        (True, [_row("a"), _row("b", source="other")], ["MANIFEST"], (None, None, None)),
        (True, [_row("a")], ["MANIFEST"], (None, None, None)),
    ],
)
def test_counts_require_access_to_original_sources(
    restricted: bool,
    keys: list[dict[str, object]],
    reason: list[str],
    counts: tuple[int | None, ...],
) -> None:
    old = member_digests([_row("a"), _row("b")])
    token = set_audit_request_context(
        AuditRequestContext(
            user_uuid="actor", allowed_knowledge_base_ids=frozenset({"kb"}) if restricted else None
        )
    )
    result = GraphOverview(document_count=len(keys), ready_count=len(keys), change_reasons=[])
    published = PublishedGraph(
        build_id="b", generation=1, config_revision=1, published_at=datetime.now(UTC)
    )
    try:
        visible = service._compare(result, published, old, member_digests(keys), False)
        assert visible == (counts[0] is not None)
        assert result.change_reasons == reason
        assert (result.added_count, result.removed_count, result.changed_count) == counts
        assert published.document_count == (2 if visible else None)
    finally:
        reset_audit_request_context(token)


def test_old_publication_with_no_snapshot_distinguishes_unknown_from_zero(
    monkeypatch: pytest.MonkeyPatch, diff: Mock
) -> None:
    jobs = Mock()
    jobs.preview.return_value = Mock(
        document_count=2, ready_count=1, generation=1, config_revision=2, manifest_digest="current"
    )
    config = Mock(revision=2)
    monkeypatch.setattr(service, "_settings", Mock(return_value=config))
    monkeypatch.setattr(
        service,
        "_fetch_one",
        Mock(
            side_effect=[
                {"revision": 2},
                None,
                {
                    "build_id": "b",
                    "generation": 1,
                    "config_revision": 1,
                    "published_at": datetime.now(UTC),
                    "usage_json": None,
                    "manifest_digest": "old",
                },
            ]
        ),
    )
    result = service.overview(jobs)
    assert result.change_reasons == ["CONFIG", "MANIFEST"]
    assert result.published is not None and result.published.node_count is None
    assert result.changed_count is None


def test_saved_snapshot_returns_additions_and_counts(
    monkeypatch: pytest.MonkeyPatch, diff: Mock
) -> None:
    jobs = Mock()

    def preview(
        *, capture: list[dict[str, object]] | None = None, archived: bool = False
    ) -> object:
        # アーカイブした KB でも、残っている Graph の状況を読める（#7167）。
        assert archived
        if capture is not None:
            capture.extend([_row("a"), _row("b")])
        return snapshot

    snapshot = Mock(
        document_count=2, ready_count=2, generation=1, config_revision=1, manifest_digest="current"
    )
    jobs.preview.side_effect = preview
    config = Mock(revision=1)
    monkeypatch.setattr(service, "_settings", Mock(return_value=config))
    monkeypatch.setattr(
        service,
        "_fetch_one",
        Mock(
            side_effect=[
                {"revision": 1},
                None,
                {
                    "build_id": "b",
                    "generation": 1,
                    "config_revision": 1,
                    "published_at": datetime.now(UTC),
                    "usage_json": {"member_digests": member_digests([_row("a")])},
                    "manifest_digest": "old",
                },
                {"nodes": 2, "edges": 1},
            ]
        ),
    )
    result = service.overview(jobs)
    assert result.change_reasons == ["MEMBERSHIP"] and result.added_count == 1
    assert result.published and result.published.document_count == 1
    assert (result.published.node_count, result.published.edge_count) == (2, 1)


@pytest.mark.parametrize(
    ("state", "current", "reason"),
    [
        (None, "result", "NOT_BUILT"),
        ({"result_digest": None}, "result", "REBUILD_ONCE"),
        ({"config_revision": 1}, "result", "SETTINGS_CHANGED"),
        ({}, "other", "MODEL_CHANGED"),
        ({}, None, None),
        ({"manifest_digest": "now"}, "result", "NO_CHANGE"),
        # 変更が無くても、失敗か途中の反映が残っていれば続きを進められる。
        ({"manifest_digest": "now", "failed_members": '["x"]'}, "result", None),
        ({"manifest_digest": "now", "unfinished": 1}, "result", None),
        ({}, "result", None),
    ],
)
def test_why_changes_cannot_be_applied(
    state: dict[str, object] | None, current: str | None, reason: str | None
) -> None:
    """決定 D-7325（rag/docs/decisions/D-7325-graph-diff.md）を守る。"""
    base: dict[str, object] = {
        "config_revision": 2,
        "manifest_digest": "old",
        "result_digest": "result",
        "failed_members": None,
        "unfinished": 0,
    }
    assert (
        diff_blocked(
            None if state is None else base | state,
            revision=2,
            manifest="now",
            result_digest=current,
        )
        == reason
    )


def test_failed_files_are_named_only_while_they_belong(
    monkeypatch: pytest.MonkeyPatch, diff: Mock
) -> None:
    diff.state.return_value = {
        "config_revision": 1,
        "manifest_digest": "now",
        "result_digest": "result",
        "failed_members": json.dumps([member_key("a"), member_key("removed")]),
        "unfinished": 0,
    }
    names = Mock(return_value=[{"file_name": "合成.md"}])
    monkeypatch.setattr(service, "_fetch_all", names)
    result = GraphOverview(document_count=1, ready_count=1, change_reasons=[])
    service._diff(Mock(), result, [_row("a"), _row("b")], 1, "now")
    assert result.failed_files == ["合成.md"] and result.diff_blocked is None
    assert names.call_args.args[2] == {"ids": '["a"]'}


def test_history_and_publication_include_utc_offsets() -> None:
    from zoneinfo import ZoneInfo

    from app.schemas.graph_jobs import GraphBuild

    instant = datetime(2026, 1, 1, 12, 0)
    tokyo = datetime(2026, 1, 1, 21, 0, tzinfo=ZoneInfo("Asia/Tokyo"))
    job = GraphBuild(
        build_id="b",
        state="RUNNING",
        config_revision=1,
        attempt=1,
        actor_uuid="actor",
        created_at=instant,
        started_at=tokyo,
        finished_at=None,
        error_code=None,
    )
    history = json.loads(job.model_dump_json())
    published = PublishedGraph(build_id="b", generation=1, config_revision=1, published_at=instant)
    for value in (
        history["created_at"],
        history["started_at"],
        json.loads(published.model_dump_json())["published_at"],
    ):
        assert datetime.fromisoformat(value) == tokyo
    assert history["finished_at"] is None
