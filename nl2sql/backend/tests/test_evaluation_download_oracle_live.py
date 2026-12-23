"""実 HTTP から取得した評価ブックを開き、Oracle 上の結果と現在の権限を照合する。"""

from __future__ import annotations

import importlib
import io
import os
from collections.abc import Iterator
from dataclasses import dataclass, replace
from typing import Any
from uuid import uuid4

import pytest
import test_revoked_profile_oracle_live as live

from app.features.nl2sql.models import Nl2SqlEngine as Engine
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationCase as Case,
)
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationDeterministicAnalysis as Analysis,
)
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationJobRecord as Job,
)
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationJudge as Judge,
)
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationResult as Result,
)
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationStatus as Status,
)
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationVerdict as Verdict,
)
from app.features.nl2sql.quality_evaluation_store import OracleQualityEvaluationRepository

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合検査のみ"
)
access = live.access
server = live.server


@dataclass
class _Export:
    actor: live.Access
    repo: OracleQualityEvaluationRepository
    job: Job

    @property
    def path(self) -> str:
        return f"quality-evaluations/{self.job.job_id}/results.xlsx"

    def update(self, **values: Any) -> None:
        self.job = self.repo.save_job(self.job.model_copy(update=values))

    def append(
        self, case: int = 1, *, engine: Engine = Engine.SELECT_AI, repeat: int = 1, **values: Any
    ) -> None:
        item = self.job.cases[case - 1]
        row = Result(
            result_id=uuid4().hex,
            job_id=self.job.job_id,
            created_at=self.job.created_at,
            engine=engine,
            repetition_no=repeat,
            **item.model_dump(),
            **values,
        )
        assert self.repo.save_result(row)

    def book(self) -> Any:
        response = self.actor.get(self.path)
        assert (
            response.headers["content-type"]
            == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        assert response.headers["content-disposition"].endswith(f'_{self.job.job_id}.xlsx"')
        book = importlib.import_module("openpyxl").load_workbook(io.BytesIO(response.content))
        assert book.sheetnames == ["概要", "評価結果"]
        return book

    def details(self) -> list[dict[str, Any]]:
        rows = iter(self.book()["評価結果"].values)
        headers = next(rows)
        return [dict(zip(headers, row, strict=True)) for row in rows]

    def reject(self, status: int) -> None:
        response = self.actor.client.get("/api/nl2sql/" + self.path)
        assert response.status_code == status
        assert "content-disposition" not in response.headers
        assert not response.content.startswith(b"PK")
        assert self.job.job_id not in response.text


@pytest.fixture
def export(access: live.Access, live_catalog_adapter: OracleNl2SqlAdapter) -> Iterator[_Export]:
    repo = OracleQualityEvaluationRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    existing = repo.get_job(access.removed)
    assert existing
    case = Case(
        case_no=1,
        case_id="合成A",
        excel_row=2,
        question="合成の質問",
        expected_sql="SELECT 1 FROM dual",
    )
    job = repo.save_job(existing.model_copy(update={"job_id": str(uuid4()), "cases": [case]}))
    try:
        yield _Export(access, repo, job)
    finally:
        repo.delete_job(job.job_id)


def test_version_is_data_and_engine_counts_have_a_header(export: _Export) -> None:
    export.update(
        use_ontology_context=True,
        ontology_release_id=uuid4().hex,
        ontology_display_version=7,
        use_glossary=True,
    )
    export.append(generated_sql="SELECT 1 FROM dual")
    summary = export.book()["概要"]
    rows = {row[0].value: row for row in summary.rows if row[0].value}
    assert rows["オントロジーの公開版ID"][1].value == export.job.ontology_release_id
    assert rows["オントロジーの公開版"][1].value == 7
    assert rows["用語集"][1].value == "使う"
    assert rows["エンジン"][0].font.bold
    assert not rows["オントロジーの公開版"][1].font.bold


def test_evaluation_permission_revoked_without_removing_profile(export: _Export) -> None:
    export.append()
    export.book()
    role = export.actor.role
    export.actor.store.update_role(
        replace(role, permissions=role.permissions - {"menu.evaluation"}),
        expected_version=role.version,
    )
    export.reject(403)
    assert export.repo.get_job(export.job.job_id)


def test_regrant_restores_only_permitted_file(export: _Export) -> None:
    export.append()
    actor = export.actor
    restricted = actor.store.update_role(
        replace(actor.role, allowed_profile_ids={actor.kept}), expected_version=actor.role.version
    )
    export.reject(403)
    actor.store.update_role(
        replace(restricted, allowed_profile_ids={actor.removed}),
        expected_version=restricted.version,
    )
    assert export.details()[0]["質問"] == "合成の質問"
    actor.forbidden(f"quality-evaluations/{actor.kept}/results.xlsx")


def test_anonymous_download_rejected(export: _Export) -> None:
    export.append()
    export.book()
    export.actor.client.cookies.clear()
    export.reject(401)


def test_revoked_job_hides_status_before_export_check(export: _Export) -> None:
    export.update(status=Status.PENDING)
    export.reject(409)
    export.actor.revoke()
    export.reject(403)


def test_deleted_evaluation_no_longer_downloadable(export: _Export) -> None:
    export.append()
    export.book()
    assert (
        export.actor.client.delete(
            f"/api/nl2sql/quality-evaluations/{export.job.job_id}"
        ).status_code
        == 200
    )
    export.reject(404)
    assert not export.repo.all_results(export.job.job_id)


def test_running_job_exposes_partial_page_but_not_file(export: _Export) -> None:
    export.update(status=Status.RUNNING, repeat_count=2, total_attempts=2)
    export.append(generated_sql="SELECT 1 FROM dual")
    page = export.actor.get(f"quality-evaluations/{export.job.job_id}/results").json()["data"]
    assert page["total"] == 1
    export.reject(409)
    export.append(repeat=2, generated_sql="SELECT 2 FROM dual")
    export.update(status=Status.COMPLETED, completed_attempts=2)
    assert [item["繰り返し番号"] for item in export.details()] == [1, 2]


def test_cancelled_job_preserves_only_completed_attempts(export: _Export) -> None:
    export.update(status=Status.CANCELLED, repeat_count=3, total_attempts=3, completed_attempts=1)
    export.append(generated_sql="SELECT 1 FROM dual")
    book = export.book()
    rows = {row[0]: row[1] for row in book["概要"].values}
    assert rows["状態"] == "cancelled" and rows["総試行回数"] == 3
    assert book["評価結果"].max_row == 2


def test_failed_empty_job_exports_no_phantom_rows(export: _Export) -> None:
    export.update(status=Status.FAILED)
    book = export.book()
    assert book["評価結果"].max_row == 1
    assert book["評価結果"].auto_filter.ref == "A1:AA1"
    assert dict((row[0], row[1]) for row in book["概要"].values)["状態"] == "failed"


def test_all_cases_exported_across_result_pages(export: _Export) -> None:
    cases = [
        Case(
            case_no=i,
            case_id=f"合成{i}",
            excel_row=2 * i,
            question=f"質問{i}",
            expected_sql=f"SELECT {i} FROM dual",
        )
        for i in range(1, 5)
    ]
    export.update(cases=cases, total_attempts=4, completed_attempts=4)
    for i in (4, 1, 3, 2):
        export.append(i, generated_sql=cases[i - 1].expected_sql)
    path = f"quality-evaluations/{export.job.job_id}/results"
    pages = [
        export.actor.get(f"{path}?offset={offset}&limit=2").json()["data"] for offset in (0, 2)
    ]
    assert [page["has_next"] for page in pages] == [True, False]
    results = [row for page in pages for row in page["items"]]
    assert [(row["ケースID"], row["Excel行"], row["生成SQL"]) for row in export.details()] == [
        (r["case_id"], r["excel_row"], r["generated_sql"]) for r in results
    ]


def test_excel_formula_like_values_are_plain_text(export: _Export) -> None:
    case = export.job.cases[0].model_copy(update={"question": "=1+1", "case_id": "=2+2"})
    export.update(cases=[case], profile_name="=3+3")
    export.append(generated_sql="=4+4", judge_error="=5+5")
    book = export.book()
    assert not any(cell.data_type == "f" for sheet in book for row in sheet.rows for cell in row)
    assert book["概要"]["B3"].value == "=3+3"
    assert [book["評価結果"][cell].value for cell in ("B2", "D2", "H2", "Y2")] == [
        "=2+2",
        "=1+1",
        "=4+4",
        "=5+5",
    ]


def test_judge_notes_keep_unicode_and_line_breaks(export: _Export) -> None:
    judge = Judge(
        verdict=Verdict.UNCERTAIN,
        confidence=0.75,
        summary="要確認",
        differences=["列", "件数"],
        risks=["集計", "重複"],
        correction_suggestion="条件を再確認",
    )
    export.append(judge=judge, verdict=Verdict.UNCERTAIN, generated_sql="SELECT 2 FROM dual")
    row = export.details()[0]
    assert (row["LLM判定"], row["確信度"], row["LLM分析概要"]) == ("uncertain", 0.75, "要確認")
    assert (row["差分"], row["LLMリスク"], row["修正提案"]) == (
        "列\n件数",
        "集計\n重複",
        "条件を再確認",
    )
    assert row["人手判定"] is None and row["人手コメント"] is None


def test_generation_and_judgement_errors_remain_separate(export: _Export) -> None:
    export.update(status=Status.COMPLETED_WITH_ERRORS, repeat_count=2, total_attempts=2)
    export.append(generation_error="生成の失敗")
    export.append(repeat=2, generated_sql="SELECT 2 FROM dual", judge_error="判定の失敗")
    first, second = export.details()
    assert (first["生成エラー"], first["LLM分析エラー"], first["生成SQL"]) == (
        "生成の失敗",
        None,
        None,
    )
    assert (second["生成エラー"], second["LLM分析エラー"], second["生成SQL"]) == (
        None,
        "判定の失敗",
        "SELECT 2 FROM dual",
    )
    assert next(row for row in export.book()["概要"].values if row[0] == "Select AI") == (
        "Select AI",
        0.5,
        0,
        0,
        0,
        2,
        1,
        2,
    )


def test_checked_and_skipped_safety_checks_differ_by_engine(export: _Export) -> None:
    export.update(engines=[Engine.SELECT_AI, Engine.ENTERPRISE_AI_DIRECT], total_attempts=2)
    export.append(deterministic_analysis=Analysis(safety_checked=False))
    export.append(
        engine=Engine.ENTERPRISE_AI_DIRECT,
        deterministic_analysis=Analysis(
            is_safe=True, is_select_only=True, referenced_objects=["A", "B"]
        ),
    )
    rows = {row["エンジン"]: row for row in export.details()}
    assert rows["Select AI"]["SELECTのみ"] == "省略"
    assert rows["Enterprise AI Direct"]["SELECTのみ"] == "OK"
    assert rows["Enterprise AI Direct"]["参照オブジェクト"] == "A\nB"


def test_repeated_sql_consistency_and_counts_are_per_engine(export: _Export) -> None:
    export.update(
        engines=[Engine.SELECT_AI, Engine.SELECT_AI_AGENT], repeat_count=2, total_attempts=4
    )
    for engine in export.job.engines:
        for repeat in (1, 2):
            sql = f"SELECT {repeat if engine == Engine.SELECT_AI else 1} FROM dual"
            verdict = (
                Verdict.CORRECT if sql == export.job.cases[0].expected_sql else Verdict.INCORRECT
            )
            export.append(
                engine=engine, repeat=repeat, generated_sql=sql, normalized_sql=sql, verdict=verdict
            )
    summary = {row[0]: row[1:] for row in export.book()["概要"].values}
    assert summary["Select AI"] == (1, 1, 1, 0, 0, 0.5, 0)
    assert summary["Select AI Agent"] == (1, 2, 0, 0, 0, 1, 0)


def test_invalid_control_characters_are_removed_only_on_export(export: _Export) -> None:
    original = "先頭\x01\n末尾"
    export.append(generation_error=original)
    assert export.details()[0]["生成エラー"] == "先頭\n末尾"
    assert export.repo.all_results(export.job.job_id)[0].generation_error == original


def _uploaded_workbook() -> bytes:
    """32,767 byte を超える（RAW の bind に収まらない）合成の評価ケース。"""
    openpyxl = importlib.import_module("openpyxl")
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = "cases"
    sheet.append(["社内メモ", "質問", "期待SQL"])
    sheet.append(["メモA", "合成の質問", "SELECT 1 FROM dual"])
    sheet.append(["空の行の前", None, None])
    sheet.append(["メモB", "合成の質問", "SELECT 1 FROM dual"])
    other = book.create_sheet("別のシート")
    for _ in range(2_000):
        other.append([uuid4().hex])
    output = io.BytesIO()
    book.save(output)
    assert len(output.getvalue()) > 32_767
    return output.getvalue()


def _uploaded_cases(export: _Export) -> list[Case]:
    first = export.job.cases[0]
    return [first, first.model_copy(update={"case_no": 2, "case_id": "合成B", "excel_row": 4})]


def _uploaded_book(export: _Export) -> Any:
    response = export.actor.get(export.path)
    return importlib.import_module("openpyxl").load_workbook(io.BytesIO(response.content))


def test_uploaded_workbook_is_returned_with_results_on_its_rows(export: _Export) -> None:
    source = _uploaded_workbook()
    export.repo.save_job(export.job, workbook=source)
    # 進捗の更新は原本を変えない。
    export.update(cases=_uploaded_cases(export), repeat_count=2, total_attempts=4)
    export.append(2, generated_sql="SELECT 'B' FROM dual")
    export.append(1, generated_sql="SELECT 'A' FROM dual")
    assert export.repo.get_workbook(export.job.job_id) == source

    book = _uploaded_book(export)

    assert book.sheetnames == ["cases", "別のシート"]
    assert book["別のシート"].max_row == 2_000
    sheet = book["cases"]
    columns = {cell.value: cell.column for cell in sheet[1]}
    generated = columns["Select AI（1回目）: 生成SQL"]
    assert [sheet.cell(row, generated).value for row in (2, 3, 4)] == [
        "SELECT 'A' FROM dual",
        None,
        "SELECT 'B' FROM dual",
    ]
    assert sheet.cell(2, columns["Select AI（2回目）: 状態"]).value == "未実行"
    assert [sheet.cell(row, 1).value for row in (2, 3, 4)] == ["メモA", "空の行の前", "メモB"]


def test_uploaded_workbook_is_deleted_with_its_job(export: _Export) -> None:
    export.repo.save_job(export.job, workbook=_uploaded_workbook())
    export.append(generated_sql="SELECT 1 FROM dual")
    assert _uploaded_book(export).sheetnames == ["cases", "別のシート"]
    assert export.repo.delete_job(export.job.job_id)
    assert export.repo.get_workbook(export.job.job_id) is None
    export.reject(404)


def test_uploaded_workbook_is_hidden_after_the_profile_is_revoked(export: _Export) -> None:
    export.repo.save_job(export.job, workbook=_uploaded_workbook())
    export.actor.revoke()
    export.reject(403)


def test_job_change_is_rolled_back_when_its_workbook_cannot_be_saved(export: _Export) -> None:
    source = _uploaded_workbook()
    export.repo.save_job(export.job, workbook=source)
    changed = export.job.model_copy(update={"profile_name": "保存しない変更"})
    # 原本は job に 1 つだけ（主キー）。2 つ目の保存の失敗で、同じ transaction の job も戻る。
    with pytest.raises(importlib.import_module("oracledb").IntegrityError):
        export.repo.save_job(changed, workbook=source)
    saved = export.repo.get_job(export.job.job_id)
    assert saved and saved.profile_name == export.job.profile_name
