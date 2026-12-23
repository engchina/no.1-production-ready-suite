"""Excel のシートの行の右に列を足す部品（#4212）のテスト。内容はすべて合成の値。"""

from __future__ import annotations

import zipfile
from io import BytesIO

import pytest
from lxml import etree
from openpyxl import Workbook, load_workbook
from openpyxl.comments import Comment
from openpyxl.styles import Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.worksheet import Worksheet

from pr_backend_core.xlsx_append_columns import AppendedColumn, XlsxAppendError, append_columns


def _workbook() -> bytes:
    """質問が重なる行・書式・結合・入力規則・コメント・式・別のシートを持つ評価リクエスト。"""
    book = Workbook()
    sheet = book.active
    assert isinstance(sheet, Worksheet)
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


def _entries(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(BytesIO(data)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def test_only_the_target_sheet_and_styles_change_in_the_package() -> None:
    """ほかの部品（シート・共有文字列・テーマ・コメントなど）はバイト単位で変えない。"""
    data = _workbook()
    result = append_columns(
        data,
        sheet_title="評価リクエスト",
        columns=[AppendedColumn("結果")],
        rows={2: ["A"]},
    )
    before, after = _entries(data), _entries(result)
    assert before.keys() == after.keys()
    changed = {name for name in before if before[name] != after[name]}
    assert changed == {"xl/worksheets/sheet1.xml", "xl/styles.xml"}


def test_original_cells_format_and_structure_are_kept() -> None:
    result = append_columns(
        _workbook(),
        sheet_title="評価リクエスト",
        columns=[AppendedColumn("結果"), AppendedColumn("点", kind="percent", width=12)],
        rows={2: ["A", 0.5], 3: ["B", None], 5: ["C", 1.0]},
    )
    before = load_workbook(BytesIO(_workbook()))
    book = load_workbook(BytesIO(result))
    assert book.sheetnames == ["評価リクエスト", "別のシート", "空のシート"]
    assert book.active is not None
    assert book.active.title == "別のシート"
    old, new = before["評価リクエスト"], book["評価リクエスト"]
    for row in old.iter_rows():
        for cell in row:
            copied = new[cell.coordinate]
            assert copied.value == cell.value
            assert copied.font.b == cell.font.b
            assert copied.font.color == cell.font.color
            assert copied.fill.fgColor.rgb == cell.fill.fgColor.rgb
    assert new["C2"].value == "=1+1"
    assert new["C3"].comment.text == "合成のコメント"
    assert [str(item) for item in new.merged_cells.ranges] == ["A7:C7"]
    assert new.freeze_panes == "A2"
    assert new.column_dimensions["A"].width == 41
    assert new.row_dimensions[2].height == 33
    assert str(new.data_validations.dataValidation[0].sqref) == "C5"
    assert book["別のシート"]["B1"].value == 1


def test_values_go_to_the_requested_rows_right_of_the_used_range() -> None:
    result = append_columns(
        _workbook(),
        sheet_title="評価リクエスト",
        columns=[AppendedColumn("結果"), AppendedColumn("点", kind="percent", width=12)],
        rows={2: ["A", 0.5], 3: ["B", None], 5: ["C", 1.0]},
    )
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    assert sheet["D1"].value == "結果"
    assert sheet["D1"].font.b is True
    assert sheet["D2"].value == "A"
    assert sheet["E2"].value == 0.5
    assert sheet["E2"].number_format == "0.0%"
    assert sheet["D3"].value == "B"
    assert sheet["E3"].value is None
    assert sheet["D4"].value is None
    assert sheet["D5"].value == "C"
    assert sheet.column_dimensions["E"].width == 12
    assert sheet.dimensions == "A1:E8"


def test_text_is_stored_as_text_not_formula_and_illegal_characters_are_removed() -> None:
    result = append_columns(
        _workbook(),
        sheet_title="評価リクエスト",
        columns=[AppendedColumn("結果")],
        rows={2: ["=SUM(A1:A2)\x01"], 3: ["  前後の空白  "], 5: ["長" * 40000]},
    )
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    assert sheet["D2"].value == "=SUM(A1:A2)"
    assert sheet["D2"].data_type == "s"
    assert sheet["D3"].value == "  前後の空白  "
    assert len(sheet["D5"].value) <= 32767
    assert sheet["D5"].value.endswith("（省略）")


def test_appended_columns_keep_existing_column_ranges_from_overlapping() -> None:
    """全列にかかる列の定義があっても、列の定義が重ならない（重なると Excel が修復を求める）。"""
    book = Workbook()
    sheet = book.active
    assert isinstance(sheet, Worksheet)
    sheet.title = "評価リクエスト"
    sheet.append(["質問"])
    sheet.append(["合成の質問"])
    sheet.column_dimensions["B"].min = 2
    sheet.column_dimensions["B"].max = 20
    sheet.column_dimensions["B"].width = 9
    output = BytesIO()
    book.save(output)

    result = append_columns(
        output.getvalue(),
        sheet_title="評価リクエスト",
        columns=[AppendedColumn("結果", width=30), AppendedColumn("点", width=31)],
        rows={2: ["A", "B"]},
    )
    root = etree.fromstring(_entries(result)["xl/worksheets/sheet1.xml"])
    spans = [(int(item.attrib["min"]), int(item.attrib["max"])) for item in root.iter("{*}col")]
    assert spans == [(2, 2), (3, 3), (4, 20)]
    assert load_workbook(BytesIO(result))["評価リクエスト"].column_dimensions["B"].width == 30


def test_column_is_wide_enough_for_its_header() -> None:
    """元の行の高さを変えないので、見出しが切れない幅にする。"""
    header = "評価結果（主条件）: 回答の正確性"
    result = append_columns(
        _workbook(),
        sheet_title="評価リクエスト",
        columns=[AppendedColumn(header, kind="percent", width=12)],
        rows={2: [0.5]},
    )
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    assert sheet.column_dimensions["D"].width >= 2 * len(header) - 2


def test_styled_empty_cells_on_the_right_do_not_push_the_columns_away() -> None:
    """値の無い書式だけのセルは使っている範囲に数えず、その位置に値を入れる。"""
    book = Workbook()
    sheet = book.active
    assert isinstance(sheet, Worksheet)
    sheet.title = "評価リクエスト"
    sheet.append(["質問"])
    sheet.append(["合成の質問"])
    sheet["D2"].fill = PatternFill("solid", fgColor="00FF00")
    sheet["Z2"].fill = PatternFill("solid", fgColor="00FF00")
    output = BytesIO()
    book.save(output)

    result = append_columns(
        output.getvalue(),
        sheet_title="評価リクエスト",
        columns=[AppendedColumn("結果")],
        rows={2: ["A"]},
    )
    new = load_workbook(BytesIO(result))["評価リクエスト"]
    assert new["B2"].value == "A"
    assert new["Z2"].fill.fgColor.rgb.endswith("00FF00")


def test_row_that_does_not_exist_is_created_in_order() -> None:
    result = append_columns(
        _workbook(),
        sheet_title="評価リクエスト",
        columns=[AppendedColumn("結果")],
        rows={6: ["F"], 9: ["I"]},
    )
    sheet = load_workbook(BytesIO(result))["評価リクエスト"]
    assert sheet["D6"].value == "F"
    assert sheet["D9"].value == "I"
    assert sheet["C8"].value == "表の外の注記"


def test_many_columns_on_a_sheet_with_many_rows_finish_in_time() -> None:
    """書式だけの行が多いシートに多くの列を足しても、行の探索がセルの数だけ増えない（#4221）。

    セルごとに全行を見直すと、この大きさで数分かかり、テストの上限（120 秒）を超える。
    """
    book = Workbook()
    sheet = book.active
    assert isinstance(sheet, Worksheet)
    sheet.title = "評価リクエスト"
    for number in range(1, 101):
        sheet.cell(number, 1, f"質問 {number}")
    for number in range(101, 20_001):
        sheet.cell(number, 1).fill = PatternFill("solid", fgColor="FFFFEE")
    output = BytesIO()
    book.save(output)
    columns = [AppendedColumn(f"結果 {index}") for index in range(200)]

    result = append_columns(
        output.getvalue(),
        sheet_title="評価リクエスト",
        columns=columns,
        rows={number: [f"{number}-{index}" for index in range(200)] for number in range(2, 101)},
    )

    new = load_workbook(BytesIO(result))["評価リクエスト"]
    assert (new["B2"].value, new["GS100"].value) == ("2-0", "100-199")
    assert new["B101"].value is None


def test_unknown_sheet_or_broken_file_is_reported() -> None:
    with pytest.raises(XlsxAppendError):
        append_columns(
            _workbook(), sheet_title="無いシート", columns=[AppendedColumn("結果")], rows={}
        )
    with pytest.raises(XlsxAppendError):
        append_columns(
            b"not a zip", sheet_title="評価リクエスト", columns=[AppendedColumn("結果")], rows={}
        )


def test_merge_over_whole_rows_leaves_no_room_for_columns() -> None:
    """列の指定が無い結合の範囲（行の全体）は、全列にかかる。"""
    output = BytesIO()
    with zipfile.ZipFile(BytesIO(_workbook())) as src, zipfile.ZipFile(output, "w") as dst:
        for item in src.infolist():
            content = src.read(item.filename)
            dst.writestr(item.filename, content.replace(b'ref="A7:C7"', b'ref="7:7"'))
    with pytest.raises(XlsxAppendError, match="列を足す余地"):
        append_columns(
            output.getvalue(),
            sheet_title="評価リクエスト",
            columns=[AppendedColumn("結果")],
            rows={2: ["A"]},
        )


def test_external_entities_in_the_sheet_are_not_resolved() -> None:
    """DOCTYPE の外部実体を読まない（XXE を防ぐ）。"""
    data = _workbook()
    output = BytesIO()
    with zipfile.ZipFile(BytesIO(data)) as src, zipfile.ZipFile(output, "w") as dst:
        for item in src.infolist():
            content = src.read(item.filename)
            if item.filename == "xl/worksheets/sheet1.xml":
                content = content.replace(
                    b"<worksheet",
                    b'<!DOCTYPE w [<!ENTITY x SYSTEM "file:///etc/hostname">]><worksheet',
                    1,
                ).replace(
                    b"<sheetData>",
                    b'<sheetData><row r="99"><c r="A99" t="inlineStr"><is><t>&x;</t></is></c>'
                    b"</row>",
                    1,
                )
            dst.writestr(item.filename, content)
    try:
        result = append_columns(
            output.getvalue(),
            sheet_title="評価リクエスト",
            columns=[AppendedColumn("結果")],
            rows={2: ["A"]},
        )
    except XlsxAppendError:
        return
    assert b"hostname" not in _entries(result)["xl/worksheets/sheet1.xml"].replace(
        b"file:///etc/hostname", b""
    )
