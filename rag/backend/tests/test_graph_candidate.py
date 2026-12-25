"""合成した原文と DB 応答による未公開候補の検査。"""

import json
from typing import Any
from unittest.mock import MagicMock

import pytest

from app.clients.graph_candidate import Candidate, CandidateError, build_candidate
from app.clients.graph_candidate_cleanup import CandidateUnconfirmed
from app.rag.graph_build_config import GraphBuildConfig
from app.schemas.document import DocumentChunkView

CHUNK = DocumentChunkView(
    document_id="doc", chunk_id="c", metadata={"chunk_set_id": "v1"}, text="甲の担当は乙。"
)
STATUS = {
    "kg_status": "READY",
    "graph": {"chunk_count": 1, "entity_count": 2, "relationship_count": 1},
    "failed_llm_extraction_count": 0,
    "failed_llm_summary_count": 0,
    "failed_dml_work_count": 0,
    "failed_chunk_embedding_count": 0,
    "failed_graph_embedding_count": 0,
}


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    conn = MagicMock()
    monkeypatch.setattr("app.clients.graph_candidate.reserve_candidate", conn.reserve)
    conn.reserve.return_value.__enter__.return_value.name = "RAG_G_" + "A" * 20
    cur = conn.cursor.return_value.__enter__.return_value
    cur.fetchone.side_effect = [("OWNER",), (json.dumps(STATUS),), (2, 0), (1, 0)]
    key = {"OWNER": "OWNER", "SOURCE": "RAG_G_" + "A" * 20 + "_S", "SOURCE_ID": 1, "KEY": {"ID": 1}}
    cur.__iter__.return_value = [(json.dumps(key), CHUNK.text, "GRAPH_APPLIED", 1, 128)]
    return conn


def build(db: MagicMock, **kwargs: Any) -> Candidate:
    return build_candidate(
        db,
        tenant_id_hash=kwargs.get("tenant", "tenant"),
        knowledge_base_id="kb",
        build_id="b",
        lease_token="lease",
        versions=kwargs.get("versions", {("doc", "v1"): 1}),
        chunks=kwargs.get("chunks", [CHUNK]),
        config=GraphBuildConfig.model_validate({"schema_version": 1, **kwargs.get("config", {})}),
        generation={"model": "test"},
        embedding={"model": "test"},
    )


@pytest.mark.parametrize("mode", ["automatic", "guided", "strict"])
def test_isolated_build(db: MagicMock, mode: str) -> None:
    result = build(db, config={"mode": mode, "entity_types": [{"id": "a", "name": "種類"}]})
    cur = db.cursor.return_value.__enter__.return_value
    assert (result.fragments, result.entities, result.relationships) == (1, 2, 1)
    assert result.scope.source == result.name + "_S"
    calls = cur.execute.call_args_list
    sql, values = next(c.args for c in calls if "create_knowledge_graph" in c.args[0])
    assert "dml_maintenance=>false" in sql and values[:2] == [result.name, result.scope.source]
    params = json.loads(values[2])
    if mode == "automatic":
        assert "entity_type_list" not in params
    else:
        assert params["entity_type_list"] == ["種類"]
    assert not any("DROP" in c.args[0] for c in calls)
    # 検証を終えた Graph の表に、つながりをたどる定義を付ける（#7167）。
    last = calls[-1].args[0]
    assert f'CREATE PROPERTY GRAPH "{result.name}_P"' in last
    assert f'"AI$GRAPH$ENT_{result.name}"' in last and f'"AI$GRAPH$REL_{result.name}"' in last
    assert cur.executemany.call_args.args[1][0][:5] == (1, CHUNK.text, "doc", "v1", "c")


@pytest.mark.parametrize(
    "args",
    [
        {"versions": {}},
        {"versions": {("doc", "v1"): 1, ("other", "v2"): 1}},
        {"chunks": [CHUNK, CHUNK]},
        {"chunks": [CHUNK.model_copy(update={"metadata": {"chunk_set_id": "v2"}})]},
        {"chunks": [CHUNK.model_copy(update={"text": " "})]},
    ],
)
def test_preflight(db: MagicMock, args: dict[str, Any]) -> None:
    with pytest.raises((CandidateError, ValueError)):
        build(db, **args)
    cur = db.cursor.return_value.__enter__.return_value
    assert all("CREATE" not in c.args[0] for c in cur.execute.call_args_list)


