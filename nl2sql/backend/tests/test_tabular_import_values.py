"""取り込み・書き出しで、値が黙って変わらないこと（#7949）。"""

from __future__ import annotations

import importlib
import io
from contextlib import nullcontext
from datetime import datetime
from decimal import Decimal
from typing import Any
from unittest.mock import MagicMock

import oracledb
import pytest

from app.features.nl2sql.db_profiling.date_format import infer_date_format, infer_day_month_pattern
from app.features.nl2sql.models import CsvImportColumn, DbAdminDataPreviewRequest, QueryResults
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter, TabularImportValidationError
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.settings import get_settings

LONG_DECIMAL = "0.12345678901234567890123456789012345678"
LONG_INTEGER = "12345678901234567890123456789012345678"


class _Table:
    """1 列の既存の表。INSERT に渡った値と bind の型を残す。"""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, data_type: str) -> None:
        self.data_type = data_type
        self.connection = MagicMock()
        self.cursor = self.connection.cursor.return_value.__enter__.return_value
        self.cursor.getbatcherrors.return_value = []
        self.adapter = OracleNl2SqlAdapter(get_settings())
        monkeypatch.setattr(self.adapter, "connection", lambda: nullcontext(self.connection))

    def upload(self, *values: str) -> tuple[dict[str, Any], list[Any]]:
        self.cursor.fetchall.return_value = [("V", self.data_type, None)]
        result = self.adapter.upload_csv_to_existing_table(
            table_name="T", columns=[self._column()], rows=self._rows(values), truncate=False
        )
        inserted = [
            call.args[1]["c0"]
            for call in self.cursor.execute.call_args_list
            if call.args[0].startswith("INSERT")
        ]
        return result, inserted

    def load(self, mode: str, *values: str) -> list[Any]:
        self.cursor.fetchall.return_value = [("V", self.data_type, 22, 0, None)]
        self.adapter.import_tabular_table(
            table_name="T", columns=[self._column()], rows=self._rows(values), mode=mode
        )
        return [row["c0"] for row in self.cursor.executemany.call_args.args[1]]

    def _column(self) -> CsvImportColumn:
        return CsvImportColumn(source_name="V", column_name="V", data_type=self.data_type)

    @staticmethod
    def _rows(values: tuple[str, ...]) -> list[dict[str, str | None]]:
        return [{"V": value} for value in values]


@pytest.mark.parametrize("value", [LONG_DECIMAL, "12345678901234.567891", LONG_INTEGER])
def test_numbers_keep_every_digit(monkeypatch: pytest.MonkeyPatch, value: str) -> None:
    table = _Table(monkeypatch, "NUMBER")
    assert table.upload(value)[1] == [Decimal(value)]
    for mode in ("append", "create"):
        assert table.load(mode, value) == [Decimal(value)]


