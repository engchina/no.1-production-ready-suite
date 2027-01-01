"""確認した対象と設定の照合、再送と再認可。合成設定だけを使いモデルは呼び出さない。"""

import asyncio
from collections.abc import Callable
from dataclasses import replace
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, Mock

import pytest
from pydantic import ValidationError

from app.clients import graph_dispatch as gate
from app.clients import graph_limits
from app.clients.graph_job_store import BuildConflict
from app.config import Settings
from app.rag import graph_dispatch as worker
from app.schemas.graph_jobs import BuildConfirmation, GraphEstimate
from app.schemas.graph_limits import GraphPolicy


def confirmation(**kw: Any) -> BuildConfirmation:
    return BuildConfirmation(
        request_key="request", manifest_digest="a" * 64, config_revision=1, generation=0, **kw
    )


def test_confirmation_rejects_model_override_and_retired_consent() -> None:
    for values in (
        {"accept_unknown_cost": True},
        {"extraction_model": "model"},
        {"policy_digest": "1"},
    ):
        with pytest.raises(ValidationError):
            confirmation(**values)


@pytest.fixture
def policy() -> gate.Execution:
    return gate.Execution({"model": "a"}, {"model": "b"}, "b" * 64, "c" * 64)


def test_server_policy(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = SimpleNamespace(
        graph_generation_model="",
        oci_genai_embedding_model="m2",
        graph_generation_region="ap-osaka-1",
        oci_genai_embedding_region="ap-osaka-1",
    )
    monkeypatch.setattr(graph_limits, "_fetch_one", Mock(return_value=None))
    ready = Mock(return_value=graph_limits.Prerequisites(True, True, True, True))
    monkeypatch.setattr(graph_limits, "prerequisites", ready)
    jobs = Mock(kb_id="kb", active=True)
    config = SimpleNamespace(
        extraction_model_ref=None,
        embedding_model_ref=None,
        digest="d",
    )
    fetch = Mock(return_value={"revision": 1})
    monkeypatch.setattr(gate, "get_settings", lambda: settings)
    monkeypatch.setattr(gate, "_fetch_one", fetch)
    monkeypatch.setattr(gate, "_settings", lambda _: SimpleNamespace(config=config))
    assert gate.execution(jobs) is None
    fetch.assert_not_called()
    settings.graph_generation_model = "m1"
    fetch.return_value = {"revision": None}  # 設定を保存していない KB は構築できない。
    assert gate.execution(jobs) is None
    fetch.return_value = {"revision": 1}
    first = gate.execution(jobs)
    assert first
    assert first.generation["credential_name"] == "RAG_OCI_CRED"
    assert "RAG_OCI_CRED" not in str(first.summary())
    assert first.generation["chatRequest"] == {"maxTokens": 4000, "reasoningEffort": "LOW"}
    # 推論の量を変えたら、確認済みの条件では構築を始めない。
    saved = graph_limits.policy(Mock(), cast(Settings, settings))[1].model_copy(
        update={"reasoning_effort": "none"}
    )
    with monkeypatch.context() as patch:
        patch.setattr(graph_limits, "policy", lambda *_: (0, saved))
        unspecified = gate.execution(jobs)
    assert unspecified and unspecified.generation["chatRequest"] == {"maxTokens": 4000}
    assert unspecified.digest != first.digest
    settings.graph_generation_model = "m3"
    second = gate.execution(jobs)
    assert second and second.digest != first.digest
    config.extraction_model_ref = "m1"
    assert gate.execution(jobs) is None
    config.extraction_model_ref = None
    ready.return_value = (False, True)
    assert gate.execution(jobs) is None


@pytest.mark.parametrize(
    "revision,change,same_result",
    [
        (2, {}, True),
        (1, {"max_concurrent": 2}, True),
        (1, {"max_documents": 1}, True),
        (1, {"timeout_seconds": 60}, True),
        (1, {"generation_model": "other"}, False),
        (1, {"generation_region": "us-chicago-1"}, False),
        (1, {"reasoning_effort": "high"}, False),
        (1, {"embedding": "other"}, False),
        (1, {"config": "other"}, False),
    ],
)
def test_limits_change_only_the_acceptance_digest(
    monkeypatch: pytest.MonkeyPatch, revision: int, change: dict[str, Any], same_result: bool
) -> None:
    """上限と版は受付の条件だけ、結果を変える設定は実行中の条件も変える（#7062）。"""
    settings = SimpleNamespace(
        oci_genai_embedding_model="embed", oci_genai_embedding_region="ap-osaka-1"
    )
    config = SimpleNamespace(
        extraction_model_ref=None,
        embedding_model_ref=None,
        digest="config",
    )
    limits = GraphPolicy(
        generation_model="model",
        generation_region="ap-osaka-1",
        reasoning_effort="low",
        max_concurrent=1,
        max_documents=1000,
        timeout_seconds=3600,
    )
    monkeypatch.setattr(gate, "get_settings", lambda: settings)
    monkeypatch.setattr(gate, "_fetch_one", Mock(return_value={"revision": 1}))
    monkeypatch.setattr(gate, "_settings", lambda _: SimpleNamespace(config=config))
    monkeypatch.setattr(
        graph_limits,
        "prerequisites",
        Mock(return_value=graph_limits.Prerequisites(True, True, True, True)),
    )
    monkeypatch.setattr(graph_limits, "policy", lambda *_: (1, limits))
    jobs = Mock(kb_id="kb", active=True)
    before = gate.execution(jobs)
    assert before == gate.execution(jobs)
    # 本文の渡し方が変わる前の Graph には、差分を反映しない（D-7423）。
    with monkeypatch.context() as patch:
        patch.setattr(gate, "GRAPH_TEXT_FORM", "previous")
        previous = gate.execution(jobs)
    assert before and previous and previous.result_digest != before.result_digest

    values = dict(change)
    settings.oci_genai_embedding_model = values.pop("embedding", "embed")
    config.digest = values.pop("config", "config")
    changed = limits.model_copy(update=values)
    monkeypatch.setattr(graph_limits, "policy", lambda *_: (revision, changed))
    after = gate.execution(jobs)
    assert before and after and after.digest != before.digest
    assert (after.result_digest == before.result_digest) == same_result


def test_limits_changed_after_enqueue_are_rejected(
    monkeypatch: pytest.MonkeyPatch, policy: gate.Execution
) -> None:
    """受付中に上限か版だけが変わっても、古い見積もりでは始めない（#7062）。"""
    changed = replace(policy, digest="d" * 64)
    monkeypatch.setattr(gate, "execution", Mock(side_effect=[policy, changed]))
    monkeypatch.setattr(graph_limits, "inputs", Mock(return_value=(1, 100)))
    monkeypatch.setattr(graph_limits, "lock", Mock())
    write = Mock()
    monkeypatch.setattr(gate, "_execute", write)
    jobs = Mock(created_build_id="new")
    jobs.enqueue.return_value.build_id = "new"
    with pytest.raises(BuildConflict):
        gate.prepare(jobs, confirmation(policy_digest=policy.digest))
    write.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,continued",
    [({"digest": "d" * 64, "timeout_seconds": 1}, True), ({"result_digest": "d" * 64}, False)],
)
async def test_running_build_ignores_only_limits(
    monkeypatch: pytest.MonkeyPatch,
    policy: gate.Execution,
    change: dict[str, Any],
    continued: bool,
) -> None:
    """抽出の間に設定が変わったときの、worker に渡す確認（#7062）。"""

    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    current = policy
    seen: list[bool] = []

    async def build(*_: Any, authorize: Callable[..., Any], **__: Any) -> Mock:
        nonlocal current
        seen.append(await authorize())
        current = replace(policy, **change)
        seen.append(await authorize())
        return Mock(state="PUBLISHED")

    monkeypatch.setattr(worker, "OracleClient", lambda: Mock(_run_transaction=transaction))
    monkeypatch.setattr(worker, "GraphJobs", Mock())
    monkeypatch.setattr(worker, "execution", lambda _: current)
    monkeypatch.setattr(worker, "_authorized", AsyncMock(return_value=True))
    monkeypatch.setattr(worker, "run_graph_build", build)
    await worker._dispatch("kb", Mock(actor_uuid="actor", build_id="job"), policy)
    assert seen == [True, continued]