@pytest.mark.parametrize(
    "status",
    [
        {"kg_status": "BUILDING"},
        {"graph": {}},
        {"failed_future_count": 1},
        *[{key: 1} for key in STATUS if key.startswith("failed_")],
    ],
)
def test_status(db: MagicMock, status: dict[str, Any]) -> None:
    cur = db.cursor.return_value.__enter__.return_value
    cur.fetchone.side_effect = [("OWNER",), (json.dumps(STATUS | status),)]
    with pytest.raises(CandidateError):
        build(db)
    assert all("DROP" not in c.args[0].upper() for c in cur.execute.call_args_list)


@pytest.mark.parametrize(
    ("index", "value"), [(0, "{}"), (1, "改変"), (2, "FAILED"), (3, 2), (4, None)]
)
def test_unverified_fragment(db: MagicMock, index: int, value: Any) -> None:
    cur = db.cursor.return_value.__enter__.return_value
    row = list(cur.__iter__.return_value[0])
    row[index] = value
    cur.__iter__.return_value = [row]
    with pytest.raises(CandidateError):
        build(db)


@pytest.mark.parametrize(
    ("entities", "relations"), [((2, 1), (1, 0)), ((2, 0), (1, 1)), ((2, 0), (0, 0))]
)
def test_unsupported(db: MagicMock, entities: tuple[int, int], relations: tuple[int, int]) -> None:
    cur = db.cursor.return_value.__enter__.return_value
    cur.fetchone.side_effect = [("OWNER",), (json.dumps(STATUS),), entities, relations]
    with pytest.raises(CandidateError, match="support"):
        build(db)


@pytest.mark.parametrize("parts", [("甲",), ("甲", "甲"), ("担当は乙。", "甲の")])
def test_incomplete_or_reordered(db: MagicMock, parts: tuple[str, ...]) -> None:
    cur = db.cursor.return_value.__enter__.return_value
    key, _, *rest = cur.__iter__.return_value[0]
    cur.__iter__.return_value = [(key, part, *rest) for part in parts]
    with pytest.raises(CandidateError, match="coverage"):
        build(db)


def test_preexisting_table_is_never_removed(db: MagicMock) -> None:
    cur = db.cursor.return_value.__enter__.return_value
    cur.execute.side_effect = [None, RuntimeError("exists")]
    with pytest.raises(RuntimeError, match="exists"):
        build(db)
    assert cur.execute.call_count == 2


def test_insert_failure_retains_candidate_identifier(db: MagicMock) -> None:
    cur = db.cursor.return_value.__enter__.return_value
    cur.executemany.side_effect = RuntimeError("insert")
    with pytest.raises(CandidateError, match="oracle") as error:
        build(db)
    assert error.value.name.startswith("RAG_G_")


def test_lost_response_preserves_source_for_reconciliation(db: MagicMock) -> None:
    cur = db.cursor.return_value.__enter__.return_value
    cur.execute.side_effect = [None, None, TimeoutError("lost")]
    with pytest.raises(CandidateError, match="creation_unknown") as error:
        build(db)
    assert cur.execute.call_args.args[1][:2] == [error.value.name, error.value.name + "_S"]
    assert cur.execute.call_count == 3


def test_lease_rechecked_before_model_and_return(db: MagicMock) -> None:
    build(db)
    res = db.reserve.return_value.__enter__.return_value
    res.record_source.assert_called_once_with()
    assert res.check_lease.call_count == 2
    db.reserve.assert_called_once_with(
        db,
        tenant_id_hash="tenant",
        knowledge_base_id="kb",
        build_id="b",
        lease_token="lease",
    )


