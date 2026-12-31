"""アップロードした Excel に結果の列を足す出力（#4221）のテスト。内容はすべて合成の値。"""

from __future__ import annotations

import importlib
import io
import logging
import zipfile
from pathlib import Path
from typing import Any

import httpx
import pytest
from test_nl2sql_quality_evaluation import (
    _evaluation_job,
    _forget_workbooks,
    _judge,
    _LobPayload,
    _QualityEvaluationOracleConnectionFactory,
    _QualityEvaluationOracleCursor,
    _service,
)

from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationJudge,
    QualityEvaluationStatus,
    QualityEvaluationVerdict,
)
from app.features.nl2sql.quality_evaluation_service import (
    _STATUS_LABELS,
    _VERDICT_LABELS,
    QualityEvaluationService,
)
from app.features.nl2sql.quality_evaluation_store import OracleQualityEvaluationRepository
from app.main import app
from app.settings import get_settings

openpyxl = importlib.import_module("openpyxl")
styles = importlib.import_module("openpyxl.styles")
_SQL = "SELECT 1 FROM dual"


@pytest.fixture(autouse=True)
def _external_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "nl2sql_quality_evaluation_worker_mode", "external")


def _source() -> bytes:
    """説明のシートが先にあり、同じ質問の行・空の行・式・書式・注記を持つ評価ケース。"""
    book = openpyxl.Workbook()
    readme = book.active
    readme.title = "説明"
    readme.append(["合成の説明", 1])
    sheet = book.create_sheet("Cases")
    sheet.append(["社内メモ", "質問", "期待SQL", "集計"])
    sheet.append(["メモ A", "同じ質問", _SQL, "=1+1"])
    sheet.append([None, None, None])
    sheet.append(["メモ B", "同じ質問", _SQL])
    sheet.append(["メモ C", "別の質問", _SQL])
    sheet["A9"] = "表の外の注記"
    sheet["B1"].font = styles.Font(bold=True, color="FF0000")
    sheet["A2"].fill = styles.PatternFill("solid", fgColor="FFFF00")
    sheet["A4"].comment = importlib.import_module("openpyxl.comments").Comment(
        "合成のコメント", "作成者"
    )
    sheet.column_dimensions["B"].width = 41
    sheet.freeze_panes = "A2"
    output = io.BytesIO()
    book.save(output)
    return output.getvalue()


def _submit(
    service: QualityEvaluationService,
    *,
    content: bytes | None = None,
    repeat_count: int = 1,
) -> str:
    return service.submit(
        profile_id="default",
        repeat_count=repeat_count,
        content=content if content is not None else _source(),
        filename="合成の名前.xlsx",
    ).job_id


def _book(service: QualityEvaluationService, job_id: str) -> Any:
    return openpyxl.load_workbook(io.BytesIO(service.results_workbook(job_id)[1]))


def _columns(sheet: Any) -> dict[str, int]:
    return {str(cell.value): cell.column for cell in sheet[1] if cell.value}


def test_uploaded_sheets_cells_and_formats_are_kept() -> None:
    service = _service(generation_runner=lambda *_args: _SQL, judge_runner=_judge)
    job_id = _submit(service)
    service.run_job(job_id=job_id)

    before, after = openpyxl.load_workbook(io.BytesIO(_source())), _book(service, job_id)

    assert after.sheetnames == ["説明", "Cases"]
    for title in after.sheetnames:
        for row in before[title].iter_rows():
            for cell in row:
                copied = after[title][cell.coordinate]
                assert copied.value == cell.value
                assert repr(copied.font) == repr(cell.font)
                assert repr(copied.fill) == repr(cell.fill)
    sheet = after["Cases"]
    assert sheet["A4"].comment.text == "合成のコメント"
    assert sheet.column_dimensions["B"].width == 41
    assert sheet.freeze_panes == "A2"