@pytest.mark.parametrize("digest", [None, "c" * 64])
def test_reject_unapproved(
    monkeypatch: pytest.MonkeyPatch, policy: gate.Execution, digest: str | None
) -> None:
    monkeypatch.setattr(gate, "execution", lambda _: policy)
    jobs = Mock()
    jobs.enqueue.side_effect = BuildConflict
    request = confirmation(policy_digest=digest)
    with pytest.raises(BuildConflict):
        gate.prepare(jobs, request)
    jobs.enqueue.assert_called_once_with(request, available=False)


def test_replay_does_not_schedule(monkeypatch: pytest.MonkeyPatch, policy: gate.Execution) -> None:
    monkeypatch.setattr(gate, "execution", lambda _: policy)
    write = Mock()
    monkeypatch.setattr(gate, "_execute", write)
    monkeypatch.setattr(graph_limits, "lock", Mock())
    monkeypatch.setattr(graph_limits, "inputs", Mock(return_value=(1, 100)))
    blocked = Mock(return_value=None)
    monkeypatch.setattr(graph_limits, "policy", Mock(return_value=(1, Mock())))
    monkeypatch.setattr(graph_limits, "blocked", blocked)
    jobs = Mock(created_build_id="new", kb_id="kb")
    jobs.enqueue.return_value.build_id = "new"
    request = confirmation(policy_digest=policy.digest)
    assert gate.prepare(jobs, request) == (jobs.get.return_value, policy)
    jobs.get.assert_called_once_with("new")
    jobs.created_build_id = None
    assert gate.prepare(jobs, request) == (jobs.enqueue.return_value, None)
    jobs.get.assert_called_once_with("new")
    write.assert_called_once()
    blocked.assert_called_once()
    assert blocked.call_args.kwargs == {"build_id": "new"}  # 受付中の自分は数えない。
    jobs.created_build_id = "new"
    blocked.return_value = "DOCUMENT_LIMIT"
    with pytest.raises(BuildConflict) as error:
        gate.prepare(jobs, request)
    assert error.value.reason == "DOCUMENT_LIMIT"
    write.assert_called_once()


