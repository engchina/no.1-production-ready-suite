"""合成の Excel を取り込み、実ランナーで評価する受入回帰。"""

from __future__ import annotations

from collections.abc import AsyncIterator, Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from app.api.routes import evaluation as evaluation_routes
from app.clients.oracle import OracleClient
from app.main import app
from app.rag.evaluation import EvaluationRunner
from app.rag.evaluation_excel import (
    EvaluationDocumentRef,
    evaluation_cases_xlsx,
)
from app.rag.evaluation_jobs import (
    EvaluationJobService,
    MemoryEvaluationJobStore,
    set_evaluation_job_service,
)
from app.rag.evaluation_source_workbooks import (
    EvaluationSourceWorkbookService,
    MemoryEvaluationSourceWorkbookStore,
    set_evaluation_source_workbook_service,
)
from app.rag.pipeline import SearchStageProgressCallback
from app.schemas.search import RetrievedChunk, SearchDiagnostics, SearchRequest, SearchResponse
from tests.support import TEST_REQUEST_HEADERS
from tests.test_evaluation_results_workbook import _Storage

QUESTION = "合成の値と手順を教えてください。"
STANDARD = "合成の値は12です。"
EVIDENCE = [
    "合成資料.pdf | 文書ID: doc-a | p.2-4 | 章節: 合成章 | 抜粋: 合成の本文",
    "合成表.xlsx | 文書ID: doc-b | シート: 表A | 行: 10-12 | 抜粋: 合成の値",
]


def workbook() -> bytes:
    return evaluation_cases_xlsx([(QUESTION, EVIDENCE, STANDARD)])


class SyntheticPipeline:
    """外部検索・LLM の代わり。ランナーの実行・採点・進捗・job 保存は本物。"""

    def __init__(self) -> None:
        self.requests: list[SearchRequest] = []

    async def run(
        self,
        request: SearchRequest,
        trace_id: str | None = None,
        progress_callback: SearchStageProgressCallback | None = None,
    ) -> SearchResponse:
        assert trace_id
        self.requests.append(request)
        answer = STANDARD + "合成の要点"
        return SearchResponse(
            answer=answer,
            trace_id=trace_id,
            elapsed_ms=1,
            diagnostics=SearchDiagnostics(answer={"outcome": "answered"}),
            citations=[
                RetrievedChunk(
                    document_id="doc-a",
                    chunk_id="chunk-a",
                    text="合成の本文",
                    score=1,
                    metadata={"page_start": 3, "page_end": 3, "section_path": ["合成章"]},
                ),
                RetrievedChunk(
                    document_id="doc-b",
                    chunk_id="chunk-b",
                    text="合成の値",
                    score=1,
                    metadata={
                        "sheet_name": "表A",
                        "row_start": 10,
                        "row_end": 12,
                        "row_basis": "sheet",
                    },
                ),
            ],
        ).with_evaluation_input({"question": request.query, "answer_text": answer})


class SyntheticJudge:
    """外部の意味判定だけを固定し、どの標準回答を渡したかを記録する。"""

    def __init__(self) -> None:
        self.standards: list[str] = []

    async def __call__(
        self,
        *,
        trace_id: str,
        evaluation_input: Mapping[str, object],
        standard_answer: str,
        timeout_seconds: float,
        judge_model_id: str,
    ) -> Mapping[str, object]:
        self.standards.append(standard_answer)
        return {
            "status": "completed",
            "passed": True,
            "answer_correctness": 1.0,
        }


@dataclass
class Flow:
    client: httpx.AsyncClient
    jobs: EvaluationJobService
    pipeline: SyntheticPipeline
    judge: SyntheticJudge
    artifacts: list[dict[str, Any]]


@pytest.fixture
async def flow(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Flow]:
    workbooks = EvaluationSourceWorkbookService(
        MemoryEvaluationSourceWorkbookStore(), storage=_Storage()
    )
    jobs = EvaluationJobService(
        MemoryEvaluationJobStore(),
        heartbeat_seconds=0.01,
        finish_retry_seconds=(0,),
    )
    set_evaluation_source_workbook_service(workbooks)
    set_evaluation_job_service(jobs)
    pipeline, judge = SyntheticPipeline(), SyntheticJudge()
    runner = EvaluationRunner(pipeline=pipeline, answer_judge=judge)
    # factory のみを差し替え、EvaluationRunner.run / _run は本物のまま呼ぶ。
    monkeypatch.setattr(evaluation_routes, "EvaluationRunner", lambda: runner)
    artifacts: list[dict[str, Any]] = []

    async def documents(kb_ids: Sequence[str]) -> list[EvaluationDocumentRef]:
        assert list(kb_ids) == ["kb-a"]
        return [
            EvaluationDocumentRef("doc-a", "合成資料.pdf", page_count=10),
            EvaluationDocumentRef("doc-b", "合成表.xlsx", sheet_names=("表A",)),
        ]

    async def manifest(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"synthetic_fixture": True}

    async def save_artifact(self: OracleClient, payload: dict[str, Any]) -> str:
        artifacts.append(deepcopy(payload))
        return "synthetic-evaluation-artifact"

    monkeypatch.setattr(evaluation_routes, "_knowledge_base_documents", documents)
    monkeypatch.setattr(evaluation_routes, "build_run_manifest", manifest)
    monkeypatch.setattr(OracleClient, "save_evaluation_artifact", save_artifact)

    async def prompt_overrides(self: OracleClient) -> dict[str, str]:
        return {}

    monkeypatch.setattr(OracleClient, "answer_prompt_overrides", prompt_overrides)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            headers=TEST_REQUEST_HEADERS,
        ) as client:
            yield Flow(client, jobs, pipeline, judge, artifacts)
    finally:
        await jobs.shutdown()
        set_evaluation_job_service(None)
        set_evaluation_source_workbook_service(None)