async def test_import_api_reports_rows_and_columns_without_saving() -> None:
    """検証の API は、誤りの行・列か読み込んだケースを返し、評価を作らない（D-7500）。"""

    def book(*rows: list[object]) -> bytes:
        workbook = openpyxl.Workbook()
        for row in (["ケースID", "質問", "期待SQL"], *rows):
            workbook.active.append(row)
        output = io.BytesIO()
        workbook.save(output)
        return output.getvalue()

    path = "/api/nl2sql/quality-evaluations"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        before = (await client.get(path)).json()["data"]["total"]
        good = await client.post(
            f"{path}/cases/import", files={"file": ("a.xlsx", book([None, "合成の質問", _SQL]))}
        )
        bad = await client.post(
            f"{path}/cases/import",
            files={"file": ("b.xlsx", book(["X", "", _SQL], ["X", "質問", "DROP TABLE t"]))},
        )
        broken = await client.post(f"{path}/cases/import", files={"file": ("c.xlsx", b"x")})
        after = (await client.get(path)).json()["data"]["total"]

    data = good.json()["data"]
    assert (data["file_name"], data["error_count"]) == ("a.xlsx", 0)
    assert [(c["excel_row"], c["case_id"], c["question"]) for c in data["cases"]] == [
        (2, "CASE-0001", "合成の質問")
    ]
    data = bad.json()["data"]
    assert data["cases"] == []
    assert [(e["row"], e["column"]) for e in data["errors"]] == [
        (2, "質問"),
        (3, "期待SQL"),
        (3, "ケースID"),
    ]
    assert broken.json()["data"]["errors"][0]["row"] is None
    assert after == before


def test_results_follow_row_numbers_for_each_repetition() -> None:
    """同じ質問が複数の行にあっても、投入のときの行番号の行に、試行ごとの結果が付く。"""
    calls: dict[str, int] = {}

    def run(question: str, _profile_id: str) -> str:
        calls[question] = calls.get(question, 0) + 1
        return f"SELECT '{question}-{calls[question]}' FROM dual"

    service = _service(generation_runner=run, judge_runner=_judge)
    job_id = _submit(service, repeat_count=4)
    service.run_job(job_id=job_id)

    sheet = _book(service, job_id)["Cases"]
    columns = _columns(sheet)
    results = service.list_results(job_id=job_id, limit=100).items
    assert len(results) == 12
    seen = set()
    for result in results:
        prefix = f"{result.repetition_no}回目"
        generated = sheet.cell(result.excel_row, columns[f"評価結果: {prefix}: 生成SQL"]).value
        assert generated == result.generated_sql
        assert sheet.cell(result.excel_row, columns[f"評価結果: {prefix}: 状態"]).value == "完了"
        seen.add(generated)
    # 値がすべて違うので、行・列を取り違えれば上の比較で分かる。
    assert len(seen) == 12
    assert {result.excel_row for result in results} == {2, 4, 5}
    # 空の行・表の外の行には書かない。
    first = columns["評価結果: 1回目: 状態"]
    for number in (3, 9):
        assert all(sheet.cell(number, column).value is None for column in range(first, 100))


