"""合成した手動関係の根拠と両端が一意な場合だけ、元の種別を保って移す。"""

import json
from dataclasses import replace
from unittest.mock import Mock

import pytest

from app.clients import graph_manual_replay as replay
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_rematch import _unique
from app.rag.graph_build_config import EntityType, GraphBuildConfig, RelationType
from app.rag.graph_search import _id
from app.schemas.graph_governance import GraphEdit

REF = Evidence("d", "v", "c", "合成の原文", ("el",), 1, 1)
A = AuthorizedNode("kb", "合成 KB", "old", 1, "x", "始点", (REF,), "合成 A", "primary")
B = replace(A, item_id=2, type_id="y", type_name="終点", title="合成 B")
LINK = AuthorizedEdge("kb", "合成 KB", "old", -1, "r", "合成関係", (REF,), 1, 2, True)
CONFIG = GraphBuildConfig(
    schema_version=1,
    mode="strict",
    entity_types=(EntityType(id="x", name="始点"), EntityType(id="y", name="終点")),
    relation_types=(
        RelationType(id="r", name="合成関係", source_types=("x",), target_types=("y",)),
    ),
)
OLD = AuthorizedGraph((A, B), (LINK,), False)
NEW_A = replace(A, build_id="new", item_id=7, evidence=(replace(REF, row_id=30, chunk_pk=40),))
NEW_B = replace(B, build_id="new", item_id=9)
NEW = AuthorizedGraph((NEW_A, NEW_B), (), False)
EDIT = GraphEdit(description="合成の説明", type_id="r")


def _collect(
    old: AuthorizedGraph = OLD, now: AuthorizedGraph = NEW, edit: GraphEdit | None = EDIT
) -> tuple[list[replay.Manual], set[str]]:
    left, right = _unique(old), _unique(now)
    mapping = {
        left[k][0][1]: right[k][0][1] for k in left.keys() & right.keys() if left[k][0][0] == "n"
    }
    review: set[str] = set()
    items: list[replay.Manual] = []
    replay.collect(old, now, mapping, {("e", -1): edit} if edit else {}, review, items)
    return items, review


def test_recreate_with_current_source_only(monkeypatch: pytest.MonkeyPatch) -> None:
    items, _ = _collect()
    assert len(items) == 1
    current = items[0].edge
    assert (current.source_id, current.target_id, current.build_id) == (7, 9, "new")
    assert not _collect(now=replace(NEW, edges=(current,)))[1]
    jobs = Mock(kb_id="kb", actor="actor")
    write = Mock()
    monkeypatch.setattr(replay, "_snapshot", Mock(return_value=NEW))
    monkeypatch.setattr(replay, "_executemany", write)
    assert replay.restore(jobs, "new", CONFIG, items) == 1
    (row,) = write.call_args.args[2]
    assert (row["kb"], row["job"], row["item"], row["src"], row["tgt"]) == ("kb", "new", -1, 7, 9)
    payload = json.loads(row["payload"])
    assert payload["origin"] == "manual"
    (proof,) = payload["evidence"]
    assert (proof["row_id"], proof["chunk_pk"]) == (30, 40)
    assert REF.text not in row["payload"]
    assert json.loads(row["edit"])["description"] == EDIT.description


@pytest.mark.parametrize(
    "case",
    [
        "duplicate",
        "prior_duplicate",
        "changed_text",
        "changed_source",
        "denied",
        "draft",
        "hidden",
        "other_kb",
        "unverified",
        "missing",
    ],
)
def test_unsafe_or_unpublished_relationships_are_excluded(case: str) -> None:
    old, now = OLD, NEW
    edit: GraphEdit | None = EDIT
    if case == "duplicate":
        now = replace(now, nodes=(*now.nodes, replace(NEW_A, item_id=20)))
    elif case == "prior_duplicate":
        old = replace(old, nodes=(*old.nodes, replace(A, item_id=4)))
    elif case == "changed_text":
        now = replace(now, nodes=(replace(NEW_A, evidence=(replace(REF, text="変更"),)), NEW_B))
    elif case == "changed_source":
        now = replace(
            now, nodes=(replace(NEW_A, evidence=(replace(REF, chunk_set_id="v2"),)), NEW_B)
        )
    elif case == "denied":
        old = replace(old, edges=())
    elif case == "draft":
        edit = None
    elif case == "hidden":
        edit = GraphEdit(hidden=True)
    elif case == "other_kb":
        now = replace(now, nodes=tuple(replace(n, knowledge_base_id="other") for n in now.nodes))
    elif case == "unverified":
        old = replace(old, edges=(replace(LINK, evidence=(replace(REF, element_ids=()),)),))
    else:
        now = replace(now, nodes=(NEW_A,))
    items, review = _collect(old, now, edit)
    assert not items
    if case in ("denied", "draft", "hidden", "other_kb"):
        assert not review
    else:
        assert review <= {_id(n, "n", n.item_id) for n in now.nodes} and review


@pytest.mark.parametrize(
    "case",
    [
        "extracted",
        "hidden_extracted",
        "direction",
        "endpoint",
        "merged",
        "other_kb",
        "conflict",
        "limit",
    ],
)
def test_validate_after_type_changes_and_visibility(
    case: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    items, review = _collect()
    assert review == {_id(NEW_A, "n", 7)}
    visible = original = NEW
    if case in ("extracted", "hidden_extracted"):
        original = replace(NEW, edges=(replace(items[0].edge, item_id=12, manual=False),))
        if case == "extracted":
            visible = original
    elif case == "direction":
        items = [
            replace(
                items[0], edge=replace(items[0].edge, source_id=9, target_id=7, evidence=(REF,))
            )
        ]
    elif case == "endpoint":
        visible = replace(NEW, nodes=(NEW_A, replace(NEW_B, type_id="x")))
    elif case == "merged":
        visible = replace(NEW, nodes=(NEW_A, replace(NEW_B, merge_into=_id(NEW_A, "n", 7))))
    elif case == "other_kb":
        items = [replace(items[0], edge=replace(items[0].edge, knowledge_base_id="other"))]
    elif case == "conflict":
        items.append(replace(items[0], edge=replace(items[0].edge, item_id=-2)))
    snapshot = Mock(side_effect=BuildConflict if case == "limit" else [visible, original])
    write = Mock()
    monkeypatch.setattr(replay, "_snapshot", snapshot)
    monkeypatch.setattr(replay, "_executemany", write)
    assert replay.restore(Mock(kb_id="kb"), "new", CONFIG, items) == 0
    write.assert_not_called()
