"""管理用の比較と、生成前の辞書の確認を分ける。"""

from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from app.rag import graph_binding_check as check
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
