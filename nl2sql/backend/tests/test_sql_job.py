"""SQL 生成のジョブの実行・再送・入力の境界（SQL 生成の画面と MCP が使う）。"""

from __future__ import annotations

import asyncio
from uuid import UUID

import pytest
from fastapi import HTTPException
from pr_system_settings.auth.errors import SecurityApiError
from pydantic import ValidationError
from test_nl2sql_job_runtime import _FakeEnterpriseAiClient, _repository, _request, _worker
from test_nl2sql_operation_profile_access import _request as api_request

from app.features.nl2sql import router
from app.features.nl2sql.incremental_store import MemoryIncrementalNl2SqlRepository
from app.features.nl2sql.models import (
    AllowedObjects,
    AnalyzeData,
    JobCreateRequest,
    JobData,
    JobStatus,
    JobStepStatus,
    QueryResults,
    SafetyReport,
    SqlRequirementSpec,
)
from app.features.nl2sql.oracle_adapter import OracleAdapterError
from app.features.nl2sql.service import JobIdConflictError, Nl2SqlService
from app.security.permissions import QUERY_GENERATE_PERMISSION, SQL_EXECUTE_PERMISSION
from app.settings import get_settings


class RecordingClient(_FakeEnterpriseAiClient):
    def __init__(self) -> None:
        super().__init__('{"sql":"SELECT ID FROM APP.ORDERS","explanation":"注文 ID"}')
        self.prompts: list[str] = []

    def generate(self, **kwargs: object) -> str:
        self.prompts.append(str(kwargs["prompt"]))
        return self.text


type JobFixture = tuple[Nl2SqlService, MemoryIncrementalNl2SqlRepository, RecordingClient]


@pytest.fixture
def jobs(monkeypatch: pytest.MonkeyPatch) -> JobFixture:
    monkeypatch.setattr(get_settings(), "nl2sql_job_worker_mode", "external")
    repository = _repository()
    client = RecordingClient()
    return _worker(repository, client), repository, client


def request(question: str = "注文一覧") -> JobCreateRequest:
    return _request().model_copy(update={"question": question})


def run(
    service: Nl2SqlService, req: JobCreateRequest, actor: str = "user-1", admin: bool = False
) -> JobData:
    created = service.start_job(req, actor_user_uuid=actor, actor_is_system_admin=admin)
    assert service.run_next_nl2sql_job(worker_id="job-test", job_id=created.job_id)
    job = service.get_job(created.job_id, actor_user_uuid=actor)
    assert job is not None
    return job


def _step(job: JobData, stage: str) -> JobStepStatus:
    return next(step.status for step in job.steps if step.stage == stage)


