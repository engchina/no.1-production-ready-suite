"""品質評価の Excel は入力した文を数式に変えず、往復で保持する。"""

from io import BytesIO

import pytest
from openpyxl import load_workbook  # type: ignore[import-untyped]

from app.features.agent.evaluation import EvaluationCase, EvaluationSet
from app.features.agent.evaluation_excel import (
    HEADERS,
    EvaluationExcelCasesError,
    EvaluationExcelError,
    export_set_xlsx,
    parse_cases_xlsx,
    template_xlsx,
)


def test_formula_like_text_round_trips_as_literal_cells() -> None:
    case = EvaluationCase(
        id="=synthetic-id",
        question="=1+1",
        expected="=synthetic-expected",
        expected_tools=["=synthetic-tool"],
    )
    evaluation_set = EvaluationSet(agent_id="synthetic", name="合成の評価セット", cases=[case])
    data = export_set_xlsx(evaluation_set)
    book = load_workbook(BytesIO(data), data_only=False)
    cells = list(book.worksheets[0].iter_rows(min_row=2))[0]
    assert all(cell.data_type == "s" for cell in cells[:4])
    [parsed] = parse_cases_xlsx(data)
    assert parsed.model_dump() == case.model_dump()


def test_cases_are_read_from_the_heading_used_by_the_rag_evaluation_before() -> None:
    """RAG の品質評価の前の見出し「標準回答」の Excel も取り込める（#7457）。"""
    case = EvaluationCase(id="c1", question="合成の質問", expected="合成の要点")
    book = load_workbook(
        BytesIO(export_set_xlsx(EvaluationSet(agent_id="synthetic", name="合成", cases=[case])))
    )
    [header] = [cell for cell in book.worksheets[0][1] if cell.value == "期待する回答の要点"]
    header.value = "標準回答"
    data = BytesIO()
    book.save(data)

    [parsed] = parse_cases_xlsx(data.getvalue())

    assert parsed.expected == "合成の要点"


def cases_sheet(*rows: dict[str, object]) -> bytes:
    """テンプレートの記入例を `rows` に置き換えた Excel。"""
    book = load_workbook(BytesIO(template_xlsx()))
    sheet = book.worksheets[0]
    sheet.delete_rows(2, sheet.max_row)
    for number, row in enumerate(rows, start=2):
        for column, header in enumerate(HEADERS, start=1):
            sheet.cell(number, column, row.get(header))
    data = BytesIO()
    book.save(data)
    return data.getvalue()


def test_every_invalid_cell_is_reported_with_its_row_and_heading() -> None:
    """最初の誤りで止めず、全部の行の誤りを行・見出し・理由で返す（#7704）。"""
    good = {"質問": "合成の質問", "期待する回答の要点": "合成の要点"}
    output_format = (
        '[{"項目の key": 値}] の形の JSON で書いてください（値は文字・数値・true / false・null）。'
    )
    data = cases_sheet(
        {"ケースID": "c1", **good},
        {"質問": "合成の質問"},
        {},
        # 質問と要点が無くても、ほかの列に書いてある行は黙って飛ばさない。
        {"期待するツール": "rag_search"},
        {**good, "ケースID": "c1", "ツールの順": "逆順", "承認による停止を期待": "たぶん"},
        {**good, "問い返しへの答え": "item-1 =", "期待する出力（JSON）": "{"},
        {**good, "期待する出力（JSON）": '[{"amount": [1]}]', "質問": "あ" * 20_000},
        {**good, "ツールの順": "いいえ", "承認による停止を期待": False},
    )

    with pytest.raises(EvaluationExcelCasesError) as caught:
        parse_cases_xlsx(data)

    found = [(issue.row, issue.column, issue.message) for issue in caught.value.issues]
    assert found[:-2] == [
        (3, "期待する回答の要点", "入力してください。"),
        (5, "質問", "入力してください。"),
        (5, "期待する回答の要点", "入力してください。"),
        (6, "ケースID", "「c1」は 2 行目と重複しています。"),
        (6, "ツールの順", "「順どおり」か空欄にしてください。"),
        (6, "承認による停止を期待", "「はい」か空欄にしてください。"),
        (
            7,
            "問い返しへの答え",
            "問い返しへの答えは、候補か自由入力のどちらかを入れてください。",
        ),
        (7, "期待する出力（JSON）", output_format),
    ]
    assert [(row, column) for row, column, _ in found[-2:]] == [
        (8, "質問"),
        (8, "期待する出力（JSON）"),
    ]
    assert found[-2][2].endswith("文字までにしてください。")
    assert found[-1][2] == output_format


def test_an_empty_sheet_is_an_error_of_the_whole_file() -> None:
    with pytest.raises(EvaluationExcelError, match="1 件もありません") as caught:
        parse_cases_xlsx(cases_sheet({}))
    assert not isinstance(caught.value, EvaluationExcelCasesError)
