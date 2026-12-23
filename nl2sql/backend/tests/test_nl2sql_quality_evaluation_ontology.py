"""SQL 生成の評価が、本番の SQL の生成のジョブと同じ ontology の文脈を渡す（D-6347・#6348）。

評価は ontology の構築と渡し方を替えたときの比較の物差しになる（D-6347）。評価だけ ontology を
渡さないと本番と違う条件で測ることになるため、評価の生成が本番と同じ組み立て
（``Nl2SqlService.published_generation_ontology_context``）の文脈を 3 つの生成方法へ渡すこと、
公開版が無いときは本番と同じく渡さないこと、測った公開版が評価の記録に残ることを確かめる。
"""

from __future__ import annotations

import io
import json
from types import SimpleNamespace
from typing import Any

import pytest
from openpyxl import Workbook, load_workbook  # type: ignore[import-untyped]
from test_nl2sql_quality_evaluation import _forget_workbooks

from app.features.nl2sql import ontology_published_context, ontology_router
from app.features.nl2sql.models import (
    AllowedObjects,
    JobCreateRequest,
    Nl2SqlEngine,
    Nl2SqlProfile,
    SampleDataMutationRequest,
    SampleDataStep,
)
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationJobRecord,
    QualityEvaluationJudge,
    QualityEvaluationStatus,
    QualityEvaluationVerdict,
)
from app.features.nl2sql.quality_evaluation_service import QualityEvaluationService
from app.features.nl2sql.quality_evaluation_store import MemoryQualityEvaluationRepository
from app.features.nl2sql.service import GeneratedSql, Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.settings import get_settings

_PROFILE_ID = "evaluation_ontology_profile"
_ENGINES = [
    Nl2SqlEngine.SELECT_AI,
    Nl2SqlEngine.SELECT_AI_AGENT,
    Nl2SqlEngine.ENTERPRISE_AI_DIRECT,
]


def _xlsx(rows: list[list[object]]) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["ケースID", "質問", "期待SQL"])
    for row in rows:
        sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _judge(*_args: object) -> QualityEvaluationJudge:
    return QualityEvaluationJudge(
        verdict=QualityEvaluationVerdict.CORRECT, confidence=0.9, summary="一致します。"
    )


class _Published:
    """公開版の読み取り（store）を合成の値で置き換え、呼び出しを記録する。"""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, nl2sql: Nl2SqlService, release: str):
        self.release = release
        self.context_calls: list[tuple[str, str, dict[str, list[str]] | None]] = []
        runtime = ontology_router.ontology_runtime
        monkeypatch.setattr(runtime, "legacy_service", nl2sql)
        monkeypatch.setattr(runtime, "published_release_id", lambda _profile_id: self.release)
        monkeypatch.setattr(
            runtime,
            "published_display_version",
            lambda _profile_id, release_id: 7 if release_id else None,
        )
        monkeypatch.setattr(
            runtime,
            "prepare_build_schema_context",
            lambda _profile_id: SimpleNamespace(
                schema_context=json.dumps(
                    {
                        "objects": [
                            {"owner": "", "object_name": "EMPLOYEE", "columns": ["EMPLOYEE_ID"]},
                            {"owner": "", "object_name": "OUTSIDE", "columns": ["SECRET"]},
                        ]
                    }
                )
            ),
        )

        def published_context(
            _runtime: Any,
            profile_id: str,
            release_id: str,
            allowed_columns: dict[str, list[str]] | None = None,
            *,
            question: str = "",
        ) -> str:
            self.context_calls.append((profile_id, release_id, allowed_columns))
            return f"# 公開版 {release_id} {question}\n" + json.dumps(
                allowed_columns, sort_keys=True
            )

        monkeypatch.setattr(ontology_published_context, "published_context", published_context)