@pytest.mark.parametrize("state", ["QUEUED", "RUNNING", "CANCELLING"])
def test_expiration_does_not_retry(monkeypatch: pytest.MonkeyPatch, state: str) -> None:
    jobs = Mock()
    monkeypatch.setattr(gate, "preview", Mock())
    monkeypatch.setattr(
        gate,
        "_fetch_one",
        Mock(side_effect=[{"state": state, "build_id": "a"}, {"build_id": "old"}]),
    )
    monkeypatch.setattr(gate, "_execute_count", Mock(return_value=1))
    assert gate.reconcile(jobs)[1] == "old"
    if state == "QUEUED":
        jobs._event.assert_called_once_with("a", "START_EXPIRED")
    else:
        jobs.expire.assert_called_once_with("a")
    jobs.enqueue.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("authorized,timeout", [(True, False), (False, False), (True, True)])
async def test_dispatch(
    monkeypatch: pytest.MonkeyPatch, policy: gate.Execution, authorized: bool, timeout: bool
) -> None:
    async def transaction(fn: Callable[..., Any]) -> Any:
        return fn(Mock())

    approved = replace(policy, timeout_seconds=0 if timeout else 60)
    monkeypatch.setattr(worker, "OracleClient", lambda: Mock(_run_transaction=transaction))
    monkeypatch.setattr(worker, "GraphJobs", Mock())
    monkeypatch.setattr(worker, "execution", lambda _: approved)
    monkeypatch.setattr(worker, "_authorized", AsyncMock(return_value=authorized))

    async def build(*args: Any, **kwargs: Any) -> Mock:
        await asyncio.sleep(0)
        return Mock(state="PUBLISHED")

    run, fail = AsyncMock(side_effect=build), Mock()
    monkeypatch.setattr(worker, "run_graph_build", run)
    monkeypatch.setattr(worker, "fail_pending", fail)
    await worker._dispatch("kb", Mock(actor_uuid="actor", build_id="job"), approved)
    assert run.called == authorized
    assert fail.called == (not authorized or timeout)