async def import_bytes(client: httpx.AsyncClient, content: bytes) -> dict[str, Any]:
    response = await client.post(
        "/api/evaluation/cases/import",
        data={"knowledge_base_ids": ["kb-a"]},
        files={
            "file": (
                "synthetic.xlsx",
                content,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    assert data["error_count"] == 0, data
    assert data["source_workbook_id"]
    return data


async def test_imported_workbook_runs_through_the_real_runner(flow: Flow) -> None:
    imported = await import_bytes(flow.client, workbook())
    case = imported["cases"][0]
    assert case["standard_answer"] == STANDARD
    assert "expected_response_decision" not in case
    assert case["required_evidence"][0]["page_start"] == 2
    assert case["required_evidence"][0]["page_end"] == 4
    assert case["required_evidence"][1]["sheet"] == "表A"
    assert case["required_evidence"][1]["row_end"] == 12
    assert flow.pipeline.requests == []
    submitted = await flow.client.post(
        "/api/evaluation/jobs/run",
        json={
            "cases": imported["cases"],
            "knowledge_base_ids": ["kb-a"],
            "source_workbook_id": imported["source_workbook_id"],
            "suite": "standard",
        },
    )
    assert submitted.status_code == 202, submitted.text
    job_id = submitted.json()["data"]["job_id"]
    await flow.jobs.wait_for(job_id)
    completed = await flow.client.get("/api/evaluation/jobs/" + job_id)
    assert completed.status_code == 200, completed.text
    job = completed.json()["data"]
    assert job["status"] == "SUCCEEDED", job
    assert job["completed_cases"] == 1 and job["total_cases"] == 1
    assert len(flow.pipeline.requests) == 1 and flow.pipeline.requests[0].query == QUESTION
    assert flow.judge.standards == [STANDARD]
    result = job["run_result"]
    assert result["case_count"] == 1 and result["error_count"] == 0
    assert result["required_evidence_recall"] == result["mrr"] == 1.0
    assert result["answer_correctness"] == 1.0
    assert "response_decision_accuracy" not in result
    assert result["case_results"][0]["status"] == "success"
    assert len(flow.artifacts) == 1
    assert flow.artifacts[0]["result_summary"]["case_count"] == 1
    # 結果の Excel を選び直しても、同じ質問で評価できる（#7476）。
    exported = await flow.client.post(
        "/api/evaluation/jobs/" + job_id + "/results.xlsx", json={"rows": [], "cases": []}
    )
    assert exported.status_code == 200, exported.text
    assert exported.headers["X-Evaluation-Results-Source"] == "uploaded"
    assert (await import_bytes(flow.client, exported.content))["cases"] == imported["cases"]


async def test_explicit_answer_model_is_registered_and_reaches_the_runner(
    flow: Flow, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.routes import search as search_route

    monkeypatch.setattr(
        search_route,
        "registered_answer_model_choices",
        lambda _settings: [
            {"model_id": "synthetic-model", "display_name": "合成モデル", "kind": "text"}
        ],
    )
    models = await flow.client.get("/api/evaluation/models")
    assert models.status_code == 200 and models.json()["data"]
    model_id = models.json()["data"][0]["model_id"]
    imported = await import_bytes(flow.client, workbook())
    response = await flow.client.post(
        "/api/evaluation/jobs/run",
        json={
            "cases": imported["cases"],
            "knowledge_base_ids": ["kb-a"],
            "answer_model_id": model_id,
        },
    )
    assert response.status_code == 202, response.text
    await flow.jobs.wait_for(response.json()["data"]["job_id"])
    assert flow.pipeline.requests[0].model_id == model_id
    invalid = await flow.client.post(
        "/api/evaluation/jobs/run",
        json={"cases": imported["cases"], "answer_model_id": "synthetic-unregistered-model"},
    )
    assert invalid.status_code == 422, invalid.text
    assert len(flow.pipeline.requests) == 1