def test_invalid_number_for_a_new_table_is_a_value_error(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(ValueError, match="数値に変換できない値"):
        _Table(monkeypatch, "NUMBER").load("create", "abc")


def test_timestamp_keeps_the_fraction_and_binds_as_timestamp(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = _Table(monkeypatch, "TIMESTAMP(6)")
    expected = [datetime(2027, 1, 31, 23, 59, 59, 123456)]
    assert table.upload("2027-01-31 23:59:59.123456")[1] == expected
    for mode in ("append", "create"):
        assert table.load(mode, "2027-01-31 23:59:59.123456") == expected
    assert [call.kwargs for call in table.cursor.setinputsizes.call_args_list] == [
        {"c0": oracledb.DB_TYPE_TIMESTAMP}
    ] * 3


def test_date_drops_the_fraction_and_has_no_timestamp_bind(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = _Table(monkeypatch, "DATE")
    assert table.upload("2027-01-31 23:59:59.123456")[1] == [datetime(2027, 1, 31, 23, 59, 59)]
    table.cursor.setinputsizes.assert_not_called()


def test_fraction_longer_than_the_driver_can_send_is_a_row_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table = _Table(monkeypatch, "TIMESTAMP(9)")
    result, inserted = table.upload(
        "2027-01-31 23:59:59.123456789", "2027-01-31 23:59:59.123456000"
    )
    assert inserted == [datetime(2027, 1, 31, 23, 59, 59, 123456)]
    assert result["error_count"] == 1
    assert "6 桁まで" in result["row_errors"][0]
    assert result["hint"] == ""


def test_day_and_month_order_is_decided_by_the_whole_column(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    expected = [datetime(2027, 1, 5), datetime(2027, 1, 31)]
    assert _Table(monkeypatch, "DATE").upload("01/05/2027", "01/31/2027")[1] == expected
    assert _Table(monkeypatch, "DATE").upload("05/01/2027", "31/01/2027")[1] == expected
    # 期限なしを表す 9999 年と、ほかの形式の値が同じ列にあってもよい。
    assert _Table(monkeypatch, "DATE").upload("05/01/2027", "31/12/9999", "2027-01-31")[1] == [
        datetime(2027, 1, 5),
        datetime(9999, 12, 31),
        datetime(2027, 1, 31),
    ]


def test_same_day_and_month_needs_no_order(monkeypatch: pytest.MonkeyPatch) -> None:
    """どちらの順で読んでも同じ日付は、順が決まらない列でも取り込む。"""
    table = _Table(monkeypatch, "DATE")
    result, inserted = table.upload("01/01/2027", "01/05/2027")
    assert inserted == [datetime(2027, 1, 1)]
    assert result["error_count"] == 1


@pytest.mark.parametrize("values", [("01/05/2027",), ("31/01/2027", "01/31/2027")])
def test_undecidable_day_and_month_order_is_a_row_error(
    monkeypatch: pytest.MonkeyPatch, values: tuple[str, ...]
) -> None:
    table = _Table(monkeypatch, "DATE")
    result, inserted = table.upload(*values, "2027-01-31")
    assert inserted == [datetime(2027, 1, 31)]
    assert (result["success_count"], result["error_count"]) == (1, len(values))
    assert result["row_errors"][0].startswith("行1: V: 日/月と月/日のどちらの順か決められません。")
    assert "YYYY-MM-DD" in result["hint"]
    with pytest.raises(TabularImportValidationError, match=r"T: ファイル2行目: V: .*YYYY-MM-DD"):
        table.load("append", *values)
    table.cursor.executemany.assert_not_called()


def test_column_profile_inference_is_unchanged() -> None:
    """表の列の推定（値の形式の表示）は、取り込みのための分割で変わらない。"""
    assert infer_date_format(["01/05/2027", "01/31/2027"]) == "MM/DD/YYYY"
    assert infer_date_format(["01/05/2027"]) is None
    assert infer_date_format(["31/12/9999"]) is None
    assert infer_day_month_pattern(["31/12/9999"]) == "%d/%m/%Y"
    assert infer_date_format(["2027-01-05 10:00:00.5"]) == "YYYY-MM-DD HH:MM:SS.f"
    assert infer_date_format(["2027/01/05 10:00"]) is None


def test_long_integers_survive_the_excel_round_trip(monkeypatch: pytest.MonkeyPatch) -> None:
    values = [999_999_999_999_999, 1234567890123456, -1234567890123456, int(LONG_INTEGER), 1.5]
    service = Nl2SqlService(store=MemoryNl2SqlStore())
    monkeypatch.setattr(
        service,
        "_mock_execute",
        lambda *_args: QueryResults(
            columns=["V"], rows=[{"V": value} for value in values], total=len(values)
        ),
    )
    _name, content = service.export_db_admin_preview_xlsx(
        DbAdminDataPreviewRequest(object_name="T")
    )
    sheet = importlib.import_module("openpyxl").load_workbook(io.BytesIO(content))["data"]
    cells = [sheet.cell(row=row, column=1) for row in range(2, 7)]
    assert [cell.data_type for cell in cells] == ["n", "s", "s", "s", "n"]
    text, _sheet, _warnings = service._tabular_content_to_csv_text(
        filename="t.xlsx", content=content, sheet_name="data"
    )
    assert text.split() == ["V", *(str(value) for value in values)]
    columns, rows, _ = service._parse_csv_sample(
        table_name="T", csv_text=text, max_rows=10, max_columns=10
    )
    assert columns[0].data_type == "NUMBER"
    assert [row["V"] for row in rows] == [str(value) for value in values]
