"""Issue #469: SQL の所属スコープと確定した Action rollback。実 Oracle は fixture。"""

from __future__ import annotations

from typing import Any

import pytest
from ontology_release_support import no_auth  # noqa: F401
from test_nl2sql_ontology_capabilities import binding, ready, request

from app.features.nl2sql.ontology_capabilities import ACTION_REGISTRY, RegisteredAction
from app.features.nl2sql.ontology_service import OntologyVersionConflictError


def test_committed_failure_is_terminal_and_new_preview_can_succeed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc, adapter, release, ids = ready(monkeypatch)
    calls = []

    def execute(context: Any, _before: Any, params: Any) -> Any:
        calls.append(params["status"])
        context.update({"Order.status": params["status"]})
        if params["status"] == "CONFIRMED":
            raise ValueError("入力を修正してください。")

    monkeypatch.setitem(
        ACTION_REGISTRY,
        "trusted.approve",
        RegisteredAction(
            lambda before, params: {**before, "Order.status": params["status"]}, execute
        ),
    )
    svc.bind(
        "sales",
        ids["approve"],
        binding(release).model_copy(
            update={"kind": "backend", "implementation_key": "trusted.approve"}
        ),
        "*",
        None,
    )
    preview = svc.preview("sales", ids["approve"], request(release), "preview", None)
    failure = svc.execute("sales", ids["approve"], preview["id"], "execute", None)
    assert failure["status"] == "failed" and failure["changes_applied"] is False
    assert adapter.row == {"ID": 1, "STATUS": "DRAFT"}
    assert adapter.commits == 1
    assert svc.outcome("sales", ids["approve"], preview["id"], None) == {
        "status": "failed",
        "execution": failure,
    }
    for key in ("execute", "retry-other-key"):
        assert svc.execute("sales", ids["approve"], preview["id"], key, None) == failure
    assert calls == ["CONFIRMED"] and adapter.commits == 1
    corrected = request(release).model_copy(update={"parameters": {"status": "APPROVED"}})
    fresh = svc.preview("sales", ids["approve"], corrected, "new-preview", None)
    success = svc.execute("sales", ids["approve"], fresh["id"], "new-execute", None)
    assert success["status"] == "succeeded"
    assert adapter.row["STATUS"] == "APPROVED"
    assert calls == ["CONFIRMED", "APPROVED"]


@pytest.mark.parametrize("lost_ack", [False, True])
def test_failure_record_requires_a_known_commit(
    monkeypatch: pytest.MonkeyPatch, lost_ack: bool
) -> None:
    svc, adapter, release, ids = ready(monkeypatch)

    def fail(context: Any, _before: Any, params: Any) -> Any:
        context.update({"Order.status": params["status"]})
        raise ValueError("業務条件違反")

    monkeypatch.setitem(
        ACTION_REGISTRY,
        "trusted.fail",
        RegisteredAction(lambda before, params: {**before, "Order.status": params["status"]}, fail),
    )
    svc.bind(
        "sales",
        ids["approve"],
        binding(release).model_copy(
            update={"kind": "backend", "implementation_key": "trusted.fail"}
        ),
        "*",
        None,
    )
    preview = svc.preview("sales", ids["approve"], request(release), "preview", None)
    adapter.fail_ack, adapter.fail_commit = lost_ack, not lost_ack
    if lost_ack:
        assert (
            svc.execute("sales", ids["approve"], preview["id"], "execute", None)["status"]
            == "failed"
        )
        assert svc.outcome("sales", ids["approve"], preview["id"], None)["status"] == "failed"
    else:
        with pytest.raises(OntologyVersionConflictError) as exc:
            svc.execute("sales", ids["approve"], preview["id"], "execute", None)
        assert exc.value.code == "ACTION_OUTCOME_UNKNOWN"
        assert svc.outcome("sales", ids["approve"], preview["id"], None) == {"status": "unresolved"}
    assert adapter.row == {"ID": 1, "STATUS": "DRAFT"}
