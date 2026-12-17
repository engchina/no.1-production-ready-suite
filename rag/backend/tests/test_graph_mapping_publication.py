"""型の提案を受け取っても公開と審査を分け、手動関係の根拠条件と混同しない。"""

import json
from dataclasses import replace
from datetime import UTC, datetime
from unittest.mock import Mock

import pytest

from app.clients import graph_governance as gov
from app.clients import graph_publication as pub
from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode, Evidence
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_build_config import EntityType, GraphBuildConfig, RelationType
from app.rag.graph_search import _id
from app.rag.graph_source_evidence import GraphSourceScope
from app.rag.graph_type_policy import Entity, Relation, review_types
from app.schemas.graph_governance import MAPPING_ACTOR, GraphEdit, PublishEdit, SaveEdit
from app.security.permissions import GRAPH_EDIT, GRAPH_PUBLISH

CONFIG = GraphBuildConfig(
    schema_version=1,
    mode="strict",
    entity_types=(EntityType(id="a", name="始点"), EntityType(id="b", name="終点")),
    relation_types=(
        RelationType(id="r", name="関係", source_types=("a",), target_types=("b",)),
        RelationType(id="other", name="逆向き", source_types=("b",), target_types=("a",)),
    ),
)
SCOPE = GraphSourceScope("tenant", "kb", "v", "owner", "source", 1)