def test_all_result_items_are_written_for_one_attempt() -> None:
    def judge(*_args: object) -> QualityEvaluationJudge:
        return QualityEvaluationJudge(
            verdict=QualityEvaluationVerdict.INCORRECT,
            confidence=0.25,
            summary="概要の文",
            differences=["差分 1", "差分 2"],
            risks=["リスク 1"],
            correction_suggestion="=1+1",
        )

    service = _service(generation_runner=lambda *_args: _SQL, judge_runner=judge)
    job_id = _submit(service)
    service.run_job(job_id=job_id)

    sheet = _book(service, job_id)["Cases"]
    columns = _columns(sheet)
    # 結果の項目は、結果だけの Excel の「評価結果」のシートと同じ（1 回だけの評価は回を書かない）。
    _forget_workbooks(service)
    details = _book(service, job_id)["評価結果"]
    only = _columns(details)
    items = [name for name, column in only.items() if only["生成SQL"] <= column < only["人手判定"]]
    assert len(items) == 18
    for name in items:
        assert (
            sheet.cell(2, columns[f"評価結果: {name}"]).value == details.cell(2, only[name]).value
        )
    assert sheet.cell(2, columns["評価結果: LLM判定"]).value == "誤り"
    assert sheet.cell(2, columns["評価結果: 差分"]).value == "差分 1\n差分 2"
    suggestion = sheet.cell(2, columns["評価結果: 修正提案"])
    assert (suggestion.value, suggestion.data_type) == ("=1+1", "s")
    # 人が書き込む欄だけは接頭辞なしで、最後に 1 組だけの空欄（D-7494）。
    added = list(columns)[list(columns).index("集計") + 1 :]
    assert [name for name in added if not name.startswith("評価結果: ")] == [
        "人手判定",
        "人手コメント",
    ]
    assert list(columns)[-2:] == ["人手判定", "人手コメント"]
    assert sheet.cell(2, columns["人手判定"]).value is None


def test_verdict_labels_are_the_same_as_the_screen() -> None:
    """結果の Excel の判定・状態は、画面の i18n と同じ語（D-7494）。"""
    i18n = (Path(__file__).resolve().parents[2] / "frontend/src/lib/i18n.ts").read_text("utf-8")
    for kind, labels in (("verdict", _VERDICT_LABELS), ("status", _STATUS_LABELS)):
        for value, label in labels.items():
            assert f'"qualityEvaluation.{kind}.{value.value}": "{label}"' in i18n
    assert set(_VERDICT_LABELS) == set(QualityEvaluationVerdict)
    assert set(_STATUS_LABELS) == set(QualityEvaluationStatus)


@pytest.mark.parametrize("repeat_count", [1, 2])
def test_result_workbook_can_be_used_as_the_next_input(repeat_count: int) -> None:
    """結果の Excel を評価の Excel として入れ直しても、足した列は読み込みの邪魔をしない。"""
    service = _service(generation_runner=lambda *_args: "SELECT 2 FROM dual", judge_runner=_judge)
    first = _submit(service, repeat_count=repeat_count)
    service.run_job(job_id=first)
    result = service.results_workbook(first)[1]

    cases = service.parse_cases(result, "結果.xlsx")

    assert cases == service.parse_cases(_source(), "元.xlsx")
    # 2 回目の結果は、前の結果の列を残したまま右に足す。
    second = _submit(service, content=result, repeat_count=repeat_count)
    service.run_job(job_id=second)
    sheet = _book(service, second)["Cases"]
    names = [cell.value for cell in sheet[1]]
    assert names.count("質問") == names.count("期待SQL") == 1
    assert names.count("人手判定") == 2


def test_cancelled_job_marks_attempts_without_results_as_not_run() -> None:
    service = _service(judge_runner=_judge, readiness_provider=_ready)

    def run(question: str, _profile_id: str) -> str:
        if question == "別の質問":
            raise RuntimeError("合成の失敗")
        return _SQL

    service._generation_runner = run
    job_id = _submit(service, repeat_count=2)
    service.run_job(job_id=job_id)
    # 途中で中止した job（結果が一部だけ残る）を再現する。
    repository: Any = service._repository
    for key in [(job_id, 1, 2), (job_id, 2, 1)]:
        repository._results.pop(key)
    repository._results.pop((job_id, 2, 2))
    job = service.peek_job_record(job_id)
    repository.save_job(job.model_copy(update={"status": QualityEvaluationStatus.CANCELLED}))

    sheet = _book(service, job_id)["Cases"]
    columns = _columns(sheet)
    states = {
        number: [sheet.cell(number, columns[f"評価結果: {i}回目: 状態"]).value for i in (1, 2)]
        for number in (2, 4, 5)
    }
    assert states == {2: ["完了", "未実行"], 4: ["未実行", "未実行"], 5: ["エラー", "エラー"]}
    assert sheet.cell(2, columns["評価結果: 2回目: 生成SQL"]).value is None
    assert sheet.cell(5, columns["評価結果: 1回目: 生成エラー"]).value


