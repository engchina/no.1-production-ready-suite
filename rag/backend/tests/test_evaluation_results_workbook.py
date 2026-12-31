"""アップロードした Excel に結果の列を足す出力（#4212）のテスト。内容はすべて合成の値。"""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from io import BytesIO
from typing import Any

import httpx
import pytest
from openpyxl import Workbook, load_workbook  # type: ignore[import-untyped]
from openpyxl.comments import Comment  # type: ignore[import-untyped]
from openpyxl.styles import Font, PatternFill  # type: ignore[import-untyped]
from openpyxl.worksheet.datavalidation import DataValidation  # type: ignore[import-untyped]

from app.clients.oracle import OracleClient
from app.main import app
from app.rag import evaluation_source_workbooks
from app.rag.evaluation import EvaluationRunner
from app.rag.evaluation_jobs import (
    EvaluationJobService,
    MemoryEvaluationJobStore,
    set_evaluation_job_service,
)
from app.rag.evaluation_results_excel import evaluation_workbook_with_results
from app.rag.evaluation_source_workbooks import (
    EvaluationSourceWorkbookService,
    MemoryEvaluationSourceWorkbookStore,
    set_evaluation_source_workbook_service,
)
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
    user_id_hash_for,
)
from app.schemas.evaluation import EvaluationCaseResult, EvaluationMetrics
from tests.support import TEST_REQUEST_HEADERS, TEST_TENANT_ID, TEST_USER_ID

_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _workbook() -> bytes:
    """質問が重なる行・書式・結合・入力規則・コメント・式・別のシートを持つ評価リクエスト。"""
    book = Workbook()
    sheet = book.active
    sheet.title = "評価リクエスト"
    sheet.append(["質問", "期待する根拠", "社内メモ"])
    sheet.append(["合成の質問", None, "=1+1"])
    sheet.append(["合成の質問", None, "メモ B"])
    sheet.append([None, None, None])
    sheet.append(["別の合成の質問", None, "メモ C"])
    sheet["A1"].font = Font(bold=True, color="FF0000")
    sheet["A2"].fill = PatternFill("solid", fgColor="FFFF00")
    sheet["C3"].comment = Comment("合成のコメント", "作成者")
    sheet.merge_cells("A7:C7")
    sheet["C8"] = "表の外の注記"
    sheet.column_dimensions["A"].width = 41
    sheet.row_dimensions[2].height = 33
    sheet.freeze_panes = "A2"
    validation = DataValidation(type="list", formula1='"はい,いいえ"')
    validation.add("C5")
    sheet.add_data_validation(validation)
    other = book.create_sheet("別のシート")
    other.append(["A", 1])
    book.create_sheet("空のシート")
    book.active = 1
    output = BytesIO()
    book.save(output)
    return output.getvalue()


def _case(case_id: str, *, score: float | None = 0.5, **extra: Any) -> EvaluationCaseResult:
    return EvaluationCaseResult(
        case_id=case_id,
        trace_id=f"trace-{case_id}",
        elapsed_ms=1.0,
        answer_correctness=score,
        observed_outcome="answered",
        **extra,
    )


def _metrics(*cases: EvaluationCaseResult) -> EvaluationMetrics:
    return EvaluationMetrics(case_count=len(cases), case_results=list(cases))


def _headers(sheet: Any) -> dict[str, int]:
    return {
        str(cell.value): cell.column
        for cell in sheet[1]
        if isinstance(cell.value, str) and cell.value
    }


# ---- 評価の結果の列 ----


def test_results_follow_the_row_number_even_when_questions_repeat() -> None:
    """同じ質問の行が複数あっても、ケースの ID（行番号）で行に戻す。文字の照合はしない。"""
    metrics = _metrics(_case("row-3", score=0.25), _case("row-2", score=0.75))
    result = evaluation_workbook_with_results(
        _workbook(), metrics, {"trace-row-2": "回答 A", "trace-row-3": "回答 B"}
    )
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    columns = _headers(sheet)
    answer = columns["評価結果: 回答"]
    correctness = columns["評価結果: 回答の正確性"]
    assert sheet.cell(2, answer).value == "回答 A"
    assert sheet.cell(2, correctness).value == 0.75
    assert sheet.cell(2, correctness).number_format == "0.0%"
    assert sheet.cell(3, answer).value == "回答 B"
    assert sheet.cell(3, correctness).value == 0.25
    # 旧い網羅・裏付けの列は出さない（#4781）。網羅は覆った要点の割合として出し直した（#5262）。
    assert not [name for name in columns if "網羅性" in name or "裏付け" in name]
    assert "評価結果: 回答の網羅（参考）" in columns
    # 期待・実際の応答の判断の列は出さない（#5068）。
    assert not [name for name in columns if "判断" in name]
    assert sheet.cell(2, columns["評価結果: 状態"]).value == "成功"
    assert sheet.cell(2, columns["評価結果: Trace"]).value == "trace-row-2"