def test_job_executes_and_restores_across_workers(
    jobs: JobFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, repository, _ = jobs
    execute = service.execute_sql
    calls: list[str] = []

    def record(
        sql: str,
        allowed: AllowedObjects,
        row_limit: int | None,
        *,
        analysis: AnalyzeData | None = None,
    ) -> tuple[SafetyReport, str, QueryResults]:
        calls.append(sql)
        return execute(sql, allowed, row_limit, analysis=analysis)

    monkeypatch.setattr(service, "execute_sql", record)
    job = run(service, request())

    assert job.status == JobStatus.DONE
    assert [step.status for step in job.steps] == [JobStepStatus.DONE] * 5
    assert calls == ["SELECT ID FROM APP.ORDERS"]
    assert job.result is not None and job.result.results.total > 0
    history = repository.get_document("history", job.result.history_id)
    assert history is not None
    assert history["result_row_count"] == job.result.results.total
    # 別の worker からも同じ結果を読める。
    restored = _worker(repository).get_job(job.job_id, actor_user_uuid="user-1")
    assert restored is not None and restored.result == job.result


def test_job_blocks_write_sql_without_executing(
    jobs: JobFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, _, client = jobs
    client.text = '{"sql":"DELETE FROM APP.ORDERS","explanation":"削除"}'
    monkeypatch.setattr(
        service, "execute_sql", lambda *args, **kwargs: pytest.fail("危険 SQL を実行")
    )
    job = run(service, request())
    assert (job.status, job.error_code) == (JobStatus.ERROR, "SQL_BLOCKED")
    assert job.result is not None and not job.result.safety.is_safe
    assert _step(job, "safety_check") == JobStepStatus.ERROR
    assert _step(job, "execute_sql") == JobStepStatus.SKIPPED


def test_job_explains_the_oracle_failure(jobs: JobFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    """Oracle のエラーは、利用者向けの文・コード・詳細に分ける。"""
    service, _, _ = jobs

    def fail(*_args: object, **_kwargs: object) -> tuple[SafetyReport, str, QueryResults]:
        raise OracleAdapterError(
            "SELECT の実行に失敗しました: ORA-00942: table or view does not exist"
        )

    monkeypatch.setattr(service, "execute_sql", fail)
    job = run(service, request())
    assert (job.status, job.error_code) == (JobStatus.ERROR, "ORA-00942")
    assert "ORA-00942" in (job.error_detail or "")
    assert job.error_message and "ORA-" not in job.error_message
    assert _step(job, "execute_sql") == JobStepStatus.ERROR


def test_job_of_the_former_chat_is_never_executed(jobs: JobFixture) -> None:
    """migration 033 の承認の前に残っている前のチャットのジョブは、SQL を作らず失敗にする。

    生成だけを頼んだ質問かどうかを今のジョブは持たないので、動かすと SQL を実行してしまう。
    """
    service, repository, client = jobs
    created = service.start_job(request(), actor_user_uuid="user-1")
    document = repository.get_document("jobs", created.job_id)
    assert document is not None
    document["conversation_id"] = created.job_id
    document["request"]["generation_only"] = True
    repository.put_document("jobs", created.job_id, document)

    worker = _worker(repository, client)
    assert worker.run_next_nl2sql_job(worker_id="job-test", job_id=created.job_id)

    job = worker.get_job(created.job_id, actor_user_uuid="user-1")
    assert job is not None and job.status == JobStatus.ERROR
    assert client.prompts == []


@pytest.mark.parametrize("question", [" ", "あ" * 10001])
def test_question_must_be_filled_and_within_the_limit(question: str) -> None:
    with pytest.raises(ValidationError):
        JobCreateRequest(question=question)


def test_client_job_id_replays_the_created_job_after_lost_response(jobs: JobFixture) -> None:
    """送信の応答が届かなくても、画面の決めた ID で同じジョブを取り直せる（#900）。"""
    service, repository, _ = jobs
    client_job_id = UUID("6f1c2b0e-4d7a-4c1e-9f3a-2b8d5e7c9a10")
    first_request = request().model_copy(update={"client_job_id": client_job_id})
    created = service.start_job(first_request, actor_user_uuid="user-1")
    assert created.job_id == str(client_job_id)
    # 同じ送信の再送は、2 つ目のジョブを作らず同じジョブを返す。
    replayed = service.start_job(first_request, actor_user_uuid="user-1")
    assert replayed.job_id == str(client_job_id)
    assert replayed.created_at == created.created_at
    assert [document["job_id"] for document in repository.list_documents("jobs", limit=10)] == [
        str(client_job_id)
    ]


def test_client_job_id_never_overwrites_another_job(jobs: JobFixture) -> None:
    """画面の決めた ID が別の利用者・別の内容のジョブと重なったら上書きせず拒否する（#900）。"""
    service, _, _ = jobs
    client_job_id = UUID("7a2d3c4b-5e6f-4a1b-8c9d-0e1f2a3b4c5d")
    owned = request().model_copy(update={"client_job_id": client_job_id})
    service.start_job(owned, actor_user_uuid="user-1")
    with pytest.raises(JobIdConflictError):
        service.start_job(owned, actor_user_uuid="other")
    with pytest.raises(JobIdConflictError):
        service.start_job(
            owned.model_copy(update={"question": "別の質問"}), actor_user_uuid="user-1"
        )
    # モデルを選び直した再送信に、前のモデルのジョブを返さない（#7234）。
    with pytest.raises(JobIdConflictError):
        service.start_job(owned.model_copy(update={"model_id": "other"}), actor_user_uuid="user-1")
    job = service.get_job(str(client_job_id), actor_user_uuid="user-1")
    assert job is not None and job.question == "注文一覧"


def test_client_job_id_must_be_a_uuid() -> None:
    with pytest.raises(ValidationError):
        JobCreateRequest.model_validate({"question": "注文一覧", "client_job_id": "job-1"})


def test_create_job_route_needs_execution_and_maps_id_conflict_to_409(
    jobs: JobFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, _, _ = jobs
    monkeypatch.setattr(router, "nl2sql_service", service)
    owned = request().model_copy(
        update={"client_job_id": UUID("1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e")}
    )
    # ジョブは作った SQL を実行するので、生成の権限だけでは始められない。
    with pytest.raises(SecurityApiError):
        router.create_job(
            owned, api_request({"orders-profile"}, permissions={QUERY_GENERATE_PERMISSION})
        )
    actor_request = api_request(
        {"orders-profile"}, permissions={QUERY_GENERATE_PERMISSION, SQL_EXECUTE_PERMISSION}
    )
    first = router.create_job(owned, actor_request).data
    replayed = router.create_job(owned, actor_request).data
    assert first is not None and replayed is not None and first.job_id == replayed.job_id
    with pytest.raises(HTTPException) as conflict:
        router.create_job(owned.model_copy(update={"question": "別の質問"}), actor_request)
    assert conflict.value.status_code == 409


def test_generation_uses_the_clarified_question_and_keeps_the_typed_question(
    jobs: JobFixture,
) -> None:
    """生成は確かめた質問の文で行い、ジョブの質問は利用者が入力した文のまま（#1727）。"""
    service, _, client = jobs
    spec = SqlRequirementSpec(
        session_id="query_session_1",
        profile_id=request().profile_id or "",
        clarified_question="APP.ORDERS の一覧",
        tables=["APP.ORDERS"],
    )
    job = run(service, request("注文を見たい").model_copy(update={"sql_requirement": spec}))
    assert job.question == "注文を見たい"
    assert "APP.ORDERS の一覧" in client.prompts[-1]


def test_job_api_does_not_show_validation_error_as_bad_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """保存したデータを読めない（ValidationError）のを 400 の入力の誤りにしない（#2548）。"""
    import httpx
    from pydantic import BaseModel

    from app.features.nl2sql.service import nl2sql_service
    from app.main import app

    class _Stored(BaseModel):
        value: int

    def broken(*_: object, **__: object) -> None:
        _Stored.model_validate({"value": "x"})

    monkeypatch.setattr(nl2sql_service, "start_job", broken)

    async def post() -> httpx.Response:
        transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.post("/api/nl2sql/jobs", json={"question": "質問"})

    response = asyncio.run(post())

    assert response.status_code == 500
    assert "validation error" not in response.text
