"""合成の関係と原文で、追加の費用と審査候補の境界を確認する。"""

import json
from hashlib import sha256
from unittest.mock import Mock

import pytest

from app.clients import graph_dispatch as gate
from app.clients import graph_publication
from app.clients import graph_relation_map as mapper
from app.clients.graph_build_inputs import GraphInputs
from app.clients.graph_job_store import BuildConflict
from app.rag.graph_build_config import EntityType, GraphBuildConfig, RelationType
from app.rag.graph_source_evidence import GraphSourceScope
from app.rag.graph_type_policy import Entity, Relation, review_types
from app.schemas.document import DocumentChunkView
from app.schemas.graph_jobs import BuildConfirmation

_SCOPE = GraphSourceScope(None, "k", "j", "OWNER", "RAG_G_" + "F" * 20 + "_S", 1)
_TEXT = "甲部は乙品の開発を担当します。"


def sample(
    *,
    reverse: bool = False,
    directed: bool = True,
    known: bool = False,
    size: int = 1,
    text: str = _TEXT,
) -> tuple[
    GraphInputs,
    list[dict[str, object]],
    list[Entity],
    list[Relation],
    dict[tuple[str, int], list[dict[str, object]]],
]:
    cfg = GraphBuildConfig(
        schema_version=1,
        mode="strict",
        entity_types=(EntityType(id="a", name="部署"), EntityType(id="b", name="製品")),
        relation_types=(
            RelationType(
                id="r", name="担当", source_types=("a",), target_types=("b",), directed=directed
            ),
        ),
    )
    chunk = DocumentChunkView.model_construct(
        chunk_id="c", document_id="d", metadata={"chunk_set_id": "v"}, text=text
    )
    inputs = GraphInputs(None, {("d", "v"): 1}, [chunk], cfg)
    raw: list[dict[str, object]] = [
        {"entity_id": 1, "entity_title": "甲部"},
        {"entity_id": 2, "entity_title": "乙品"},
    ]
    entities = [Entity(_SCOPE, 1, "部署"), Entity(_SCOPE, 2, "製品")]
    a, b = (2, 1) if reverse else (1, 2)
    relations = [Relation(_SCOPE, i, "担当" if known else None, a, b) for i in range(10, 10 + size)]
    refs: dict[tuple[str, int], list[dict[str, object]]] = {
        ("E", e.key): [
            {
                "document_id": "d",
                "chunk_set_id": "v",
                "chunk_id": "c",
                "row_id": 1,
                "text_sha256": sha256(text.encode()).hexdigest(),
            }
        ]
        for e in relations
    }
    return inputs, raw, entities, relations, refs


def batch(
    *,
    reverse: bool = False,
    directed: bool = True,
    known: bool = False,
    size: int = 1,
    text: str = _TEXT,
) -> mapper._Batch | None:
    inputs, raw, entities, relations, refs = sample(
        reverse=reverse, directed=directed, known=known, size=size, text=text
    )
    return mapper._batch(
        _SCOPE,
        inputs,
        raw,
        entities,
        relations,
        refs,
        review_types(_SCOPE, inputs.config, entities, relations),
    )


@pytest.mark.parametrize("first", ["甲部", "乙品"])
def test_repeated_endpoint_in_one_verified_chunk(first: str) -> None:
    text = first + "前" * 1300 + _TEXT
    proposed = batch(text=text)
    assert proposed is not None
    assert proposed.items[0]["text"] == "前" * 160 + _TEXT
    assert proposed.verify(json.dumps({"matches": [{"item": 1, "type": 1, "quote": _TEXT}]})) == {
        1: 1
    }
    replay = batch(text=text)
    assert replay is not None and replay.digest == proposed.digest


def test_excerpt_preserves_existing_context_and_never_joins_distant_mentions() -> None:
    text = "前" * 200 + _TEXT + "後" * 1300
    assert mapper._excerpt(text, "甲部", "乙品") == text[40:1240]
    exact = "乙品" + "中" * 1196 + "甲部"
    assert mapper._excerpt("前" * 300 + exact, "甲部", "乙品") == exact
    assert batch(text="乙品" + "中" * 1197 + "甲部") is None
    assert mapper._excerpt("甲" * 1201 + "乙", "甲" * 1201, "乙") is None


def test_review_uses_original_item_numbers(monkeypatch: pytest.MonkeyPatch) -> None:
    inputs, raw, entities, relations, refs = sample(size=2)
    text = "甲部" + "前" * 1300 + _TEXT
    inputs.chunks.append(inputs.chunks[0].model_copy(update={"chunk_id": "other", "text": text}))
    refs["E", 10][0].update(
        chunk_id="other", row_id=2, text_sha256=sha256(text.encode()).hexdigest()
    )
    review = review_types(_SCOPE, inputs.config, entities, relations)
    args = (_SCOPE, inputs, raw, entities, relations, refs, review)
    old = mapper._batch(*args, extract=mapper._legacy_excerpt)
    new = mapper._batch(*args)
    assert old and old.edges == [11]
    assert new and new.edges == [10, 11]
    usage = {"relation_mapping_pairs": [[1, 1]], "relation_mapping_digest": old.digest}
    monkeypatch.setattr(mapper, "_fetch_one", Mock(return_value={"usage_json": usage}))
    assert mapper.approved_proposals(Mock(), *args) == {11: "r"}
    usage["relation_mapping_digest"] = new.digest
    assert mapper.approved_proposals(Mock(), *args) == {10: "r"}
    usage["relation_mapping_digest"] = "0" * 64
    assert mapper.approved_proposals(Mock(), *args) == {}