def _nl2sql(monkeypatch: pytest.MonkeyPatch) -> tuple[Nl2SqlService, list[dict[str, Any]]]:
    nl2sql = Nl2SqlService(store=MemoryNl2SqlStore())
    nl2sql.import_sample_data(
        SampleDataMutationRequest(step=SampleDataStep.ALL, confirmation="ADMIN_EXECUTE")
    )
    nl2sql.create_profile(
        Nl2SqlProfile(id=_PROFILE_ID, name="EVALUATION_ONTOLOGY", allowed_tables=["EMPLOYEE"])
    )
    monkeypatch.setattr(
        nl2sql,
        "quality_evaluation_engine_readiness",
        lambda profile_id=None: {engine: (True, "") for engine in _ENGINES},
    )
    monkeypatch.setattr(nl2sql, "_use_oracle_runtime", lambda: False)
    calls: list[dict[str, Any]] = []

    def generate_with_engine(
        engine: Nl2SqlEngine,
        _question: str,
        _profile: Nl2SqlProfile,
        _allowed: AllowedObjects,
        _row_limit: int | None,
        _fallback_messages: list[str],
        _select_ai_overrides: Any = None,
        ontology_context: Any = None,
        **kwargs: Any,
    ) -> GeneratedSql:
        # 3 つの生成方法の入口（`_generate_sql_with_engine`）に渡る文脈を記録する。
        calls.append(
            {
                "engine": engine,
                "ontology_context": ontology_context,
                "use_glossary": kwargs["use_glossary"],
                "allow_deterministic_fallback": kwargs["allow_deterministic_fallback"],
            }
        )
        return GeneratedSql(
            engine=engine,
            generated_sql="SELECT 1 FROM dual",
            explanation="",
            engine_meta={},
        )

    monkeypatch.setattr(nl2sql, "_generate_sql_with_engine", generate_with_engine)
    return nl2sql, calls


def _evaluation(nl2sql: Nl2SqlService) -> QualityEvaluationService:
    return QualityEvaluationService(
        nl2sql, repository=MemoryQualityEvaluationRepository(), judge_runner=_judge
    )


def _production_context(nl2sql: Nl2SqlService) -> str | None:
    """本番の SQL の生成のジョブが今の公開版で作る文脈（既定の要求・業務の許可範囲）。"""

    profile = nl2sql.get_profile(_PROFILE_ID)
    request = JobCreateRequest(question="社員の一覧", profile_id=_PROFILE_ID)
    return nl2sql._job_published_ontology_markdown(  # noqa: SLF001 - 本番の経路と比べる
        request=request,
        profile=profile,
        business_release_id=nl2sql.published_generation_release_id(
            _PROFILE_ID, use_ontology_context=request.use_ontology_context
        ),
        allowed=nl2sql._resolve_allowed_objects(_PROFILE_ID, request.allowed_objects),  # noqa: SLF001
    )


@pytest.fixture(autouse=True)
def _external_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "nl2sql_quality_evaluation_worker_mode", "external")


