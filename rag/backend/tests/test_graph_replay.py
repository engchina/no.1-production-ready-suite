"""公開済みの修正に限り、照合できた現行版の項目へ一度だけ引き継ぐ。"""

import json
from unittest.mock import Mock, call

import pytest

from app.clients import graph_replay as replay
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_rematch import Match, Preview
from app.schemas.graph_governance import GraphEdit, SaveEdit, VerifiedIdentifier


def _match(n: int, edit: GraphEdit, kind: str = "n") -> Match:
    return Match(
        label="合成",
        target_id=n,
        request=SaveEdit(
            item_id=kind + "_" + f"{n:064x}",
            build_id="new",
            expected_revision=0,
            expected_publication="manual",
            edit=edit,
        ),
    )


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    db = Mock()
    db.preview = Preview(build_id="new", items=[], partial=False)
    db.query.return_value = {"total": 1}
    db.read.return_value.partial = False
    db.config.mode = "strict"
    db.rematch.return_value = db.preview
    for name, handler in {
        "_fetch_one": db.query,
        "_executemany": db.write,
        "_execute": db.control,
        "_read": db.read,
        "_check_types": db.validate,
        "rematch": db.rematch,
    }.items():
        monkeypatch.setattr(replay, name, handler)
    return db


def test_ordinary_edits_keep_both_kinds_but_no_hidden_or_identity(db: Mock) -> None:
    db.jobs.kb_id, db.jobs.actor = "k", "editor"
    proof = VerifiedIdentifier(
        namespace="id", source_id="s_" + "b" * 64, value="a", start=0, confirmed=True
    )
    db.preview.items.extend(
        [
            _match(1, GraphEdit(name="変更", aliases=["別名"])),
            _match(2, GraphEdit(description="関係の説明"), "e"),
            _match(3, GraphEdit(hidden=True), "e"),
            _match(4, GraphEdit(merge_into="n_" + "a" * 64)),
            _match(5, GraphEdit(identifier=proof)),
        ]
    )
    db.query.return_value = {"total": 4}
    replay.carry_edits(db.jobs, "new", 1, db.config)
    rows = db.write.call_args.args[2]
    assert [(r["kind"], r["item"], r["job"]) for r in rows] == [("n", 1, "new"), ("e", 2, "new")]
    assert json.loads(rows[0]["payload"])["aliases"] == ["別名"]
    assert json.loads(rows[1]["payload"])["description"] == "関係の説明"
    assert db.jobs._event.call_args_list == [
        call("new", "EDITS_INHERITED"),
        call("new", "EDITS_REVIEW_REQUIRED"),
    ]
    db.validate.assert_not_called()


@pytest.mark.parametrize("conflict", [True, False])
def test_strict_check_sees_all_types_and_only_rolls_back_the_typed_edits(
    db: Mock, conflict: bool
) -> None:
    db.preview.items.extend(
        [
            _match(1, GraphEdit(name="名称")),
            _match(2, GraphEdit(type_id="type")),
            _match(3, GraphEdit(type_id="relation"), "e"),
        ]
    )
    db.query.return_value = {"total": 3}
    if conflict:
        db.validate.side_effect = BuildConflict
    replay.carry_edits(db.jobs, "new", 1, db.config)
    assert [[r["item"] for r in c.args[2]] for c in db.write.call_args_list] == [[1], [2, 3]]
    db.validate.assert_called_once()
    assert ("ROLLBACK TO" in db.control.call_args.args[1]) == conflict
    assert (call("new", "EDITS_REVIEW_REQUIRED") in db.jobs._event.call_args_list) == conflict


@pytest.mark.parametrize("case", ["partial", "switched", "old", "existing", "empty"])
def test_no_partial_or_stale_replay(db: Mock, case: str) -> None:
    item = _match(1, GraphEdit(name="変更"))
    db.preview.items.append(item)
    if case == "partial":
        db.preview.partial = True
    if case == "switched":
        db.preview.build_id = "other"
    if case == "old":
        item.request.build_id = "old"
    if case == "existing":
        item.request.expected_revision = 1
    if case == "empty":
        db.query.return_value = {"total": 0}
    if case in ("partial", "empty"):
        replay.carry_edits(db.jobs, "new", 1, db.config)
    else:
        with pytest.raises(BuildConflict):
            replay.carry_edits(db.jobs, "new", 1, db.config)
    db.write.assert_not_called()


@pytest.mark.parametrize(
    ("partial", "restored", "event"),
    [
        (False, 1, "EDITS_INHERITED"),
        (False, 0, "EDITS_REVIEW_REQUIRED"),
        (True, 1, "EDITS_REVIEW_REQUIRED"),
    ],
)
def test_manual_only_counts_completed_relations(
    db: Mock, monkeypatch: pytest.MonkeyPatch, partial: bool, restored: int, event: str
) -> None:
    from app.clients.graph_manual_replay import Manual

    def match(jobs: object, *, manual: list[Manual]) -> Preview:
        manual.append(db.candidate)
        return Preview(build_id="new", items=[], partial=partial)

    db.rematch.side_effect = match
    db.restore.return_value = restored
    monkeypatch.setattr(replay, "restore", db.restore)
    replay.carry_edits(db.jobs, "new", 1, db.config)
    if partial:
        db.restore.assert_not_called()
    else:
        db.restore.assert_called_once_with(db.jobs, "new", db.config, [db.candidate])
    db.jobs._event.assert_called_once_with("new", event)
