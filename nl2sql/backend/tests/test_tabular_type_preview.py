"""取込の推定・型の補正・実行しないプレビューの契約。"""

import base64
from contextlib import nullcontext
from datetime import datetime
from unittest.mock import MagicMock, Mock

import pytest
from pydantic import ValidationError

from app.features.nl2sql.models import CsvImportColumn, DbAdminImportTabularRequest
from app.features.nl2sql.oracle_adapter import (
    OracleAdapterError,
    OracleNl2SqlAdapter,
    match_tabular_columns,
    tabular_table_ddl,
)
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.settings import get_settings


@pytest.mark.parametrize(
    "values,expected",
    [
        (["2026-01-02", "2026-02-03"], "DATE"),
        (["2026-01-02T12:30:00"], "TIMESTAMP"),
        (["2026-01-02T12:30:00+09:00"], "TIMESTAMP WITH TIME ZONE"),
        (["2026-02-30"], "VARCHAR2(255 CHAR)"),
        (["00123"], "VARCHAR2(255 CHAR)"),
        (["a" * 300], "VARCHAR2(600 CHAR)"),
        (["a" * 3000], "VARCHAR2(4000 CHAR)"),
    ],
)
def test_inference_has_capacity_and_parses_only_valid_dates(
    values: list[str], expected: str
) -> None:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    assert service._infer_csv_data_type(values) == expected


def test_text_capacity_is_configurable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "nl2sql_csv_import_text_min_chars", 20)
    monkeypatch.setattr(get_settings(), "nl2sql_csv_import_text_growth_factor", 3.0)
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    assert service._infer_csv_data_type(["a" * 10]) == "VARCHAR2(30 CHAR)"


def test_preview_never_executes_even_with_confirmation(monkeypatch: pytest.MonkeyPatch) -> None:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    adapter = Mock()
    monkeypatch.setattr(service, "_oracle_adapter", adapter)
    monkeypatch.setattr(service, "_use_oracle_runtime", lambda: True)
    monkeypatch.setattr(service, "_current_schema_owner", lambda: "APP")
    result = service.import_db_admin_tabular(
        DbAdminImportTabularRequest(
            table_name="TABLE_A",
            content_base64=base64.b64encode(b"ID,VALUE\n1,abc\n").decode(),
            preview=True,
            confirmation="ADMIN_EXECUTE",
            column_types={"VALUE": "VARCHAR2(1000 CHAR)"},
        )
    )
    assert result.preview
    assert not result.executed
    assert "VARCHAR2(1000 CHAR)" in result.ddl
    assert result.sample_rows == [{"ID": "1", "VALUE": "abc"}]
    adapter.import_tabular_table.assert_not_called()
    assert not result.schema_refresh_job_id
    assert not any("confirmation" in warning for warning in result.warnings)


@pytest.mark.parametrize(
    "kind", ["VARCHAR2(5000 CHAR)", "NUMBER); DROP TABLE TABLE_A", "VARCHAR2(10 BYTE)"]
)
def test_override_rejects_unsupported_types(kind: str) -> None:
    with pytest.raises(ValidationError):
        DbAdminImportTabularRequest(
            table_name="TABLE_A", content_base64="YQ==", column_types={"VALUE": kind}
        )


def test_date_bind_is_typed_and_independent_of_nls() -> None:
    adapter = OracleNl2SqlAdapter(get_settings())
    column = CsvImportColumn(source_name="DAY", column_name="DAY", data_type="DATE")
    assert adapter._coerce_csv_value("2026-01-02", column) == datetime(2026, 1, 2)


_JAPANESE_CSV = "社員番号,氏名,担当's 部署,ID\n1,担当者 A,窓口,7\n"


def _import(**update: object) -> DbAdminImportTabularRequest:
    return DbAdminImportTabularRequest.model_validate(
        {
            "table_name": "TABLE_A",
            "content_base64": base64.b64encode(_JAPANESE_CSV.encode()).decode(),
            "preview": True,
            **update,
        }
    )


@pytest.fixture
def importer(monkeypatch: pytest.MonkeyPatch) -> Nl2SqlService:
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    monkeypatch.setattr(service, "_current_schema_owner", lambda: "APP")
    return service