def test_expanded_result_is_named_in_the_column_headers() -> None:
    result = evaluation_workbook_with_results(
        _workbook(), _metrics(_case("row-2")), {}, expanded=True, answer_model="回答モデル A"
    )
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    columns = _headers(sheet)
    # 回答したモデル（#7472）。結果の無い行には書かない。
    model = columns["評価結果（拡張あり）: 回答するモデル"]
    assert [sheet.cell(row, model).value for row in (2, 3)] == ["回答モデル A", None]
    assert "評価結果（拡張あり）: 状態" in columns
    assert "評価結果: 状態" not in columns


def test_result_without_answers_leaves_the_answer_blank() -> None:
    """回答を生成しない評価（#7469）は、見出しに書き、回答を「記録が無い」と出さない。"""
    result = evaluation_workbook_with_results(
        _workbook(), _metrics(_case("row-2")), {}, expanded=True, generate_answer=False
    )
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    columns = _headers(sheet)
    assert sheet.cell(2, columns["評価結果（拡張あり・回答の生成なし）: 状態"]).value == "成功"
    assert sheet.cell(2, columns["評価結果（拡張あり・回答の生成なし）: 回答"]).value is None
    assert (
        sheet.cell(2, columns["評価結果（拡張あり・回答の生成なし）: 回答するモデル"]).value is None
    )


def test_rows_without_results_are_marked_not_run_in_a_partial_result() -> None:
    result = evaluation_workbook_with_results(_workbook(), _metrics(_case("row-2")), {})
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    columns = _headers(sheet)
    assert sheet.cell(2, columns["評価結果: 状態"]).value == "成功"
    assert sheet.cell(2, columns["評価結果: 回答"]).value == "（回答の記録がありません）"
    assert sheet.cell(3, columns["評価結果: 状態"]).value == "未実行"
    assert sheet.cell(3, columns["評価結果: 回答"]).value is None
    assert sheet.cell(5, columns["評価結果: 状態"]).value == "未実行"
    # 空の行・表の外の行には書かない。
    assert sheet.cell(4, columns["評価結果: 状態"]).value is None
    assert sheet.cell(8, columns["評価結果: 状態"]).value is None


def test_failed_case_shows_reason_and_unassessed_metrics() -> None:
    failed = _case(
        "row-2",
        score=None,
        status="error",
        failure_reasons=["case_error"],
        error_message="合成の失敗",
    )
    sheet = load_workbook(
        BytesIO(evaluation_workbook_with_results(_workbook(), _metrics(failed), {}))
    )["評価リクエスト"]
    columns = _headers(sheet)
    assert sheet.cell(2, columns["評価結果: 状態"]).value == "失敗"
    assert sheet.cell(2, columns["評価結果: 回答"]).value is None
    assert sheet.cell(2, columns["評価結果: 回答の正確性"]).value == "未評価"
    assert sheet.cell(2, columns["評価結果: 失敗理由"]).value == "ケースの実行に失敗"
    assert sheet.cell(2, columns["評価結果: エラー"]).value == "合成の失敗"


# ---- API ----


@pytest.fixture
def owner() -> Iterator[AuditRequestContext]:
    context = AuditRequestContext(tenant_id_hash="t" * 64, user_id_hash="u" * 64)
    token = set_audit_request_context(context)
    yield context
    reset_audit_request_context(token)


class _Storage:
    """保存先の代わり（ファイルの内容をメモリに持つ）。"""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.fail_get = False
        self.fail_put = False

    async def put(self, key: str, data: bytes, content_type: str) -> str:
        if self.fail_put:
            raise RuntimeError("保存先の障害")
        assert content_type == _XLSX
        self.objects[key] = data
        return f"local://{key}"

    async def get(self, key: str) -> bytes:
        if self.fail_get:
            raise FileNotFoundError(key)
        return self.objects[key.removeprefix("local://")]

    async def delete(self, key: str) -> bool:
        return self.objects.pop(key.removeprefix("local://"), None) is not None


