"""再構築後の修正候補は名前や抽出番号だけでは一致させない。"""

from dataclasses import replace
from unittest.mock import Mock

import pytest

from app.clients import graph_rematch as matches
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_search import _id
from app.security.permissions import GRAPH_EDIT, GRAPH_PUBLISH, permission_for_route


def _graph(build: str) -> AuthorizedGraph:
    ref = Evidence("d", "v", "c", "原文", ("e",), 1, 1)
    a = AuthorizedNode("k", "KB", build, 1, "a", "A", (ref,), "対象", "primary")
    b = replace(a, item_id=2, title="別の対象")
    return AuthorizedGraph(
        (a, b), (AuthorizedEdge("k", "KB", build, 3, "r", "R", (ref,), 1, 2),), False
    )


def test_compare_sources_and_direction() -> None:
    old = _graph("before")
    new = _graph("after")
    before = matches._unique(old).keys()
    assert len(before & matches._unique(new).keys()) == 3
    a, b = new.nodes
    ref = a.evidence[0]
    renumbered = replace(a, item_id=9, evidence=(replace(ref, row_id=5, chunk_pk=6),))
    assert len(before & matches._unique(AuthorizedGraph((renumbered, b), (), False)).keys()) == 2
    for changed in [
        replace(ref, text="更新"),
        replace(ref, chunk_set_id="new"),
        replace(ref, element_ids=()),
    ]:
        assert (
            len(
                before
                & matches._unique(replace(new, nodes=(replace(a, evidence=(changed,)), b))).keys()
            )
            == 1
        )
    assert (
        len(
            before
            & matches._unique(
                replace(new, edges=(replace(new.edges[0], source_id=2, target_id=1),))
            ).keys()
        )
        == 2
    )
    assert len(before & matches._unique(replace(new, nodes=(a, b, renumbered))).keys()) == 1


def test_ambiguity_is_not_resolved_by_read_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        matches,
        "_head",
        Mock(return_value={"build_id": "new", "generation": 2, "config_digest": "a"}),
    )
    monkeypatch.setattr(
        matches, "_fetch_one", Mock(return_value={"build_id": "old", "config_digest": "a"})
    )
    monkeypatch.setattr(matches, "_read", Mock(return_value=replace(_graph("new"), partial=True)))
    result = matches.rematch(Mock())
    assert not result.items and result.partial
    with pytest.raises(BuildConflict):
        matches.review_ids(Mock())
    assert permission_for_route(
        "GET", "/knowledge-bases/{knowledge_base_id}/graph/governance/rematch"
    ) == frozenset({GRAPH_EDIT, GRAPH_PUBLISH})


