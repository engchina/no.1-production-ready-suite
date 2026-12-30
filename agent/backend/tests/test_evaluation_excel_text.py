"""品質評価の Excel は入力した文を数式に変えず、往復で保持する。"""

from io import BytesIO

from openpyxl import load_workbook  # type: ignore[import-untyped]

from app.features.agent.evaluation import EvaluationCase, EvaluationSet
from app.features.agent.evaluation_excel import export_set_xlsx, parse_cases_xlsx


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