@pytest.fixture
def workbooks() -> Iterator[tuple[EvaluationSourceWorkbookService, _Storage]]:
    storage = _Storage()
    service = EvaluationSourceWorkbookService(
        MemoryEvaluationSourceWorkbookStore(), storage=storage
    )
    set_evaluation_source_workbook_service(service)
    yield service, storage
    set_evaluation_source_workbook_service(None)


@pytest.fixture
def job_service() -> Iterator[EvaluationJobService]:
    installed = set_evaluation_job_service(
        EvaluationJobService(
            MemoryEvaluationJobStore(),
            heartbeat_seconds=0.01,
            worker_id="test-worker",
            finish_retry_seconds=(0.0,),
        )
    )
    yield installed
    set_evaluation_job_service(None)


@pytest.fixture
async def api_client(job_service: EvaluationJobService) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver", headers=TEST_REQUEST_HEADERS
    ) as client:
        yield client


async def test_same_file_is_stored_once_per_owner(
    owner: AuditRequestContext, workbooks: tuple[EvaluationSourceWorkbookService, _Storage]
) -> None:
    service, storage = workbooks
    data = _workbook()
    first = await service.save("結果 A.xlsx", data)
    second = await service.save("結果 A.xlsx", data)
    assert first is not None and first == second
    assert len(storage.objects) == 1
    loaded = await service.load(first)
    assert loaded.file_name == "結果 A.xlsx"
    assert loaded.content == data


async def test_another_user_cannot_load_or_reuse_the_workbook(
    owner: AuditRequestContext, workbooks: tuple[EvaluationSourceWorkbookService, _Storage]
) -> None:
    service, _storage = workbooks
    workbook_id = await service.save("結果 A.xlsx", _workbook())
    assert workbook_id is not None

    token = set_audit_request_context(
        AuditRequestContext(tenant_id_hash="t" * 64, user_id_hash="x" * 64)
    )
    try:
        with pytest.raises(evaluation_source_workbooks.EvaluationSourceWorkbookNotFoundError):
            await service.load(workbook_id)
        assert await service.save("結果 A.xlsx", _workbook()) != workbook_id
    finally:
        reset_audit_request_context(token)


async def test_storage_failure_on_save_returns_no_id_and_does_not_log_the_name(
    owner: AuditRequestContext,
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
    caplog: pytest.LogCaptureFixture,
) -> None:
    service, storage = workbooks
    storage.fail_put = True
    with caplog.at_level("WARNING"):
        assert await service.save("機微な名前.xlsx", _workbook()) is None
    assert "機微な名前" not in caplog.text


