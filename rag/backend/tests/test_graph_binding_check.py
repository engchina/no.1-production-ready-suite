"""管理用の比較と、生成前の辞書の確認を分ける。"""

import json
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from app.rag import graph_binding_check as check
from app.rag import graph_plan as plan
from app.rag import graph_select_ai as ai
from tests.test_graph_select_ai import _POLICY, _graph, _search


def test_structure_mismatch_stops_before_reservation(monkeypatch: pytest.MonkeyPatch) -> None:
    read = Mock(return_value=None)
    reserve = Mock(return_value=True)
    monkeypatch.setattr(ai, "_fetch_one", read)
    outcome = _search(_graph(), reserve=reserve)
    assert outcome.fallback_reason == "unavailable" and outcome.model_calls == 0
    reserve.assert_not_called()
    read.assert_called_once()
    _, sql, params = read.call_args.args
    assert (
        "user_pg_elements" in sql and "user_pg_keys" in sql and "user_pg_edge_relationships" in sql
    )
    assert "user_pg_prop_definitions" in sql and "user_pg_label_properties" in sql
    normalized = " ".join(sql.split())
    assert "profile_name=:profile_name AND status='ENABLED'" in normalized
    assert "FROM user_property_graphs g WHERE g.graph_name=:graph_name" in normalized
    assert (
        "o.object_name=:graph_name AND o.object_type='PROPERTY GRAPH' AND o.status='VALID'"
        in normalized
    )
    for view in (
        "user_pg_keys",
        "user_pg_prop_definitions",
        "user_pg_label_properties",
        "user_pg_edge_relationships",
    ):
        assert f"FROM {view} WHERE graph_name=:graph_name" in normalized
    assert "property_name=:id_column AND data_type='NUMBER'" in normalized
    assert "WHERE x.graph_name=:graph_name AND x.element_name=k.element_name)=1" in normalized
    assert "DBMS_CLOUD_AI.GENERATE" not in sql
    assert (params["vertex_label"], params["edge_label"], params["id_column"]) == (
        "ITEM",
        "LINK",
        "ID",
    )


@pytest.mark.parametrize("valid,matched", [(False, False), (True, False), (True, True)])
def test_compare_only_published_keys(
    monkeypatch: pytest.MonkeyPatch, valid: bool, matched: bool
) -> None:
    monkeypatch.setattr(check, "_ready", lambda *_: valid)
    read = Mock(return_value={"matched": 1} if matched else None)
    monkeypatch.setattr(check, "_fetch_one", read)
    assert check.matches_publication(Mock(), _POLICY) == matched
    if not valid:
        read.assert_not_called()
        return
    _, sql, params = read.call_args.args
    assert params == {"kb": "kb", "job": "v"}
    assert 'GRAPH_TABLE ("OWNER"."DEMO"' in sql
    assert 's."ID" AS src_key,t."ID" AS dst_key' in sql
    assert "rag_kb_graph_heads" in sql and "GROUP BY a,b HAVING SUM(n)<>0" in sql
    assert "chunk_text" not in sql and "GENERATE" not in sql


@pytest.mark.parametrize("key", ["owner", "graph", "vertex_label", "edge_label", "id_column"])
def test_reject_unvalidated_identifiers(monkeypatch: pytest.MonkeyPatch, key: str) -> None:
    ready = Mock()
    monkeypatch.setattr(check, "_ready", ready)
    with pytest.raises(ValidationError):
        check.matches_publication(Mock(), _POLICY.model_copy(update={key: 'UNEXPECTED"'}))
    ready.assert_not_called()


def test_command_does_not_print_configuration(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(
        check, "get_settings", lambda: Mock(graph_select_ai_policy_json="invalid-private-value")
    )
    assert check.main() == 2
    assert "invalid-private-value" not in capsys.readouterr().out


_BINDING = {
    "vertex_object": "VERTICES",
    "edge_object": "EDGES",
    "vertex_key": "NODE_NO",
    "source_column": "FROM_NO",
    "destination_column": "TO_NO",
}


def _configured(binding: object) -> str:
    return json.dumps(dict(_POLICY.model_dump(), binding=binding))


@pytest.mark.parametrize("field", list(_BINDING))
def test_all_binding_fields_required(field: str) -> None:
    for binding in [
        {k: v for k, v in _BINDING.items() if k != field},
        {**_BINDING, field: 'BAD"'},
    ]:
        assert plan._parse(_configured(binding)) is None


@pytest.mark.parametrize(
    "invalid",
    [
        None,
        {},
        {**_BINDING, "destination_column": "FROM_NO"},
        {**_BINDING, "unknown": "PRIVATE_NAME"},
    ],
)
def test_invalid_binding_disables_generation(
    invalid: object, caplog: pytest.LogCaptureFixture
) -> None:
    assert plan._parse(_configured(invalid)) is None
    assert "PRIVATE_NAME" not in caplog.text


def test_ambiguous_binding_is_not_silently_overwritten() -> None:
    valid = _configured(_BINDING)
    assert plan._parse(valid.replace('"binding":', '"binding": null, "binding":')) is None
    assert plan._parse(valid.replace('"FROM_NO"', '"OTHER", "source_column": "FROM_NO"')) is None


def test_source_objects_checked_in_one_query(monkeypatch: pytest.MonkeyPatch) -> None:
    policy = ai.parse_policy(_configured(_BINDING))
    assert ai.parse_policy(policy.model_dump_json()) == policy
    assert ai.parse_policy(_POLICY.model_dump_json()) == _POLICY
    read = Mock(return_value=None)
    reserve = Mock()
    monkeypatch.setattr(ai, "_fetch_one", read)
    outcome = _search(_graph(), policy, reserve)
    assert outcome.fallback_reason == "unavailable" and outcome.model_calls == 0
    reserve.assert_not_called()
    read.assert_called_once()
    _, sql, binds = read.call_args.args
    assert all(binds[name] == value and value not in sql for name, value in _BINDING.items())
    assert "v.object_name=:vertex_object" in sql and "e.object_name=:edge_object" in sql
    assert "k.column_name=:vertex_key" in sql
    assert "r.edge_end='SOURCE' AND r.edge_col_name=:source_column" in sql
    assert "r.edge_end='DESTINATION' AND r.edge_col_name=:destination_column" in sql
    assert "FROM_NO" not in outcome.result.model_dump_json()
    assert not check.matches_publication(Mock(), policy)
    assert read.call_count == 2


@pytest.mark.parametrize("specified", [True, False])
def test_admin_output_discloses_unbound_check_only(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], specified: bool
) -> None:
    raw = _configured(_BINDING) if specified else _POLICY.model_dump_json()
    monkeypatch.setattr(check, "get_settings", lambda: Mock(graph_select_ai_policy_json=raw))
    monkeypatch.setattr(check, "OracleClient", Mock())
    compare = Mock(return_value=True)
    monkeypatch.setattr(check, "matches_publication", compare)
    assert check.main() == 0
    assert bool(compare.call_args.args[1].binding) == specified
    output = capsys.readouterr().out
    assert ("未指定" in output) != specified
    assert all(name not in output for name in _BINDING.values())