def _ready(_profile_id: str | None) -> tuple[bool, str]:
    return True, ""


def test_active_sheet_is_used_when_no_sheet_is_named_cases() -> None:
    book = openpyxl.Workbook()
    book.active.title = "先頭"
    sheet = book.create_sheet("二番目")
    sheet.append(["質問", "期待SQL"])
    sheet.append(["合成の質問", _SQL])
    book.active = 1
    output = io.BytesIO()
    book.save(output)
    service = _service(generation_runner=lambda *_args: _SQL, judge_runner=_judge)
    job_id = _submit(service, content=output.getvalue())
    service.run_job(job_id=job_id)

    result = _book(service, job_id)

    assert result["先頭"].max_column == 1
    assert result["二番目"]["C1"].value == "評価結果: 状態"
    assert result["二番目"]["C2"].value == "完了"


def test_job_submitted_before_the_update_returns_the_results_only_file() -> None:
    service = _service(generation_runner=lambda *_args: _SQL, judge_runner=_judge)
    service._repository.save_job(_evaluation_job("old", status=QualityEvaluationStatus.COMPLETED))
    assert _book(service, "old").sheetnames == ["概要", "評価結果"]


def test_file_without_room_for_columns_falls_back_without_logging_its_content(
    caplog: pytest.LogCaptureFixture,
) -> None:
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = "cases"
    sheet.append(["質問", "期待SQL"])
    sheet.append(["合成の質問", _SQL])
    sheet["XFD2"] = "右端の値"
    output = io.BytesIO()
    book.save(output)
    service = _service(generation_runner=lambda *_args: _SQL, judge_runner=_judge)
    job_id = _submit(service, content=output.getvalue())
    service.run_job(job_id=job_id)

    with caplog.at_level(logging.WARNING):
        result = _book(service, job_id)

    assert result.sheetnames == ["概要", "評価結果"]
    record = next(
        item
        for item in caplog.records
        if item.message == "quality_evaluation_source_workbook_append_failed"
    )
    assert record.levelno == logging.WARNING
    text = str(record.__dict__)
    assert job_id in text
    assert not any(word in text for word in ("合成の質問", "右端の値", "合成の名前"))


@pytest.mark.parametrize("broken", ["row_number", "storage"])
def test_unexpected_failure_still_returns_the_results_only_file(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, broken: str
) -> None:
    """想定外の形のファイルと原本の読み出しの失敗でも、結果は取れる（中身はログに出さない）。"""
    service = _service(generation_runner=lambda *_args: _SQL, judge_runner=_judge)
    job_id = _submit(service)
    service.run_job(job_id=job_id)
    repository: Any = service._repository
    if broken == "row_number":
        source = io.BytesIO()
        with (
            zipfile.ZipFile(io.BytesIO(repository.get_workbook(job_id))) as before,
            zipfile.ZipFile(source, "w") as after,
        ):
            for name in before.namelist():
                data = before.read(name)
                if name.startswith("xl/worksheets/"):
                    data = data.replace(b'<row r="2"', b'<row r="2.0"')
                after.writestr(name, data)
        repository._workbooks[job_id] = source.getvalue()
    else:

        def fail(_job_id: str) -> bytes:
            raise RuntimeError("合成の秘密の値")

        monkeypatch.setattr(repository, "get_workbook", fail)

    with caplog.at_level(logging.WARNING):
        book = _book(service, job_id)

    assert book.sheetnames == ["概要", "評価結果"]
    [record] = [
        item
        for item in caplog.records
        if item.message == "quality_evaluation_source_workbook_append_failed"
    ]
    assert vars(record)["reason"] == ("ValueError" if broken == "row_number" else "RuntimeError")