@pytest.mark.parametrize(
    "case",
    [
        "published",
        "existing",
        "changed_config",
        "expired",
        "limit",
        "merge",
        "bad_proof",
        "changed_source",
    ],
)
def test_only_prior_published_edits_can_be_suggested(
    case: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.clients.graph_authorized import MAX_EVIDENCE_ROWS, _Budget
    from app.schemas.graph_governance import GraphEdit

    head = dict(
        build_id="new",
        generation=2,
        config_digest="digest",
        latest_json="{}",
        latest_revision=2,
        latest_digest="new",
    )
    monkeypatch.setattr(matches, "_head", Mock(return_value=head))
    monkeypatch.setattr(
        matches,
        "_fetch_one",
        Mock(
            return_value={
                "build_id": "old",
                "config_digest": "other" if case == "changed_config" else "digest",
            }
        ),
    )
    config = Mock()
    config.config.publication = "manual"
    monkeypatch.setattr(matches, "_settings", Mock(return_value=config))

    def read(
        conn: object,
        kb: str,
        filters: object,
        budget: _Budget,
        *,
        original: bool,
        previous_build: str | None = None,
    ) -> AuthorizedGraph:
        assert original
        assert budget.remaining == MAX_EVIDENCE_ROWS + 1
        budget.remaining -= MAX_EVIDENCE_ROWS
        if case == "limit":
            budget.remaining = 0
        if case == "expired" and previous_build:
            return AuthorizedGraph((), (), False)
        if case == "changed_source" and not previous_build:
            now = _graph("new")
            a, b = now.nodes
            return replace(
                now, nodes=(replace(a, evidence=(replace(a.evidence[0], text="更新"),)), b)
            )
        return _graph(previous_build or "new")

    monkeypatch.setattr(matches, "_read", read)

    def edits(
        jobs: object, build: str, keys: list[tuple[str, int]], *, published: bool
    ) -> dict[tuple[str, int], GraphEdit]:
        assert published == (build == "old")
        if ("n", 1) in keys and (published or case == "existing"):
            if case == "merge":
                return {("n", 1): GraphEdit(merge_into="n_" + "a" * 64)}
            from app.rag.graph_search import _id
            from app.schemas.graph_governance import AliasProof

            source = _id(_graph("old").nodes[0], "s", "d", "v", "c")
            proof = AliasProof(
                value="原文", source_id=source, scope="document", start=int(case == "bad_proof")
            )
            return {("n", 1): GraphEdit(name="確認済み", aliases=["原文"], alias_proofs=[proof])}
        return {}

    monkeypatch.setattr(matches, "_edits", edits)
    result = matches.rematch(Mock())
    assert result.partial == (case == "limit")
    if case in ("published", "merge", "bad_proof"):
        from app.rag.graph_search import _id

        assert matches.review_ids(Mock()) == {_id(_graph("new").nodes[0], "n", 1)}
    elif case != "limit":
        assert not matches.review_ids(Mock())
    if case == "published":
        assert len(result.items) == 1
        save = result.items[0].request
        assert save.expected_revision == 0 and save.expected_publication == "manual"
        assert save.edit.alias_proofs[0].source_id == _id(
            _graph("new").nodes[0], "s", "d", "v", "c"
        )
        assert save.build_id == "new" and save.edit.name == "確認済み"
    else:
        assert result.items == []


@pytest.mark.parametrize(
    "case,reason",
    [
        ("duplicate", "AMBIGUOUS"),
        ("removed", "MISSING"),
        ("changed", "REVALIDATE"),
        ("config", "CONFIG_CHANGED"),
        ("identifier", "MANUAL_REVIEW"),
        ("superseded", None),
        ("invisible", None),
        ("unreadable_owner", None),
        ("resolved", None),
        ("same", None),
        ("over_limit", "AMBIGUOUS"),
    ],
)
def test_inspection_does_not_apply_conflicts_or_reveal_old_edits(
    case: str, reason: str | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.schemas.graph_governance import GraphEdit, VerifiedIdentifier

    head = dict(
        build_id="new",
        generation=2,
        config_digest="a",
        latest_json="{}",
        latest_revision=2,
        latest_digest="a",
    )
    monkeypatch.setattr(matches, "_head", Mock(return_value=head))
    monkeypatch.setattr(
        matches,
        "_fetch_one",
        Mock(
            return_value={
                "build_id": "old",
                "config_digest": "b" if case == "config" else "a",
            }
        ),
    )
    config = Mock()
    config.config.publication = "manual"
    monkeypatch.setattr(matches, "_settings", Mock(return_value=config))
    old = _graph("old")
    current = _graph("new")
    item = current.nodes[0]
    if case in {"duplicate", "over_limit"}:
        count = 12 if case == "over_limit" else 2
        current = AuthorizedGraph(
            tuple(replace(item, item_id=i + 10) for i in range(count)), (), False
        )
    if case == "removed":
        current = AuthorizedGraph((), (), False)
    if case == "changed":
        current = AuthorizedGraph((replace(item, type_name="別型"),), (), False)
    if case == "invisible":
        old = AuthorizedGraph((), (), False)
    if case == "superseded":
        current = AuthorizedGraph((), (), False)
        old = AuthorizedGraph((), (), False)
    monkeypatch.setattr(matches, "_read", Mock(side_effect=[current, old] * 2))
    edit = GraphEdit(name="以前の修正")
    if case == "unreadable_owner":
        edit.merge_into = "n_" + "5" * 64
    if case == "identifier":
        edit.identifier = VerifiedIdentifier(
            namespace="test", value="旧番号", source_id="s_" + "0" * 64, start=0, confirmed=True
        )

    def edits(
        jobs: object, build: str, keys: list[tuple[str, int]], *, published: bool
    ) -> dict[tuple[str, int], GraphEdit]:
        if ("n", 1) in keys and (published or case == "resolved"):
            return {("n", 1): edit}
        return {}

    monkeypatch.setattr(matches, "_edits", edits)
    result = matches.inspect_rematch(Mock())
    assert bool(result.items) == (case == "same")
    assert [item.reason for item in result.conflicts] == ([reason] if reason else [])
    assert result.review_incomplete == (case == "over_limit")
    if case != "same":
        assert (
            "以前の修正" not in result.model_dump_json()
            and "旧番号" not in result.model_dump_json()
        )
    if reason:
        targets = result.conflicts[0].candidates
        assert (
            len(targets) == min(len(current.nodes), 10)
            if case in {"duplicate", "over_limit"}
            else len(targets) == int(case != "removed")
        )
        assert {t.item_id for t in targets} <= {_id(n, "n", n.item_id) for n in current.nodes}


def test_returning_conflicts_rechecks_the_visible_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    before = matches.Preview(build_id="v", items=[], partial=False)
    after = matches.Preview(build_id="v", items=[], partial=True)
    monkeypatch.setattr(matches, "_match", Mock(side_effect=[before, after]))
    with pytest.raises(BuildConflict):
        matches.inspect_rematch(Mock())


def test_manual_relation_replayed_or_needing_revalidation() -> None:
    from app.clients.graph_conflicts import conflicts
    from app.schemas.graph_governance import GraphEdit

    old, current = _graph("old"), _graph("current")
    edge = replace(old.edges[0], item_id=-1, manual=True)
    old = replace(old, edges=(edge,))
    current = replace(current, edges=(replace(edge, build_id="current"),))
    edits = {("e", -1): GraphEdit(description="手動")}
    matched = {("n", 1): ("n", 1), ("n", 2): ("n", 2)}
    assert conflicts(old, current, edits, edits, matched, changed=False) == ([], False)
    results, limited = conflicts(old, current, edits, {}, matched, changed=False)
    assert not limited and results[0].reason == "REVALIDATE"
    assert results[0].candidates[0].item_id == _id(current.edges[0], "e", -1)


def test_conflict_limit_does_not_return_hidden_or_unbounded_items() -> None:
    from app.clients.graph_conflicts import conflicts
    from app.schemas.graph_governance import GraphEdit

    old = _graph("old")
    nodes = tuple(replace(old.nodes[0], item_id=i) for i in range(101))
    old = replace(old, nodes=nodes, edges=())
    items, limited = conflicts(
        old,
        AuthorizedGraph((), (), False),
        {("n", n.item_id): GraphEdit() for n in nodes},
        {},
        {},
        changed=False,
    )
    assert limited and len(items) == 100
    assert all(not item.candidates for item in items)


@pytest.mark.parametrize("count", [1, 2])
def test_candidate_edits_do_not_prove_the_identity_of_the_old_item(count: int) -> None:
    from app.clients.graph_conflicts import conflicts
    from app.schemas.graph_governance import GraphEdit

    old = _graph("old")
    current = _graph("new")
    nodes = tuple(replace(current.nodes[0], item_id=i + 5, type_name="別型") for i in range(count))
    current = replace(current, nodes=nodes, edges=())
    items, limited = conflicts(
        old,
        current,
        {("n", 1): GraphEdit(name="旧い訂正")},
        {("n", 5): GraphEdit(name="新しい訂正")},
        {},
        changed=False,
    )
    assert not limited
    assert [c.has_revision for c in items[0].candidates] == [True] + [False] * (count - 1)
    assert "訂正" not in items[0].model_dump_json()