@pytest.mark.parametrize(
    "case", ["strict", "guided", "disabled", "none", "no_proposal", "known", "invalid_end"]
)
def test_only_unknown_supported_relations_get_drafts(
    case: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = CONFIG
    if case == "guided":
        config = config.model_copy(update={"mode": "guided"})
    if case == "disabled":
        config = config.model_copy(update={"map_relations": False})
    if case == "none":
        config = config.model_copy(update={"relation_types": ()})
    raw = [{"entity_title": "合成 A"}, {"entity_title": "合成 B"}]
    nodes = [Entity(SCOPE, 1, "始点"), Entity(SCOPE, 2, "終点")]
    edges = [
        Relation(
            SCOPE, 4, "関係" if case == "known" else None, 1, 3 if case == "invalid_end" else 2
        )
    ]
    refs = {("N", 1): [{"row_id": 1}], ("N", 2): [{"row_id": 1}], ("E", 4): [{"row_id": 2}]}
    extracted = (raw, nodes, edges, refs, review_types(SCOPE, config, nodes, edges))
    monkeypatch.setattr(pub, "_extracted", Mock(return_value=extracted))
    proposals = Mock(return_value={} if case == "no_proposal" else {4: "r"})
    monkeypatch.setattr(pub, "approved_proposals", proposals)
    write = Mock()
    monkeypatch.setattr(pub, "_executemany", write)
    jobs = Mock(kb_id="kb")
    drafts = pub._materialize(jobs.conn, SCOPE, Mock(config=config))
    assert proposals.called == (case in ("strict", "guided", "no_proposal"))
    if case not in ("strict", "guided"):
        assert not drafts and write.call_count == (2 if case == "known" else 1)
        return
    assert drafts == {4: "r"}
    payload = json.loads(write.call_args.args[2][0]["payload"])
    assert payload["origin"] == "mapping" and payload["type_id"] is None
    assert ("suggestion" in payload) == (case == "strict")
    assert ("evidence" in payload) == (case == "guided")
    pub._stage_drafts(jobs, "v", drafts)
    _, sql, rows = write.call_args.args
    assert "'REVIEW'" in sql and "NOT EXISTS" in sql
    assert rows[0]["actor"] == MAPPING_ACTOR and json.loads(rows[0]["payload"])["type_id"] == "r"


REF = Evidence("d", "v", "c", "合成の端点", (), 1, 1)
A = AuthorizedNode("kb", "KB", "v", 1, "a", "始点", (REF,), "合成 A", "primary")
B = replace(A, item_id=2, type_id="b", type_name="終点", title="合成 B")
LINK = AuthorizedEdge(
    "kb",
    "KB",
    "v",
    4,
    None,
    None,
    (replace(REF, document_id="d2", text="別の根拠"),),
    1,
    2,
    mapping=True,
)
KEY = _id(LINK, "e", 4)


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    monkeypatch.setattr(
        gov,
        "current_audit_request_context",
        lambda: Mock(graph_actions={GRAPH_EDIT, GRAPH_PUBLISH}),
    )
    data = Mock()
    data.jobs.kb_id = "kb"
    data.jobs.actor = "editor"
    data.settings.return_value.config = CONFIG
    data.head.return_value = dict(
        build_id="v", latest_revision=1, latest_json="{}", latest_digest="d"
    )
    data.read.return_value = AuthorizedGraph((A, B), (LINK,), False)
    records: list[dict[str, object]] = []

    def append(conn: object, sql: str, args: dict[str, object], **kwargs: object) -> None:
        records.insert(
            0,
            dict(
                revision=args["rev"],
                state=args["state"],
                actor_uuid=args["actor"],
                created_at=datetime.now(UTC),
                edit_json=args["payload"],
            ),
        )

    append(
        None,
        "",
        dict(
            rev=1,
            state="REVIEW",
            actor=MAPPING_ACTOR,
            payload=GraphEdit(type_id="r").model_dump_json(),
        ),
    )
    data.write.side_effect = append
    data.history.return_value = records
    data.active.side_effect = lambda *_: next(
        (r for r in records if r["state"] == "PUBLISHED"), None
    )
    for attr, fn in (
        ("_settings", data.settings),
        ("_head", data.head),
        ("_read", data.read),
        ("_fetch_all", data.history),
        ("_fetch_one", data.active),
        ("_execute", data.write),
        ("_check_types", data.check),
        ("release_edge", data.release),
    ):
        monkeypatch.setattr(gov, attr, fn)
    return data


def test_explicit_review_keeps_original_endpoints_and_source(db: Mock) -> None:
    result = gov.governance(db.jobs, KEY)
    assert result.ai_suggested and not result.manual and not result.published
    assert result.relation_label is None and (result.source_label, result.target_label) == (
        A.title,
        B.title,
    )
    assert [r.text for r in result.identifier_sources] == ["別の根拠"]
    approved = gov.governance(
        db.jobs, KEY, PublishEdit(build_id="v", item_id=KEY, expected_revision=1)
    )
    assert approved.published and approved.published.type_id == "r"
    assert not approved.ai_suggested and not approved.manual and not approved.draft
    db.release.assert_not_called()
    db.check.assert_called_once()
    with pytest.raises(BuildConflict):
        gov.governance(
            db.jobs,
            KEY,
            SaveEdit(
                build_id="v",
                item_id=KEY,
                expected_revision=2,
                expected_publication="automatic",
                edit=GraphEdit(),
            ),
        )
    assert db.write.call_count == 1


@pytest.mark.parametrize(
    "case", ["lost", "missing_endpoint", "wrong_direction", "manual", "hidden"]
)
def test_approval_rechecks_authority_type_and_state(db: Mock, case: str) -> None:
    mode = "manual" if case == "manual" else "automatic"
    db.settings.return_value.config = CONFIG.model_copy(update={"publication": mode})
    request = SaveEdit(
        build_id="v",
        item_id=KEY,
        expected_revision=1,
        expected_publication=mode,
        edit=GraphEdit(
            type_id="other" if case == "wrong_direction" else "r", hidden=case == "hidden"
        ),
    )
    if case == "lost":
        db.read.return_value = AuthorizedGraph((A, B), (), False)
        with pytest.raises(KeyError):
            gov.governance(db.jobs, KEY, request)
    elif case in ("missing_endpoint", "wrong_direction"):
        if case == "missing_endpoint":
            db.read.side_effect = [db.read.return_value, AuthorizedGraph((A,), (), False)]
        with pytest.raises(BuildConflict):
            gov.governance(db.jobs, KEY, request)
    else:
        updated = gov.governance(db.jobs, KEY, request)
        assert not updated.ai_suggested
        if case == "manual":
            assert updated.draft and not updated.published
        else:
            assert updated.published and updated.published.hidden
        return
    db.write.assert_not_called()


def test_edit_only_requires_publication_even_in_automatic_mode(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        gov, "current_audit_request_context", lambda: Mock(graph_actions={GRAPH_EDIT})
    )
    saved = gov.governance(
        db.jobs,
        KEY,
        SaveEdit(
            build_id="v",
            item_id=KEY,
            expected_revision=1,
            expected_publication="automatic",
            edit=GraphEdit(type_id="r"),
        ),
    )
    assert saved.draft and saved.draft.type_id == "r" and not saved.published
    db.release.assert_not_called()


async def test_mapping_actor_is_not_looked_up_as_user(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.routes import graph_governance as routes
    from app.schemas.common import ApiResponse
    from app.schemas.graph_governance import Governance

    lookup = Mock(return_value={"editor": "担当者"})
    monkeypatch.setattr(routes, "user_display_names", lookup)
    item = gov.governance(db.jobs, KEY)
    await routes._names(ApiResponse[Governance](data=item))
    assert item.history[0].actor_display_name == "AI"
    lookup.assert_not_called()
    approved = gov.governance(
        db.jobs, KEY, PublishEdit(build_id="v", item_id=KEY, expected_revision=1)
    )
    await routes._names(ApiResponse[Governance](data=approved))
    lookup.assert_called_once_with(["editor"])
    assert [r.actor_display_name for r in approved.history] == ["担当者", "AI"]
    assert MAPPING_ACTOR not in approved.model_dump_json()
