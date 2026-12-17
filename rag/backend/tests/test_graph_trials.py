"""試行と提案の認可・費用・原文・回収の境界。"""

from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from pydantic import ValidationError

from app.api.routes import knowledge_graph_trials as api
from app.clients import graph_limits
from app.clients import graph_trial_store as store
from app.clients.graph_job_store import BuildConflict
from app.clients.graph_trial_inputs import _select
from app.main import app
from app.rag.graph_suggestions import Suggestions
from app.schemas.graph_trials import EstimateRequest, TrialConfirmation, TrialEstimate
from app.security.permissions import MENU_KNOWLEDGE_BASES
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient


def _row(doc: str, index: int, text: str) -> dict[str, object]:
    return dict(
        member_id=doc,
        document_id=doc,
        chunk_set_id="v",
        chunk_id=str(index),
        chunk_index=index,
        chunk_text=text,
        available_count=1,
        metadata_json={},
    )


def _estimate() -> TrialEstimate:
    return TrialEstimate(
        operation="suggestions",
        document_ids=["a"],
        digest="0" * 64,
        chunk_count=1,
        characters=5,
        sampled=False,
        config_revision=1,
        extraction_model="m",
        embedding_model=None,
    )


def test_sample_reserves_space_for_each_document() -> None:
    rows = [_row("a", i, "文書") for i in range(6)] + [_row("b", 1, "資料")]
    chunks, sampled = _select(rows, ["a", "b"])
    assert sampled and [c.document_id for c in chunks] == ["a", "b", "a", "a", "a"]
    with pytest.raises(BuildConflict):
        _select(rows, ["a", "b", "c"])
    with pytest.raises(BuildConflict):
        _select([_row("a", 0, "文" * 12001)], ["a"])
    with pytest.raises(BuildConflict):
        _select([_row("a", 1, "文"), {**_row("b", 0, "別名"), "document_id": "a"}], ["a", "b"])


@pytest.mark.parametrize("ids", [[], ["a", "a"], ["a", "b", "c", "d"], [" "]])
def test_documents_are_limited(ids: list[str]) -> None:
    with pytest.raises(ValidationError):
        EstimateRequest(operation="previews", document_ids=ids)


def test_only_verified_names_and_endpoints_are_returned() -> None:
    sample = Mock(estimate=_estimate())
    sample.inputs.chunks = _select([_row("a", 1, "A は B を担当。")], ["a"])[0]
    output = Suggestions.model_validate(
        {
            "entities": [
                {"ref": 1, "title": "A", "type_name": "人物"},
                {"ref": 1, "title": "B", "type_name": "資料"},
                {"ref": 1, "title": "C", "type_name": "部署"},
                {"ref": 9, "title": "B", "type_name": "資料"},
            ],
            "relations": [
                {"ref": 1, "source": 1, "target": 2, "type_name": "担当"},
                {"ref": 2, "source": 1, "target": 2, "type_name": "担当"},
                {"ref": 1, "source": 1, "target": 3, "type_name": "担当"},
            ],
        }
    )
    data = output.verify("t", sample)
    assert [n.title for n in data.entities] == ["A", "B"]
    assert len(data.relations) == 1 and data.truncated
    assert data.relations[0].refs == [1]