def test_evaluation_passes_production_ontology_context_to_each_engine(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-6347: 評価の生成は、本番のジョブと同じ公開版の文脈を 3 つの生成方法へ渡す。"""

    nl2sql, calls = _nl2sql(monkeypatch)
    published = _Published(monkeypatch, nl2sql, "snapshot-synthetic-1")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=_ENGINES,
        repeat_count=2,
        content=_xlsx([["A", "社員の一覧", "SELECT 1 FROM dual"]]),
        filename="cases.xlsx",
    )

    evaluation.run_job(job_id=submitted.job_id)

    expected = _production_context(nl2sql)
    assert expected is not None
    assert expected.startswith("# 公開版 snapshot-synthetic-1")
    # 業務プロファイルの許可範囲の外の表は、本番と同じく文脈に入らない。
    assert "OUTSIDE" not in expected
    assert sorted(call["engine"] for call in calls) == sorted(_ENGINES * 2)
    assert {call["ontology_context"] for call in calls} == {expected}
    # 用語集は本番の SQL の生成のジョブの既定（使わない）と同じ。fallback は評価でも許さない。
    assert {call["use_glossary"] for call in calls} == {False}
    assert {call["allow_deterministic_fallback"] for call in calls} == {False}
    # 文脈は job の実行ごとに 1 回だけ作る（評価の 1 回 + 本番との比較の 1 回）。
    assert [call[1] for call in published.context_calls] == ["snapshot-synthetic-1"] * 2
    job = evaluation.get_job(submitted.job_id)
    assert job.status == QualityEvaluationStatus.COMPLETED
    assert job.use_ontology_context is True
    assert job.ontology_release_id == "snapshot-synthetic-1"
    assert job.ontology_display_version == 7


def test_each_question_retrieves_once_for_three_engines(monkeypatch: pytest.MonkeyPatch) -> None:
    nl2sql, calls = _nl2sql(monkeypatch)
    published = _Published(monkeypatch, nl2sql, "snapshot-synthetic")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=_ENGINES,
        repeat_count=1,
        content=_xlsx(
            [["A", "合成の質問A", "SELECT 1 FROM dual"], ["B", "合成の質問B", "SELECT 2 FROM dual"]]
        ),
        filename="cases.xlsx",
    )
    evaluation.run_job(job_id=submitted.job_id)
    assert len(published.context_calls) == 2
    for question in ("合成の質問A", "合成の質問B"):
        assert {call["engine"] for call in calls if question in call["ontology_context"]} == set(
            _ENGINES
        )


def test_evaluation_without_published_release_passes_no_context_like_production(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-6347: 公開版が無いときは、本番のジョブと同じく文脈を渡さず、版は空で残す。"""

    nl2sql, calls = _nl2sql(monkeypatch)
    published = _Published(monkeypatch, nl2sql, "")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=_ENGINES,
        repeat_count=1,
        content=_xlsx([["A", "社員の一覧", "SELECT 1 FROM dual"]]),
        filename="cases.xlsx",
    )

    evaluation.run_job(job_id=submitted.job_id)

    assert _production_context(nl2sql) is None
    assert [call["ontology_context"] for call in calls] == [None, None, None]
    assert published.context_calls == []
    job = evaluation.get_job(submitted.job_id)
    assert job.status == QualityEvaluationStatus.COMPLETED
    assert job.ontology_release_id == ""
    assert job.ontology_display_version is None


def test_evaluation_without_ontology_is_explicit_and_recorded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-6347: 渡さない評価は設定で明示して選び、その設定と空の版が記録に残る。"""

    nl2sql, calls = _nl2sql(monkeypatch)
    _Published(monkeypatch, nl2sql, "snapshot-synthetic-1")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=[Nl2SqlEngine.ENTERPRISE_AI_DIRECT],
        repeat_count=1,
        content=_xlsx([["A", "社員の一覧", "SELECT 1 FROM dual"]]),
        filename="cases.xlsx",
        use_ontology_context=False,
        use_glossary=True,
    )

    evaluation.run_job(job_id=submitted.job_id)

    assert [call["ontology_context"] for call in calls] == [None]
    assert [call["use_glossary"] for call in calls] == [True]
    job = evaluation.get_job(submitted.job_id)
    assert job.use_ontology_context is False
    assert job.use_glossary is True
    assert job.ontology_release_id == ""


def test_evaluation_keeps_pinned_release_when_reclaimed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-6347: 固定した公開版は、別の版が公開された後の再実行でも変えない（本番のジョブと同じ）。"""

    nl2sql, calls = _nl2sql(monkeypatch)
    published = _Published(monkeypatch, nl2sql, "snapshot-synthetic-1")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=[Nl2SqlEngine.SELECT_AI],
        repeat_count=1,
        content=_xlsx([["A", "社員の一覧", "SELECT 1 FROM dual"]]),
        filename="cases.xlsx",
    )
    record = evaluation.peek_job_record(submitted.job_id)
    repository = evaluation._repository  # noqa: SLF001 - 固定済みの job を再現する
    repository.save_job(
        record.model_copy(
            update={"ontology_release_id": "snapshot-synthetic-1", "ontology_display_version": 7}
        )
    )
    expected = _production_context(nl2sql)
    published.release = "snapshot-synthetic-2"

    evaluation.run_job(job_id=submitted.job_id)

    assert expected is not None
    assert [call["ontology_context"] for call in calls] == [expected]
    job = evaluation.get_job(submitted.job_id)
    assert job.ontology_release_id == "snapshot-synthetic-1"
    assert job.ontology_display_version == 7