def test_expired_lease_stops_before_model(db: MagicMock) -> None:
    res = db.reserve.return_value.__enter__.return_value
    res.check_lease.side_effect = CandidateUnconfirmed()
    with pytest.raises(CandidateUnconfirmed):
        build(db)
    cur = db.cursor.return_value.__enter__.return_value
    assert all("DROP" not in c.args[0].upper() for c in cur.execute.call_args_list)
    assert not any("create_knowledge_graph" in c.args[0] for c in cur.execute.call_args_list)


def test_multiple_recipes(db: MagicMock) -> None:
    second = CHUNK.model_copy(update={"metadata": {"chunk_set_id": "v2"}})
    versions = {("doc", "v1"): 1, ("doc", "v2"): 1}
    with pytest.raises(CandidateError, match="manifest"):
        build(db, versions=versions)
    db.reserve.assert_not_called()
    cur = db.cursor.return_value.__enter__.return_value
    status = STATUS | {"graph": dict(chunk_count=2, entity_count=2, relationship_count=1)}
    cur.fetchone.side_effect = [("OWNER",), (json.dumps(status),), (2, 0), (1, 0)]
    key, *rest = cur.__iter__.return_value[0]
    cur.__iter__.return_value.append((json.dumps(json.loads(key) | {"KEY": {"ID": 2}}), *rest))
    assert build(db, versions=versions, chunks=[CHUNK, second]).fragments == 2


def test_null_tenant_is_distinct_from_named_tenant(db: MagicMock) -> None:
    result = build(db, tenant=None)
    assert result.scope.tenant_id_hash is None
    assert db.reserve.call_args.kwargs["tenant_id_hash"] is None


def test_property_graph_failure_fails_the_build(db: MagicMock) -> None:
    cur = db.cursor.return_value.__enter__.return_value

    def execute(sql: str, *_: object) -> None:
        if "CREATE PROPERTY GRAPH" in sql:
            raise RuntimeError("ORA-01031")

    cur.execute.side_effect = execute
    with pytest.raises(CandidateError) as caught:
        build(db)
    assert (str(caught.value), caught.value.name) == ("oracle", "RAG_G_" + "A" * 20)


def test_lost_lease_after_verification_does_not_drop_by_name(db: MagicMock) -> None:
    res = db.reserve.return_value.__enter__.return_value
    res.check_lease.side_effect = [None, CandidateUnconfirmed()]
    with pytest.raises(CandidateUnconfirmed):
        build(db)
    cur = db.cursor.return_value.__enter__.return_value
    assert all("DROP" not in c.args[0].upper() for c in cur.execute.call_args_list)


@pytest.mark.parametrize(
    ("text", "parts", "valid"),
    [
        ("甲の担当は乙。\n丙の担当は丁。\n", ("甲の担当は乙。", "丙の担当は丁。"), True),
        ("甲\n\n 乙", ("甲", " 乙"), True),
        ("甲の担当は乙。\n丙の担当は丁。", ("甲の担当は乙。", "の担当は丁。"), False),
        ("甲の担当は乙。\n丙の担当は丁。", ("甲の担当は乙。",), False),
        ("甲\n乙\n甲", ("甲", "甲"), False),
        ("甲の担当は乙。", ("甲の担当は乙。", "甲の担当は乙。"), False),
        ("甲乙丙", ("甲乙", "乙丙"), False),
    ],
)
def test_split_may_drop_only_whitespace(
    db: MagicMock, text: str, parts: tuple[str, ...], valid: bool
) -> None:
    cur = db.cursor.return_value.__enter__.return_value
    key, _, *rest = cur.__iter__.return_value[0]
    cur.__iter__.return_value = [(key, part, *rest) for part in parts]
    graph = {"chunk_count": len(parts), "entity_count": 2, "relationship_count": 1}
    status = json.dumps(STATUS | {"graph": graph})
    cur.fetchone.side_effect = [("OWNER",), (status,), (2, 0), (1, 0)]
    chunks = [CHUNK.model_copy(update={"text": text})]
    if valid:
        assert build(db, chunks=chunks).fragments == len(parts)
    else:
        with pytest.raises(CandidateError, match="coverage"):
            build(db, chunks=chunks)