async def test_unreferenced_workbooks_are_removed_after_the_retention(
    owner: AuditRequestContext,
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """評価に使われなかった検証だけのファイルは、期限の後で消す。job が使うものは残す。"""
    service, storage = workbooks
    unused = await service.save("未使用.xlsx", _workbook())
    used_book = Workbook()
    used_book.active.append(["質問"])
    output = BytesIO()
    used_book.save(output)
    used = await service.save("使用.xlsx", output.getvalue())
    assert unused and used
    monkeypatch.setattr(
        EvaluationJobService,
        "memory_uses_source_workbook",
        lambda _self, workbook_id: workbook_id == used,
    )

    assert await service.purge_unreferenced(older_than_hours=0) == 1
    assert len(storage.objects) == 1
    with pytest.raises(evaluation_source_workbooks.EvaluationSourceWorkbookNotFoundError):
        await service.load(unused)
    assert (await service.load(used)).file_name == "使用.xlsx"


def _fake_runner(monkeypatch: pytest.MonkeyPatch, *, fail_after: int | None = None) -> None:
    async def fake_run(self: EvaluationRunner, **kwargs: Any) -> Any:
        results = []
        for index, case in enumerate(kwargs["cases"]):
            if fail_after is not None and index >= fail_after:
                raise RuntimeError("合成の失敗")
            result = _case(case.id)
            await kwargs["on_case_result"](case_index=index, result=result)
            results.append(result)
        return _metrics(*results)

    async def manifest(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        return {}

    async def fake_save(self: OracleClient, artifact: Any) -> str:
        return "artifact-1"

    async def answers(self: OracleClient, trace_ids: list[str]) -> dict[str, str]:
        return {trace_id: f"合成の回答 {trace_id}" for trace_id in trace_ids}

    monkeypatch.setattr(EvaluationRunner, "run", fake_run)
    monkeypatch.setattr("app.api.routes.evaluation.build_run_manifest", manifest)
    monkeypatch.setattr(OracleClient, "save_evaluation_artifact", fake_save)
    monkeypatch.setattr(OracleClient, "evaluation_answers_by_trace_ids", answers)


def _run_body(workbook_id: str | None, *case_ids: str) -> dict[str, Any]:
    return {
        "cases": [
            {"id": case_id, "query": "合成の質問", "relevant_document_ids": []}
            for case_id in case_ids
        ],
        **({"source_workbook_id": workbook_id} if workbook_id else {}),
    }


async def _test_owner_workbook(
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
) -> str:
    workbook_id = await workbooks[0].save("評価 A.xlsx", _workbook())
    assert workbook_id is not None
    return workbook_id


@pytest.fixture
def local_owner(monkeypatch: pytest.MonkeyPatch) -> dict[str, tuple[str | None, str | None]]:
    """元の Excel の持ち主を、API の要求の利用者にする（他人の場面は値を変える）。

    結果の Excel は job を実行した利用者のファイルを読むので（#4811）、同じ利用者にする。
    """
    # 要求の header の値を、backend と同じ hash にする（tenant も同じ関数）。
    requester = (user_id_hash_for(TEST_TENANT_ID), user_id_hash_for(TEST_USER_ID))
    current: dict[str, tuple[str | None, str | None]] = {"owner": requester, "requester": requester}
    monkeypatch.setattr(
        EvaluationSourceWorkbookService, "_owner", staticmethod(lambda: current["owner"])
    )
    return current


async def test_export_uses_the_uploaded_workbook_and_names_the_file(
    api_client: httpx.AsyncClient,
    job_service: EvaluationJobService,
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
    local_owner: dict[str, tuple[str | None, str | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_runner(monkeypatch)

    async def citations(
        self: OracleClient, trace_ids: list[str]
    ) -> dict[str, list[dict[str, Any]]]:
        return {
            "trace-row-3": [
                {
                    "source": "合成資料.xlsx",
                    "metadata": {
                        "sheet_name": "Sheet1",
                        "row_start": 10,
                        "row_end": 12,
                        "evidence_model_used": True,
                    },
                }
            ]
        }

    monkeypatch.setattr(OracleClient, "evaluation_citations_by_trace_ids", citations)

    workbook_id = await _test_owner_workbook(workbooks)
    job = (
        await api_client.post(
            "/api/evaluation/jobs/run", json=_run_body(workbook_id, "row-2", "row-3", "row-5")
        )
    ).json()["data"]
    assert job["source_workbook_id"] == workbook_id
    await job_service.wait_for(job["job_id"])

    response = await api_client.post(f"/api/evaluation/jobs/{job['job_id']}/results.xlsx", json={})
    assert response.status_code == 200
    assert response.headers["x-evaluation-results-source"] == "uploaded"
    assert "filename*=UTF-8''" in response.headers["content-disposition"]
    assert "%E8%A9%95%E4%BE%A1%20A_" in response.headers["content-disposition"]
    book = load_workbook(BytesIO(response.content))
    assert book.sheetnames == ["評価リクエスト", "別のシート", "空のシート"]
    sheet = book["評価リクエスト"]
    columns = _headers(sheet)
    assert sheet.cell(3, columns["評価結果: 回答"]).value == "合成の回答 trace-row-3"
    assert sheet.cell(3, 3).value == "メモ B"
    assert (
        sheet.cell(3, columns["評価結果: 回答に使用した根拠"]).value
        == "合成資料.xlsx | シート: Sheet1 | 行: 10-12"
    )


async def test_partial_export_marks_the_remaining_rows(
    api_client: httpx.AsyncClient,
    job_service: EvaluationJobService,
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
    local_owner: dict[str, tuple[str | None, str | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_runner(monkeypatch, fail_after=1)
    workbook_id = await _test_owner_workbook(workbooks)
    job = (
        await api_client.post(
            "/api/evaluation/jobs/run", json=_run_body(workbook_id, "row-2", "row-3", "row-5")
        )
    ).json()["data"]
    await job_service.wait_for(job["job_id"])

    done = (await api_client.get(f"/api/evaluation/jobs/{job['job_id']}")).json()["data"]
    assert done["status"] == "FAILED"
    response = await api_client.post(f"/api/evaluation/jobs/{job['job_id']}/results.xlsx", json={})
    assert response.headers["x-evaluation-results-source"] == "uploaded"
    sheet = load_workbook(BytesIO(response.content))["評価リクエスト"]
    columns = _headers(sheet)
    assert sheet.cell(2, columns["評価結果: 状態"]).value == "成功"
    assert sheet.cell(3, columns["評価結果: 状態"]).value == "未実行"


async def test_job_without_workbook_exports_the_results_only_file(
    api_client: httpx.AsyncClient,
    job_service: EvaluationJobService,
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
    local_owner: dict[str, tuple[str | None, str | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """API で直接投入した job は元の Excel が無いので、結果だけのファイルにする。"""
    _fake_runner(monkeypatch)
    job = (
        await api_client.post(
            "/api/evaluation/jobs/run",
            json=_run_body(None, "case-a"),
        )
    ).json()["data"]
    assert job["source_workbook_id"] is None
    await job_service.wait_for(job["job_id"])

    response = await api_client.post(f"/api/evaluation/jobs/{job['job_id']}/results.xlsx", json={})
    assert response.status_code == 200
    assert response.headers["x-evaluation-results-source"] == "generated"
    assert "evaluation_results.xlsx" in response.headers["content-disposition"]
    book = load_workbook(BytesIO(response.content))
    assert book.sheetnames == ["概要", "結果"]


async def test_export_falls_back_to_results_only_when_the_workbook_cannot_be_read(
    api_client: httpx.AsyncClient,
    job_service: EvaluationJobService,
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
    local_owner: dict[str, tuple[str | None, str | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_runner(monkeypatch)
    workbook_id = await _test_owner_workbook(workbooks)
    job = (
        await api_client.post("/api/evaluation/jobs/run", json=_run_body(workbook_id, "row-2"))
    ).json()["data"]
    await job_service.wait_for(job["job_id"])
    workbooks[1].fail_get = True

    response = await api_client.post(f"/api/evaluation/jobs/{job['job_id']}/results.xlsx", json={})
    assert response.status_code == 200
    assert response.headers["x-evaluation-results-source"] == "generated"


async def test_submit_rejects_a_workbook_of_another_user(
    api_client: httpx.AsyncClient,
    job_service: EvaluationJobService,
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
    local_owner: dict[str, tuple[str | None, str | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fake_runner(monkeypatch)
    local_owner["owner"] = ("t" * 64, "x" * 64)
    other = await workbooks[0].save("他人.xlsx", _workbook())
    assert other is not None
    local_owner["owner"] = local_owner["requester"]

    response = await api_client.post("/api/evaluation/jobs/run", json=_run_body(other, "row-2"))
    assert response.status_code == 404


async def test_submit_rejects_cases_that_are_not_rows_of_the_workbook(
    api_client: httpx.AsyncClient,
    job_service: EvaluationJobService,
    workbooks: tuple[EvaluationSourceWorkbookService, _Storage],
    local_owner: dict[str, tuple[str | None, str | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """行に戻せないケースは受けない。"""
    _fake_runner(monkeypatch)
    workbook_id = await _test_owner_workbook(workbooks)
    # 空の行・無い行・行番号でない ID。
    for case_id in ("row-4", "row-99", "case-a"):
        response = await api_client.post(
            "/api/evaluation/jobs/run", json=_run_body(workbook_id, case_id)
        )
        assert response.status_code == 422


@pytest.fixture(autouse=True)
def _empty_saved_citations(monkeypatch: pytest.MonkeyPatch) -> None:
    async def read(self: OracleClient, trace_ids: list[str]) -> dict[str, list[dict[str, Any]]]:
        return {}

    monkeypatch.setattr(OracleClient, "evaluation_citations_by_trace_ids", read)


def test_actual_evidence_is_literal_text_and_does_not_modify_template_input() -> None:
    original = _workbook()
    result = evaluation_workbook_with_results(
        original,
        _metrics(_case("row-2")),
        {},
        evidence={"trace-row-2": "=合成.xlsx | シート: Sheet1 | 行: 1"},
    )
    before = load_workbook(BytesIO(original))["評価リクエスト"]
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    column = _headers(sheet)["評価結果: 回答に使用した根拠"]
    assert sheet.cell(2, column).value == "=合成.xlsx | シート: Sheet1 | 行: 1"
    assert sheet.cell(2, column).data_type == "s"
    for row in before:
        for cell in row:
            assert sheet.cell(cell.row, cell.column).value == cell.value