def test_no_execution_for_invalid_approval(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(graph_limits, "lock", Mock())
    jobs = Mock(write=True)
    call = Mock(return_value=Mock(estimate=_estimate()))
    monkeypatch.setattr(store, "load", call)
    write = Mock()
    monkeypatch.setattr(store, "_execute", write)
    req = TrialConfirmation(
        document_ids=["a"], request_key="r" * 32, digest="1" * 64, accept_unknown_cost=False
    )
    with pytest.raises(BuildConflict):
        store.reserve(jobs, "suggestions", req)
    call.assert_not_called()
    with pytest.raises(BuildConflict):
        store.reserve(jobs, "suggestions", req.model_copy(update={"accept_unknown_cost": True}))
    write.assert_not_called()
    monkeypatch.setattr(store, "_fetch_one", Mock(return_value={"busy": 1}))
    with pytest.raises(BuildConflict):
        store.reserve(
            jobs,
            "suggestions",
            req.model_copy(update={"accept_unknown_cost": True, "digest": "0" * 64}),
        )
    assert write.call_count == 1 and "UPDATE" in write.call_args.args[1]


@pytest.mark.asyncio
@pytest.mark.parametrize("allowed", [(False,), (True, False)])
async def test_revocation_fails_closed_and_cleans_up(
    monkeypatch: pytest.MonkeyPatch, allowed: tuple[bool, ...]
) -> None:
    trial = Mock()
    trial.sample.estimate.operation = "previews"
    trial.sample.policy.timeout_seconds = 60
    db = Mock()

    async def transaction(operation: Any) -> Any:
        return operation(Mock())

    db._run_transaction = transaction
    monkeypatch.setattr(api, "OracleClient", lambda: db)
    monkeypatch.setattr(api, "_authorized", AsyncMock(side_effect=allowed))
    extract = Mock()
    cleanup = Mock()
    monkeypatch.setattr(api, "extract", extract)
    monkeypatch.setattr(api, "reclaim_candidate", cleanup)
    with pytest.raises(BuildConflict):
        await api._perform(trial)
    assert extract.call_count == len(allowed) - 1
    assert trial.finish.call_args.kwargs == {"success": False}
    assert cleanup.call_count == 1 and cleanup.call_args.kwargs["trial"] is True


def test_reader_cannot_start_or_inspect_trial(monkeypatch: pytest.MonkeyPatch) -> None:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("reader", [MENU_KNOWLEDGE_BASES], knowledge_base_ids=["kb-a"])
    client = AsgiTestClient(app)
    headers = login(client, "reader")
    base = "/api/knowledge-bases/kb-a/graph/"
    assert client.get(base + "trial-documents", headers=headers).status_code == 403
    for method in ("suggestions", "previews", "trial-estimates"):
        assert client.post(base + method, headers=headers, json={}).status_code == 403


@pytest.mark.asyncio
async def test_cleanup_runs_even_when_finish_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    trial = Mock()
    trial.sample.estimate.operation = "previews"
    trial.sample.policy.timeout_seconds = 60
    db = Mock()
    db._run_transaction = AsyncMock(side_effect=BuildConflict)
    monkeypatch.setattr(api, "OracleClient", lambda: db)
    monkeypatch.setattr(api, "_authorized", AsyncMock(return_value=False))
    cleanup = AsyncMock(return_value=False)
    monkeypatch.setattr(api, "_cleanup", cleanup)
    with pytest.raises(BuildConflict):
        await api._perform(trial)
    cleanup.assert_awaited_once_with(trial.kb, trial.id, trial.sample.inputs.tenant_id_hash)


def test_expired_trial_is_checked_for_recovery(monkeypatch: pytest.MonkeyPatch) -> None:
    jobs = Mock(write=True, kb_id="kb", actor="actor")
    expire = Mock()
    monkeypatch.setattr(store, "_execute", expire)
    read = Mock(return_value=[{"build_id": "t", "tenant_id_hash": None}])
    monkeypatch.setattr(store, "_fetch_all", read)
    assert store.pending_cleanup(jobs) == [("t", None)]
    assert "lease_until<=SYSTIMESTAMP" in expire.call_args.args[1]
    assert read.call_args.args[2] == {"kb": "kb", "actor": "actor"}
    assert "CANDIDATE_RECLAIMED" in read.call_args.args[1]


@pytest.mark.parametrize("trial", [False, True])
def test_cleanup_locks_only_selected_ledger(monkeypatch: pytest.MonkeyPatch, trial: bool) -> None:
    from app.clients import graph_candidate_cleanup as cleanup

    monkeypatch.setattr(cleanup, "current_audit_request_context", lambda: Mock(user_uuid="actor"))
    fetch = Mock(return_value={"graph_name": "g"})
    monkeypatch.setattr(cleanup, "_fetch_one", fetch)
    job = cleanup._Job(Mock(), None, "kb", "id", trial)
    assert job.lock() == "g"
    sql = fetch.call_args.args[1]
    assert ("FROM rag_kb_graph_trials b" in sql) == trial
    assert ("FROM rag_kb_graph_builds b" in sql) != trial
    assert ("'DONE','FAILED'" in sql) == trial
    assert ("'FAILED','CANCELLED','STALE'" in sql) != trial
    assert job.recorded("CANDIDATE_RESERVED")
    assert ("FROM rag_kb_graph_trial_events" in fetch.call_args.args[1]) == trial
    assert job.lock("lease") == "g"
    assert "b.lease_until>SYSTIMESTAMP" in fetch.call_args.args[1]


def test_first_suggestion_requires_capability_without_saved_revision(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.clients import graph_dispatch as gate

    settings = Mock(
        graph_allow_unknown_cost=True,
        graph_credential_name="example",
        graph_generation_model="generation",
        oci_genai_embedding_model="embedding",
        graph_generation_region="ap-osaka-1",
        oci_genai_embedding_region="ap-osaka-1",
    )
    jobs = Mock(active=True, kb_id="kb")
    monkeypatch.setattr(gate, "get_settings", lambda: settings)
    fetch = Mock(
        side_effect=[
            {"revision": None},
            {"revision": None},
            None,
            {"revision": None},
            {"available": 1},
        ]
    )
    monkeypatch.setattr(
        graph_limits, "_fetch_one", Mock(side_effect=[None, None, None, {"ready": 1}])
    )
    monkeypatch.setattr(gate, "_fetch_one", fetch)
    assert gate.execution(jobs) is None
    assert gate.execution(jobs, trial="suggestions") is None
    assert "DBMS_VECTOR_CHAIN" in fetch.call_args.args[1]
    assert gate.execution(jobs, trial="suggestions") is not None


def test_running_trial_blocks_full_build(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.clients import graph_job_store as jobs

    monkeypatch.setattr(jobs, "current_audit_request_context", lambda: Mock(user_uuid="actor"))
    fetch = Mock(side_effect=[{"status": "ACTIVE"}, {"rev": 1, "generation": 0, "busy": 1}])
    monkeypatch.setattr(jobs, "_fetch_one", fetch)
    monkeypatch.setattr(jobs, "_fetch_all", Mock(return_value=[]))
    estimate = Mock()
    monkeypatch.setattr(jobs, "estimate", estimate)
    jobs.GraphJobs(Mock(), "kb").preview(available=True)
    sql = fetch.call_args.args[1]
    assert "FROM rag_kb_graph_trials" in sql and "lease_until>SYSTIMESTAMP" in sql
    assert estimate.call_args.kwargs["busy"] is True


@pytest.mark.parametrize("success", [True, False])
@pytest.mark.parametrize("operation", ["suggestions", "previews"])
def test_trial_uses_shared_limits(
    monkeypatch: pytest.MonkeyPatch, success: bool, operation: str
) -> None:
    from typing import cast

    from app.schemas.graph_trials import Operation

    jobs = Mock(write=True, kb_id="kb", actor="actor")
    limits = Mock()
    monkeypatch.setattr(store, "graph_limits", limits)
    monkeypatch.setattr(
        store,
        "load",
        Mock(return_value=Mock(estimate=_estimate().model_copy(update={"operation": operation}))),
    )
    monkeypatch.setattr(store, "_execute", Mock())
    monkeypatch.setattr(store, "_fetch_one", Mock(return_value=None))
    req = TrialConfirmation(
        document_ids=["a"], request_key="r" * 32, digest="0" * 64, accept_unknown_cost=True
    )
    trial = store.reserve(jobs, cast(Operation, operation), req)
    limits.lock.assert_called_once_with(jobs.conn)
    limits.reserve.assert_called_once_with(
        jobs.conn,
        knowledge_base_id="kb",
        build_id=trial.id,
        operation=operation,
        documents=1,
        characters=5,
    )
    monkeypatch.setattr(store, "_execute_count", Mock(side_effect=[0, 1]))
    with pytest.raises(BuildConflict):
        trial.finish(jobs.conn, success=success)
    limits.release.assert_not_called()
    trial.finish(jobs.conn, success=success)
    limits.release.assert_called_once_with(jobs.conn, knowledge_base_id="kb", build_id=trial.id)


def test_exhausted_trial_limit_blocks_estimate_and_execution(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    jobs = Mock(write=True, kb_id="kb", actor="actor")
    monkeypatch.setattr(store, "load", Mock(return_value=Mock(estimate=_estimate())))
    monkeypatch.setattr(store, "_execute", Mock())
    monkeypatch.setattr(store, "_fetch_one", Mock(return_value=None))
    monkeypatch.setattr(graph_limits, "lock", Mock())
    monkeypatch.setattr(graph_limits, "policy", Mock(return_value=(1, Mock())))
    monkeypatch.setattr(graph_limits, "available", Mock(return_value=False))
    with pytest.raises(BuildConflict):
        store.estimate_trial(jobs, EstimateRequest(operation="suggestions", document_ids=["a"]))
    with pytest.raises(BuildConflict):
        store.reserve(
            jobs,
            "suggestions",
            TrialConfirmation(
                document_ids=["a"], request_key="r" * 32, digest="0" * 64, accept_unknown_cost=True
            ),
        )
