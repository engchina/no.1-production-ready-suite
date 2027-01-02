"""「参考情報」の引用の Markdown の表の行の表示（#7682）。

本文は 1 項目 1 行のまま、表の行を「セル / セル」で出す。変えるのは表示だけで、引用・採否・出典の対応と、HTML の
表・表でない引用の文は変えない。
"""

import pytest

from rag_engine.evaluation.answer_eval import scored_answer_text
from rag_engine.generation import grounded
from rag_engine.models.llm import GroundedCitation, GroundedItem
from rag_engine.retrieval.text_search_tokenizer import surface_tokens

HEADER = "| 係 | 担当曜日 | 内線 |"
RULE = "| --- | :---: | ---: |"
ROWS = ("| 受付 | 月曜 | 1234 |", "| 点検 | 火曜 | 5678 |", "| 清掃 | 水曜 | 9012 |")
TABLE = "\n".join(("当番の表", HEADER, RULE, *ROWS, "内線 | 外線の順に掛けます。"))
HTML = "<table><tr><th>係</th><th>担当曜日</th></tr><tr><td>受付</td><td>月曜</td></tr></table>"
CITATION = "根拠：合成.xlsx p.1"


def _entry(quote: str, source: str = TABLE) -> grounded.CheckedItem:
    item = GroundedItem(kind="rule", text="合成の説明", citations=[GroundedCitation(evidence_id="E1", quote=quote)], applies="unverified")
    return grounded.CheckedItem(item, span={"text": source, "evidence_id": "E1", "source": "合成.xlsx", "page": 1, "function": []})


def _answer(quote: str, shown: str) -> str:
    labels = grounded.answer_labels()
    return "\n".join(["要約", "", labels.quote_only_section, "", labels.quote_only_note, f"・「{shown}」", CITATION])


@pytest.mark.parametrize(
    ("quote", "shown"),
    [
        (ROWS[0], "受付 / 月曜 / 1234"),
        # 照合の後の引用は、外側の縦線が落ちること・行の途中だけのことがある。
        ("受付 | 月曜 | 1234", "受付 / 月曜 / 1234"),
        ("月曜 | 1234", "月曜 / 1234"),
        # 続いた行・見出しと区切りの行・離れた行（照合が ` … ` でつなぐ）・前の文。
        (f"{ROWS[0]}\n{ROWS[1]}", "受付 / 月曜 / 1234; 点検 / 火曜 / 5678"),
        (f"{HEADER}\n{RULE}\n{ROWS[0]}", "係 / 担当曜日 / 内線; 受付 / 月曜 / 1234"),
        (f"{ROWS[0]} … {ROWS[2]}", "受付 / 月曜 / 1234 … 清掃 / 水曜 / 9012"),
        (f"当番の表\n{HEADER}\n{RULE}\n{ROWS[0]}", "当番の表 係 / 担当曜日 / 内線; 受付 / 月曜 / 1234"),
        (f"{ROWS[2]}\n内線 | 外線の順に掛けます。", "清掃 / 水曜 / 9012 内線 | 外線の順に掛けます。"),
    ],
)
def test_table_rows_are_shown_as_cells_on_one_line(quote: str, shown: str) -> None:
    entry = _entry(quote)
    rendered = grounded.render_answer("要約", [entry])

    assert rendered.text == _answer(quote, shown)
    # 引用は元のまま。出典の行の対応も、引用の行をモデルの主張に数えないことも変わらない。
    assert entry.item.quote == quote
    assert [line["evidence_ids"] for line in rendered.citation_lines] == [["E1"]]
    assert grounded.verbatim_quote_lines(rendered.text) == {f"・「{shown}」"}
    # 評価の語の重なりに使う語は、表の記号のままの回答と同じ（区切りの行の寄せの印 `:` だけは数えなくなる）。
    before = surface_tokens(scored_answer_text(_answer(quote, " ".join(quote.split()))))
    assert surface_tokens(scored_answer_text(rendered.text)) == [token for token in before if token != ":"]


@pytest.mark.parametrize(
    ("quote", "source", "shown"),
    [
        (HTML, HTML, "係 | 担当曜日 / 受付 | 月曜"),
        ("受付</td><td>月曜", HTML, "受付 | 月曜"),
        ("値は a | b です。", "値は a | b です。", "値は a | b です。"),
        ("内線 | 外線の順に掛けます。", TABLE, "内線 | 外線の順に掛けます。"),
        (
            "1 行目です。\n2 行目です。 … 4 行目です。",
            "1 行目です。\n2 行目です。\n3 行目です。\n4 行目です。",
            "1 行目です。 2 行目です。 … 4 行目です。",
        ),
    ],
)
def test_html_tables_and_plain_quotes_do_not_change(quote: str, source: str, shown: str) -> None:
    assert grounded.render_answer("要約", [_entry(quote, source)]).text == _answer(quote, shown)


@pytest.mark.parametrize("quote", [HEADER, f"{HEADER}\n{RULE}"])
def test_header_only_quotes_are_still_not_shown(quote: str) -> None:
    """出す引用を選ぶ判定は、原文の行の形で見る（先に平文にすると、見出しだけの引用が出る）。"""
    assert grounded.render_answer("要約", [_entry(quote)]).text == "要約"