def test_original_headers_are_kept_as_column_comments(importer: Nl2SqlService) -> None:
    """列名にできない見出しは、列のコメントに残す（#7689）。英数字の見出しには付けない。"""
    result = importer.import_db_admin_tabular(_import())
    assert [column.column_name for column in result.columns] == [
        "COLUMN_1",
        "COLUMN_2",
        "S",
        "ID",
    ]
    assert result.ddl.split(";\n")[1:] == [
        'COMMENT ON COLUMN "TABLE_A"."COLUMN_1" IS \'社員番号\'',
        'COMMENT ON COLUMN "TABLE_A"."COLUMN_2" IS \'氏名\'',
        "COMMENT ON COLUMN \"TABLE_A\".\"S\" IS '担当''s 部署'",
    ]


def test_column_names_can_be_edited(importer: Nl2SqlService) -> None:
    result = importer.import_db_admin_tabular(
        _import(
            column_names={"COLUMN_1": "employee_no", "S": "DEPARTMENT"},
            column_types={"COLUMN_1": "VARCHAR2(20 CHAR)"},
        )
    )
    assert [(c.default_column_name, c.column_name) for c in result.columns] == [
        ("COLUMN_1", "EMPLOYEE_NO"),
        ("COLUMN_2", "COLUMN_2"),
        ("S", "DEPARTMENT"),
        ("ID", "ID"),
    ]
    assert '"EMPLOYEE_NO" VARCHAR2(20 CHAR)' in result.ddl
    assert '"TABLE_A"."EMPLOYEE_NO" IS \'社員番号\'' in result.ddl
    assert result.sample_rows[0] == {
        "EMPLOYEE_NO": "1",
        "COLUMN_2": "担当者 A",
        "DEPARTMENT": "窓口",
        "ID": "7",
    }


@pytest.mark.parametrize(
    ("names", "message"),
    [
        ({"COLUMN_1": '1" NUMBER); --'}, "英字で始まる英数字"),
        ({"COLUMN_1": " "}, "英字で始まる英数字"),
        ({"COLUMN_1": "id"}, "ID: 列名が重複"),
        ({"COLUMN_9": "X"}, "取込ファイルに存在しない列"),
    ],
)
def test_invalid_column_names_are_rejected(
    importer: Nl2SqlService, names: dict[str, str], message: str
) -> None:
    with pytest.raises(ValueError, match=message):
        importer.import_db_admin_tabular(_import(column_names=names))


def test_same_file_can_be_appended_after_renaming(importer: Nl2SqlService) -> None:
    """列名を直した表に同じファイルを追記できる。位置から付いた名前より、元の見出しを先に見る。"""
    columns = importer.import_db_admin_tabular(_import()).columns
    table = [("EMPLOYEE_NO", "社員番号"), ("COLUMN_1", "氏名"), ("S", ""), ("id", "")]
    hits = match_tabular_columns(columns, table)
    assert {name: column.source_name for name, column in hits.items()} == {
        "EMPLOYEE_NO": "社員番号",
        "COLUMN_1": "氏名",
        "S": "担当's 部署",
        "id": "ID",
    }
    # 同じコメントの列が 2 つあれば、どちらか分からないので合わせない。
    assert not match_tabular_columns(columns[:1], [("A", "社員番号"), ("B", "社員番号")])


def test_comment_is_cut_at_the_oracle_byte_limit() -> None:
    column = CsvImportColumn(source_name="あ" * 2000, column_name="COLUMN_1", data_type="NUMBER")
    comment = tabular_table_ddl("TABLE_A", [column])[1].split(" IS ")[1].strip("'")
    assert len(comment.encode()) == 3999


def test_comment_failure_drops_the_created_table(monkeypatch: pytest.MonkeyPatch) -> None:
    """コメントを付けられなければ、作成の失敗と同じく表を残さない。"""
    connection = MagicMock()
    execute = connection.cursor.return_value.__enter__.return_value.execute

    def run(sql: str, _params: object = None) -> None:
        if sql.startswith("COMMENT"):
            raise RuntimeError("ORA-00001: synthetic")

    execute.side_effect = run
    adapter = OracleNl2SqlAdapter(get_settings())
    monkeypatch.setattr(adapter, "connection", lambda: nullcontext(connection))
    with pytest.raises(OracleAdapterError):
        adapter.import_tabular_table(
            table_name="TABLE_A",
            columns=[
                CsvImportColumn(source_name="氏名", column_name="COLUMN_1", data_type="NUMBER")
            ],
            rows=[{"COLUMN_1": "1"}],
            mode="create",
        )
    assert execute.call_args.args[0] == 'DROP TABLE "TABLE_A" PURGE'
    connection.commit.assert_not_called()