def test_deleting_a_job_deletes_its_workbook() -> None:
    service = _service(generation_runner=lambda *_args: _SQL, judge_runner=_judge)
    job_id, kept = _submit(service), _submit(service)
    service.run_job(job_id=job_id)
    assert service._repository.get_workbook(job_id) == _source_of(service, job_id)

    service.delete_job(job_id)

    assert service._repository.get_workbook(job_id) is None
    assert service._repository.get_workbook(kept) is not None


def _source_of(service: QualityEvaluationService, job_id: str) -> bytes:
    content = service._repository.get_workbook(job_id)
    assert content is not None and content.startswith(b"PK")
    return content


# ---- Oracle の repository ----


class _BlobCursor(_QualityEvaluationOracleCursor):
    fail_on = ""

    def setinputsizes(self, **sizes: Any) -> None:
        self.executed.append(("setinputsizes", sizes))

    def execute(self, sql: str, binds: Any = None) -> None:
        if self.fail_on and self.fail_on in sql:
            raise RuntimeError("合成の失敗")
        super().execute(sql, binds)


class _BlobConnectionFactory(_QualityEvaluationOracleConnectionFactory):
    fail_on = ""

    def __call__(self) -> Any:
        connection: Any = super().__call__()

        def cursor() -> _QualityEvaluationOracleCursor:
            opened = _BlobCursor(connection, connection._result_sets)
            opened.fail_on = self.fail_on
            connection.cursors.append(opened)
            return opened

        connection.cursor = cursor
        return connection


def test_oracle_repository_saves_job_and_workbook_in_one_transaction() -> None:
    import oracledb

    factory = _BlobConnectionFactory([[]])
    repository = OracleQualityEvaluationRepository(connection_factory=factory)

    repository.save_job(_evaluation_job("job-1"), workbook=b"PK-content")

    (connection,) = factory.connections
    merge, sizes, insert = connection.cursors[0].executed
    assert merge[0].startswith("MERGE INTO NL2SQL_EVALUATION_JOBS")
    assert sizes == ("setinputsizes", {"content": oracledb.DB_TYPE_BLOB})
    assert insert[0].startswith("INSERT INTO NL2SQL_EVALUATION_WORKBOOKS")
    assert insert[1] == {"job_id": "job-1", "content": b"PK-content"}
    assert (connection.commits, connection.rollbacks) == (1, 0)


def test_oracle_repository_leaves_no_job_when_the_workbook_cannot_be_saved() -> None:
    factory = _BlobConnectionFactory([[]])
    factory.fail_on = "NL2SQL_EVALUATION_WORKBOOKS"
    repository = OracleQualityEvaluationRepository(connection_factory=factory)

    with pytest.raises(RuntimeError):
        repository.save_job(_evaluation_job("job-1"), workbook=b"PK-content")

    (connection,) = factory.connections
    assert (connection.commits, connection.rollbacks) == (0, 1)


def test_oracle_repository_reads_the_workbook_only_on_request() -> None:
    payload: Any = b"PK-content"
    job = _evaluation_job("job-1").model_dump_json()
    factory = _BlobConnectionFactory(
        [
            [[(_LobPayload(payload),)]],
            [[]],
            [[(_LobPayload(job),)]],
            [[(1,)], [(_LobPayload(job), None)]],
            [[("job-1", _LobPayload(job))]],
            [],
        ]
    )
    repository = OracleQualityEvaluationRepository(connection_factory=factory)

    # 接続を閉じた後の LOB は読めない（見本の接続が例外にする）。
    assert repository.get_workbook("job-1") == b"PK-content"
    assert repository.get_workbook("old-job") is None
    repository.get_job("job-1")
    repository.list_jobs(offset=0, limit=10)
    repository.claim_job(worker_id="worker", lease_seconds=60)
    repository.save_job(_evaluation_job("job-1"))

    others = [
        sql
        for connection in factory.connections[2:]
        for cursor in connection.cursors
        for sql, _binds in cursor.executed
    ]
    assert others
    assert not any("WORKBOOKS" in sql for sql in others)