@pytest.mark.parametrize(
    "documents,active,reason",
    [(5, 0, None), (6, 0, "DOCUMENT_LIMIT"), (5, 1, "CONCURRENCY_LIMIT")],
)
def test_preview_tells_which_limit_blocks_the_build(
    monkeypatch: pytest.MonkeyPatch,
    policy: gate.Execution,
    documents: int,
    active: int,
    reason: str | None,
) -> None:
    """文書数の超過と同時実行数の上限を分け、画面に出す上限の値を返す（#7092）。"""
    limits = GraphPolicy(
        generation_model="model",
        generation_region="ap-osaka-1",
        max_concurrent=1,
        max_documents=5,
        timeout_seconds=3600,
    )
    monkeypatch.setattr(gate, "execution", Mock(return_value=policy))
    monkeypatch.setattr(graph_limits, "inputs", Mock(return_value=(documents, 100)))
    monkeypatch.setattr(graph_limits, "policy", lambda *_: (1, limits))
    monkeypatch.setattr(graph_limits, "_fetch_one", Mock(return_value={"active": active}))
    jobs = Mock()
    jobs.preview.return_value = GraphEstimate(
        document_count=documents,
        ready_count=documents,
        blocked_document_ids=[],
        config_revision=1,
        manifest_digest="a" * 64,
        generation=0,
        blocking_reason=None,
        can_start=True,
    )
    result = gate.preview(jobs)
    assert (result.can_start, result.blocking_reason) == (reason is None, reason)
    assert result.max_documents == 5


def _blocked_preview(
    monkeypatch: pytest.MonkeyPatch,
    reason: str,
    *,
    ready: tuple[bool, bool, bool, bool] = (True, True, True, True),
    model: str = "model",
    ready_count: int = 2,
    recorded: int | None = None,
) -> GraphEstimate:
    limits = GraphPolicy(
        generation_model=model,
        generation_region="ap-osaka-1",
        max_concurrent=1,
        max_documents=5,
        timeout_seconds=3600,
    )
    monkeypatch.setattr(
        gate, "get_settings", lambda: SimpleNamespace(oci_genai_embedding_model="embed")
    )
    monkeypatch.setattr(gate, "execution", Mock(return_value=None))
    monkeypatch.setattr(graph_limits, "inputs", Mock(return_value=(ready_count, 100)))
    monkeypatch.setattr(graph_limits, "policy", lambda *_: (1, limits))
    monkeypatch.setattr(graph_limits, "prerequisites", lambda _: graph_limits.Prerequisites(*ready))
    usage = SimpleNamespace(input_characters=recorded)
    jobs = Mock()
    jobs.history.return_value.items = [SimpleNamespace(usage=usage)]
    jobs.preview.return_value = GraphEstimate(
        document_count=3,
        ready_count=ready_count,
        blocked_document_ids=[],
        config_revision=1,
        manifest_digest="a" * 64,
        generation=0,
        blocking_reason=cast(Any, reason),
        can_start=False,
    )
    result = gate.preview(jobs)
    assert not result.can_start and result.blocking_reason == reason
    assert result.policy_digest is None
    return result


@pytest.mark.parametrize(
    "ready,model,missing",
    [
        ((False, True, True, True), "model", ["MISSING_CREDENTIAL"]),
        ((True, True, False, True), "model", ["MISSING_PROPERTY_GRAPH_PRIVILEGE"]),
        ((True, True, True, False), "model", ["MISSING_DML_MAINTENANCE_PRIVILEGE"]),
        ((True, False, True, True), "model", ["DATABASE_UNAVAILABLE"]),
        ((False, True, True, True), "", ["MISSING_CREDENTIAL", "MISSING_MODEL"]),
    ],
)
def test_preview_names_what_is_missing(
    monkeypatch: pytest.MonkeyPatch,
    ready: tuple[bool, bool, bool, bool],
    model: str,
    missing: list[str],
) -> None:
    """足りないものを分けて返し、設定済みのモデル名と文字数は消さない（#7223）。"""
    result = _blocked_preview(
        monkeypatch,
        "WORKER_UNAVAILABLE",
        ready=ready,
        model=model,
    )
    assert result.missing == missing
    assert (result.extraction_model, result.embedding_model) == (model or None, "embed")
    assert result.input_characters == 100


def test_preview_counts_characters_while_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    """構築中は受付時の記録、解析の途中は解析済みの分、解析済みが無ければ 0 を返す（#7223）。"""
    busy = _blocked_preview(monkeypatch, "BUSY", recorded=7)
    assert busy.input_characters == 7 and busy.missing == []
    cast(Mock, graph_limits.inputs).assert_not_called()
    assert _blocked_preview(monkeypatch, "BUSY").input_characters == 100
    assert _blocked_preview(monkeypatch, "INCOMPLETE").input_characters == 100
    assert _blocked_preview(monkeypatch, "INCOMPLETE", ready_count=0).input_characters == 0