def test_evaluation_workbook_records_measured_ontology_release(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-6347: 結果の Excel に、測った公開版と生成の設定が残る（新旧の比較に使う）。

    投入した Excel に列を足す形（#4221）は「評価条件」の列、結果だけの形は「概要」のシートに書く。
    """

    nl2sql, _calls = _nl2sql(monkeypatch)
    _Published(monkeypatch, nl2sql, "snapshot-synthetic-1")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=[Nl2SqlEngine.SELECT_AI],
        repeat_count=1,
        content=_xlsx([["A", "社員の一覧", "SELECT 1 FROM dual"]]),
        filename="cases.xlsx",
    )
    evaluation.run_job(job_id=submitted.job_id)

    _filename, content = evaluation.results_workbook(submitted.job_id)

    sheet = load_workbook(io.BytesIO(content)).active
    headers = [cell.value for cell in sheet[1]]
    assert sheet.cell(2, headers.index("評価条件") + 1).value == (
        "オントロジーの文脈: 渡す\n"
        "オントロジーの公開版ID: snapshot-synthetic-1\n"
        "オントロジーの公開版: 7\n"
        "用語集: 使わない"
    )

    _forget_workbooks(evaluation)
    _filename, content = evaluation.results_workbook(submitted.job_id)
    summary = load_workbook(io.BytesIO(content))["概要"]
    rows = {row[0]: row[1] for row in summary.iter_rows(values_only=True) if row and row[0]}
    assert rows["オントロジーの文脈"] == "渡す"
    assert rows["オントロジーの公開版ID"] == "snapshot-synthetic-1"
    assert rows["オントロジーの公開版"] == 7
    assert rows["用語集"] == "使わない"


def test_published_display_version_reads_snapshot_of_the_same_profile() -> None:
    """D-6347: 評価に残す版番号は固定した公開版の snapshot から読む（他のプロファイルは除く）。"""

    records = {
        "snapshot-synthetic-1": {
            "artifact_type": "ontology_markdown_snapshot",
            "profile_id": _PROFILE_ID,
            "content": json.dumps({"display_version": 4}),
        }
    }
    runtime = ontology_router.OntologyApiRuntime.__new__(ontology_router.OntologyApiRuntime)
    runtime.store = SimpleNamespace(get_artifact=records.get)
    runtime._store_ready = True  # noqa: SLF001

    assert runtime.published_display_version(_PROFILE_ID, "snapshot-synthetic-1") == 4
    assert runtime.published_display_version("other_profile", "snapshot-synthetic-1") is None
    assert runtime.published_display_version(_PROFILE_ID, "") is None


def _legacy_record(evaluation: QualityEvaluationService, job_id: str) -> None:
    """#6348 より前の記録（PAYLOAD_JSON に新しい項目が無い）に戻して保存する。"""

    payload = evaluation.peek_job_record(job_id).model_dump(mode="json")
    for key in (
        "use_ontology_context",
        "use_glossary",
        "ontology_release_id",
        "ontology_display_version",
    ):
        payload.pop(key)
    evaluation._repository.save_job(  # noqa: SLF001 - 古い記録を再現する
        QualityEvaluationJobRecord.model_validate(payload)
    )


def test_legacy_evaluation_record_reads_as_without_ontology(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-6347: #6348 より前の記録は「渡した」と読まず、記録なし（渡していない）と出す。"""

    nl2sql, _calls = _nl2sql(monkeypatch)
    _Published(monkeypatch, nl2sql, "snapshot-synthetic-1")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=[Nl2SqlEngine.SELECT_AI],
        repeat_count=1,
        content=_xlsx([["A", "社員の一覧", "SELECT 1 FROM dual"]]),
        filename="cases.xlsx",
    )
    assert evaluation.get_job(submitted.job_id).use_ontology_context is True
    _legacy_record(evaluation, submitted.job_id)
    record = evaluation.peek_job_record(submitted.job_id)
    evaluation._repository.save_job(  # noqa: SLF001 - 完了した古い記録を再現する
        record.model_copy(update={"status": QualityEvaluationStatus.COMPLETED})
    )

    job = evaluation.get_job(submitted.job_id)
    assert job.use_ontology_context is None
    assert job.ontology_release_id is None
    _forget_workbooks(evaluation)
    _filename, content = evaluation.results_workbook(submitted.job_id)
    summary = load_workbook(io.BytesIO(content))["概要"]
    rows = {row[0]: row[1] for row in summary.iter_rows(values_only=True) if row and row[0]}
    assert rows["オントロジーの文脈"] == "記録なし（渡していない）"
    assert rows["オントロジーの公開版ID"] in ("", None)


def test_legacy_running_evaluation_continues_without_ontology(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """D-6347: 配備のときに実行中・待ちだった古い job は、版を固定せず渡さないまま続ける。"""

    nl2sql, calls = _nl2sql(monkeypatch)
    published = _Published(monkeypatch, nl2sql, "snapshot-synthetic-1")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=_ENGINES,
        repeat_count=1,
        content=_xlsx([["A", "社員の一覧", "SELECT 1 FROM dual"]]),
        filename="cases.xlsx",
    )
    _legacy_record(evaluation, submitted.job_id)

    evaluation.run_job(job_id=submitted.job_id)

    assert [call["ontology_context"] for call in calls] == [None, None, None]
    assert published.context_calls == []
    job = evaluation.get_job(submitted.job_id)
    assert job.status == QualityEvaluationStatus.COMPLETED
    assert job.use_ontology_context is None
    assert job.ontology_release_id == ""
    assert job.ontology_display_version is None


def test_cancel_during_retrieval_stops_generation(monkeypatch: pytest.MonkeyPatch) -> None:
    nl2sql, calls = _nl2sql(monkeypatch)
    _Published(monkeypatch, nl2sql, "snapshot-synthetic")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=_ENGINES,
        repeat_count=1,
        content=_xlsx([["A", "合成の質問", "SELECT 1 FROM dual"]]),
        filename="cases.xlsx",
    )
    queries = []

    def cancel(job: Any, question: str) -> str:
        queries.append(question)
        evaluation.cancel_job(job.job_id)
        return "中止"

    monkeypatch.setattr(evaluation, "_generation_ontology_context", cancel)
    evaluation.run_job(job_id=submitted.job_id)
    assert evaluation.get_job(submitted.job_id).status == QualityEvaluationStatus.CANCELLED
    assert queries == ["合成の質問"] and not calls


def test_one_retrieval_error_is_recorded_only_for_its_question(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    nl2sql, calls = _nl2sql(monkeypatch)
    _Published(monkeypatch, nl2sql, "snapshot-synthetic")
    evaluation = _evaluation(nl2sql)
    submitted = evaluation.submit(
        profile_id=_PROFILE_ID,
        engines=_ENGINES,
        repeat_count=1,
        content=_xlsx([["A", "合成A", "SELECT 1 FROM dual"], ["B", "合成B", "SELECT 2 FROM dual"]]),
        filename="cases.xlsx",
    )

    def context(job: Any, question: str) -> str:
        if question == "合成A":
            raise RuntimeError("取得に失敗")
        return question

    monkeypatch.setattr(evaluation, "_generation_ontology_context", context)
    evaluation.run_job(job_id=submitted.job_id)
    results = evaluation.list_results(job_id=submitted.job_id, limit=10).items
    assert len(results) == 6
    assert {r.case_no for r in results if r.generation_error} == {1}
    assert len(calls) == 3