def test_scope_and_limits() -> None:
    assert batch(known=True) is None
    assert batch(reverse=True) is None
    assert batch(reverse=True, directed=False)
    assert batch(text="甲部の記述のみ。") is None
    large = batch(size=31)
    assert large and len(large.edges) == 24 and len(large.prompt.encode()) <= 30000


@pytest.mark.parametrize(
    "override",
    [
        {"item": 2},
        {"item": True},
        {"quote": "甲部"},
        {"quote": "甲部と乙品"},
        {"type": 2},
        {"type": "1"},
        {"label": "別の型"},
    ],
)
def test_reject_unverified_matches(override: dict[str, object]) -> None:
    data = batch()
    assert data
    match = {"item": 1, "type": 1, "quote": _TEXT}
    for answers in [[match | override], [match, match]]:
        with pytest.raises(ValueError):
            data.verify(json.dumps({"matches": answers}))


@pytest.mark.parametrize("explicit", [True, False])
def test_mapping_needs_separate_confirmation(
    monkeypatch: pytest.MonkeyPatch, explicit: bool
) -> None:
    policy = gate.Execution(
        {"model": "a"}, {"model": "b"}, False, "b" * 64, relation_mapping_max_calls=1
    )
    monkeypatch.setattr(gate, "execution", lambda _: policy)
    jobs = Mock()
    jobs.enqueue.side_effect = BuildConflict
    request = BuildConfirmation(
        request_key="a",
        manifest_digest="a" * 64,
        config_revision=1,
        generation=0,
        policy_digest=policy.digest,
        accept_unknown_cost=True,
        accept_relation_mapping=explicit,
    )
    with pytest.raises(BuildConflict):
        gate.prepare(jobs, request)
    jobs.enqueue.assert_called_once_with(request, available=explicit)


@pytest.mark.parametrize("state", ["ok", "denied", "known", "timeout", "invalid", "empty"])
def test_once_and_recheck(monkeypatch: pytest.MonkeyPatch, state: str) -> None:
    inputs, raw, entities, relations, refs = sample(known=state == "known")
    review = review_types(_SCOPE, inputs.config, entities, relations)
    monkeypatch.setattr(mapper, "load_graph_inputs", Mock(return_value=inputs))
    monkeypatch.setattr(
        graph_publication, "_extracted", Mock(return_value=(raw, entities, relations, refs, review))
    )
    reserve = Mock(return_value=int(state != "denied"))
    monkeypatch.setattr(mapper, "_execute_count", reserve)
    matches = [] if state == "empty" else [{"item": 1, "type": 1, "quote": _TEXT}]
    call = Mock(
        return_value={"proposal": "[]" if state == "invalid" else json.dumps({"matches": matches})}
    )
    if state == "timeout":
        call.side_effect = TimeoutError
    monkeypatch.setattr(mapper, "_fetch_one", call)
    conn = Mock()
    if state == "denied":
        with pytest.raises(BuildConflict):
            mapper.suggest(conn, _SCOPE, "token", "digest", {})
        call.assert_not_called()
        return
    mapper.suggest(conn, _SCOPE, "token", "digest", {})
    assert call.call_count == int(state != "known")
    first = reserve.call_args_list[0].args[2]
    assert first["expected"] == 0
    usage = json.loads(reserve.call_args.args[2]["payload"])
    assert _TEXT not in str(usage)
    assert usage["relation_mapping_status"] == {
        "ok": "PROPOSED",
        "known": "NO_CANDIDATES",
        "empty": "NO_MATCH",
    }.get(state, "FAILED")
    assert usage["relation_mapping_calls"] == call.call_count
    if state == "ok":
        call.return_value = {"usage_json": usage}
        assert mapper.approved_proposals(
            conn, _SCOPE, inputs, raw, entities, relations, refs, review
        ) == {10: "r"}
        refs["E", 10][0]["text_sha256"] = "0" * 64
        assert (
            mapper.approved_proposals(conn, _SCOPE, inputs, raw, entities, relations, refs, review)
            == {}
        )


@pytest.mark.parametrize("permission", ["current", "revoked", "changed", "inactive"])
def test_redact_suggestions(monkeypatch: pytest.MonkeyPatch, permission: str) -> None:
    from app.clients import graph_job_store as store
    from app.schemas.graph_jobs import estimate

    rows: list[dict[str, object]] = [
        dict(member_id="a", source_id="a", chunk_set_id="v", fingerprint="a")
    ]
    digest = estimate(
        "k", rows, revision=1, generation=0, busy=False, available=False
    ).manifest_digest
    if permission == "revoked":
        rows[0]["source_id"] = None
    if permission == "changed":
        rows[0]["chunk_set_id"] = "next"
    read = Mock(return_value=rows)
    monkeypatch.setattr(store, "_fetch_all", read)
    monkeypatch.setattr(store, "_with_tenant_bind", lambda r: r)
    monkeypatch.setattr(store, "_graph_manifest_sql", lambda: "manifest")
    jobs = Mock(kb_id="k", active=permission != "inactive")
    row: dict[str, object] = dict(
        build_id="j",
        state="PUBLISHED",
        config_revision=1,
        attempt=1,
        actor_uuid="u",
        created_at="2026-01-01T00:00:00Z",
        started_at=None,
        finished_at=None,
        error_code=None,
        actual_amount=None,
        currency=None,
        manifest_digest=digest,
        relation_mapping_calls=1,
        relation_mapping_status="PROPOSED",
        relation_mapping_proposed=3,
    )
    builds = store.GraphJobs._views(jobs, [row, row])
    assert read.call_count == int(permission != "inactive")
    for b in builds:
        assert b.relation_mapping_calls == (1 if permission == "current" else None)
        assert b.relation_mapping_status == ("PROPOSED" if permission == "current" else "REDACTED")
        assert b.relation_mapping_proposed == (3 if permission == "current" else None)
