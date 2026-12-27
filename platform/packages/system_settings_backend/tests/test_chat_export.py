"""会話と回答の Word・Excel の出力（#7302）。"""

from __future__ import annotations

from datetime import UTC, datetime
from io import BytesIO
from time import monotonic
from types import SimpleNamespace
from typing import Any
from urllib.parse import unquote

import pytest
from docx import Document
from docx.oxml.ns import qn
from openpyxl import load_workbook

from pr_system_settings.chat_export import (
    ChatExport,
    ExportAnswer,
    ExportSource,
    ExportTurn,
    chat_export_response,
)
from pr_system_settings.chat_export.export import EXCEL_CELL_MAX_CHARS
from pr_system_settings.chat_export.markdown import parse_blocks, parse_inline

SETTINGS = SimpleNamespace(timezone="Asia/Tokyo")
ASKED = datetime(2026, 12, 27, 0, 30, tzinfo=UTC)
ANSWER = """要約の**大事な**文です。

## 手順

1. 最初に開く
   - 入れ子の項目
2. 次に閉じる

| 項目 | 値 |
|---|---|
| 上限 | **10** |

1. 別の番号

```sql
SELECT 1
```

詳細は [案内](https://example.com/a) を参照。
"""


def _export(
    answer: ExportAnswer, *, question: str = "質問の文", title: str = "会話 A"
) -> ChatExport:
    return ChatExport(title, [ExportTurn(question, asked_at=ASKED, answers=[answer])])


def _docx(export: ChatExport) -> Any:
    return Document(BytesIO(chat_export_response(export, "docx", SETTINGS).body))


def _sheet(export: ChatExport) -> Any:
    return load_workbook(BytesIO(chat_export_response(export, "xlsx", SETTINGS).body)).active


def test_docx_keeps_the_date_line_with_the_text_below() -> None:
    """「日時」の行は次の本文と頁を分けない。「添付」の行は、次が見出しなのでつなげない。"""
    turn = ExportTurn(
        "質問の文", asked_at=ASKED, attachments=["表.csv"], answers=[ExportAnswer("答")]
    )
    kept = {
        p.text: p.paragraph_format.keep_with_next
        for p in _docx(ChatExport("会話 A", [turn])).paragraphs
    }
    assert kept["日時: 2026-12-27 09:30:00"] is True
    assert kept["添付: 表.csv"] is False


def test_docx_turns_markdown_into_word_formats() -> None:
    document = _docx(
        _export(
            ExportAnswer(
                ANSWER,
                model="モデル A",
                created_at=ASKED,
                sql=["SELECT *\nFROM t"],
                sources=[
                    ExportSource("資料 A.pdf", "p.3", "[1]", "個人用の資料"),
                    ExportSource("資料 A.pdf", "p.3", "[2]", "個人用の資料"),
                    ExportSource("資料 B.pdf"),
                ],
                files=["作った表.xlsx"],
            )
        )
    )
    styles = [(p.style.name, p.text) for p in document.paragraphs if p.text]
    assert styles[:3] == [
        ("Title", "会話 A"),
        ("Heading 1", "質問 1"),
        ("Normal", "日時: 2026-12-27 09:30:00"),
    ]
    assert ("Heading 2", "回答") in styles
    assert ("Normal", "日時: 2026-12-27 09:30:00　モデル: モデル A") in styles
    assert ("Heading 3", "手順") in styles
    assert ("List Number", "最初に開く") in styles
    assert ("List Bullet 2", "入れ子の項目") in styles
    assert ("List Bullet", "[1][2] 資料 A.pdf（個人用の資料） p.3") in styles
    assert ("List Bullet", "資料 B.pdf") in styles
    assert ("List Bullet", "作った表.xlsx") in styles
    table, code, sql = document.tables
    assert [[cell.text for cell in row.cells] for row in table.rows] == [
        ["項目", "値"],
        ["上限", "10"],
    ]
    assert code.cell(0, 0).text == "SELECT 1"
    assert sql.cell(0, 0).text == "SELECT *\nFROM t"
    summary = next(p for p in document.paragraphs if p.text.startswith("要約"))
    assert [(run.text, run.bold) for run in summary.runs] == [
        ("要約の", None),
        ("大事な", True),
        ("文です。", None),
    ]
    link = next(p for p in document.paragraphs if p.hyperlinks).hyperlinks[0]
    assert (link.text, link.address) == ("案内", "https://example.com/a")


def test_numbered_lists_restart_in_word() -> None:
    document = _docx(_export(ExportAnswer(ANSWER)))
    numbers = [
        p._p.pPr.numPr.numId.val for p in document.paragraphs if p.style.name == "List Number"
    ]
    # 表をはさんだ後の番号は、前の箇条書きの続きにしない。
    assert numbers[0] == numbers[1] != numbers[2]
    numbering = document.part.numbering_part.element
    override = numbering.num_having_numId(numbers[2]).find(qn("w:lvlOverride"))
    assert override.find(qn("w:startOverride")).get(qn("w:val")) == "1"


def test_plain_heading_lines_and_dot_items_are_formatted() -> None:
    text = "要約。\n\n確認できた事項\n・一つ目\n根拠：資料 A.pdf p.1 [1]\n・二つ目"
    document = _docx(_export(ExportAnswer(text, headings=frozenset({"確認できた事項"}))))
    styles = [(p.style.name, p.text) for p in document.paragraphs]
    assert ("Heading 3", "確認できた事項") in styles
    assert ("List Bullet", "一つ目\n根拠：資料 A.pdf p.1 [1]") in styles
    assert ("List Bullet", "二つ目") in styles


def test_confirmations_notice_and_withheld_sources() -> None:
    answer = ExportAnswer("本文", notice="必ず原本を確認してください。", withheld_sources=2)
    turn = ExportTurn("質問", confirmations=[("年度は？", "2026 年度")], answers=[answer])
    export = ChatExport("会話 A", [turn])
    question = "質問\n\n回答前に確認した内容\n・年度は？: 2026 年度"
    texts = [paragraph.text for paragraph in _docx(export).paragraphs]
    assert question in texts
    assert texts.index("本文") < texts.index("必ず原本を確認してください。")
    assert "権限の無い根拠 2 件" in texts
    row = [cell.value for cell in _sheet(export)[2]]
    assert row[2] == question
    assert row[5:] == ["本文\n\n必ず原本を確認してください。", "権限の無い根拠 2 件"]


def test_xlsx_has_one_row_per_answer_and_keeps_markdown() -> None:
    turns = [
        ExportTurn("最初", asked_at=ASKED, answers=[ExportAnswer("- **a**", model="モデル A")]),
        ExportTurn("回答なし", asked_at=ASKED),
        ExportTurn("比べる", answers=[ExportAnswer("A"), ExportAnswer("B", note="停止しました")]),
    ]
    sheet = _sheet(ChatExport("会話 A", turns))
    rows = [list(row) for row in sheet.iter_rows(values_only=True)]
    # 使わない列（SQL・添付・参照元・作成したファイル）は出さない。
    assert rows[0] == ["番号", "質問日時", "質問", "回答日時", "モデル", "回答"]
    assert rows[1] == [1, datetime(2026, 12, 27, 9, 30), "最初", None, "モデル A", "- **a**"]
    assert [row[0] for row in rows[1:]] == [1, 2, 3, 3]
    assert rows[4][5] == "停止しました\n\nB"


@pytest.mark.parametrize("text", ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1"])
def test_xlsx_never_makes_formulas(text: str) -> None:
    sheet = _sheet(_export(ExportAnswer(text, sql=[text]), question=text))
    for column in ("C2", "F2", "G2"):
        cell = sheet[column]
        assert (cell.value, cell.data_type, cell.quotePrefix) == (text, "s", True)


def test_control_characters_and_long_cells() -> None:
    text = "a\x00b\x0b\ud800c\ufffe\n" + "😀" * EXCEL_CELL_MAX_CHARS
    export = _export(ExportAnswer(text), question="q\x01", title="名前\x02")
    value = _sheet(export)["F2"].value
    assert value.startswith("abc\n😀")
    assert len(value.encode("utf-16-le")) // 2 <= EXCEL_CELL_MAX_CHARS
    assert value.endswith("全文は Word で保存できます。）")
    assert any("abc" in p.text for p in _docx(export).paragraphs)


@pytest.mark.parametrize(
    ("title", "single", "expected"),
    [
        ("月次/報告: 確認?", False, "月次_報告_ 確認_.docx"),
        ("会話 A", True, "会話 A_回答.docx"),
        ("  ", False, "会話.docx"),
    ],
)
def test_file_name_comes_from_the_title(title: str, single: bool, expected: str) -> None:
    response = chat_export_response(ChatExport(title, [], single), "docx", SETTINGS)
    disposition = response.headers["content-disposition"]
    assert disposition.isascii()
    assert unquote(disposition.split("filename*=UTF-8''")[1]) == expected


def test_long_titles_are_cut_but_keep_the_suffix() -> None:
    response = chat_export_response(ChatExport("あ" * 400, [], True), "xlsx", SETTINGS)
    name = unquote(response.headers["content-disposition"].split("filename*=UTF-8''")[1])
    assert len(name) == 120
    assert name.endswith("あ_回答.xlsx")


def test_markdown_edge_cases() -> None:
    assert [block.kind for block in parse_blocks("|a|b|\n|c|d|\n\n---\n> 引用\n続き\n")] == [
        "table",
        "rule",
        "quote",
    ]
    # コードの囲みの中の表・見出しの行は、文字のまま。
    (code,) = parse_blocks("~~~\n|a|b|\n|---|---|\n見出し\n~~~", {"見出し"})
    assert code.text == "|a|b|\n|---|---|\n見出し"
    # 閉じていない記号・安全でない URL は文字のまま。
    assert [part.text for part in parse_inline("**a と [b](javascript:alert) と [1]")] == [
        "**a と ",
        "[b](javascript:alert)",
        " と [1]",
    ]
    (url, rest) = parse_inline("https://example.com/a(b)).")
    assert (url.href, rest.text) == ("https://example.com/a(b)", ").")


@pytest.mark.parametrize("prefix", ["> ", "- "])
def test_docx_accepts_a_heading_larger_than_the_top_one(prefix: str) -> None:
    """引用・箇条書きの中の見出しが外側より大きくても、「回答」の下の段に収める。"""
    document = _docx(_export(ExportAnswer(f"##### 外側\n\n{prefix}# 内側")))
    styles = [(p.style.name, p.text) for p in document.paragraphs]
    assert ("Heading 3", "外側") in styles and ("Heading 3", "内側") in styles


def test_warnings_are_written_between_the_answer_and_the_notice() -> None:
    answer = ExportAnswer("本文", warnings=["一つ目", "二つ目\n・詳細"], notice="注意書き")
    texts = [p.text for p in _docx(_export(answer)).paragraphs]
    assert texts[-4:] == ["本文", "注意: 一つ目", "注意: 二つ目\n・詳細", "注意書き"]
    [_, row] = _sheet(_export(answer)).iter_rows(values_only=True)
    assert "本文\n\n注意: 一つ目\n\n注意: 二つ目\n・詳細\n\n注意書き" in row


_LONG = 50_000


@pytest.mark.parametrize(
    "text",
    [
        *(char * _LONG for char in "`*[]()<>#-~|・_\\1 　"),
        # 数の違うバッククォートの列（どれも閉じない）。
        " ".join("`" * size for size in range(1, 315)),
        # 閉じない記号・入れ子・途中で切れた形。
        *(
            (unit * _LONG)[:_LONG] + tail
            for unit, tail in [
                ("**a ", ""),
                ("*a", ""),
                ("[", "](x"),
                ("[a](", ""),
                ("[a](x ", ""),
                ("<http://", ""),
                ("`a``b", ""),
                ("> ", "x"),
                ("- ", "x"),
                ("1. ", "x"),
                ("|a", ""),
                ("|a|\n", ""),
                ("|a|b|\n", ""),
                ("```\n", ""),
                ("- a\n\n", ""),
            ]
        ),
        "*" * (_LONG // 2) + "a" + "*" * (_LONG // 2),
        "http://a" + ")" * _LONG,
        "```" + "a" * _LONG + "`",
        "~" * _LONG + "`",
        "# a" + " " * _LONG + "x",
        "- a" + "\n" * _LONG + "    b",
    ],
    ids=lambda text: repr(text[:8]),
)
def test_unusual_text_is_parsed_in_proportional_time(text: str) -> None:
    """長い記号の列で、解析の時間が長さの 2 乗にならない（上限は遅い CI に合わせてゆるく取る）。"""
    started = monotonic()
    for block in parse_blocks(text):
        for line in [block.text, *block.lines, *(cell for row in block.rows for cell in row)]:
            parse_inline(line)
    assert monotonic() - started < 5


def test_many_paragraphs_and_tables_are_written_in_proportional_time() -> None:
    started = monotonic()
    document = _docx(_export(ExportAnswer("```\n" * (_LONG // 4))))
    assert len(document.tables) == _LONG // 8
    assert monotonic() - started < 20


def test_tables_wider_than_word_allows_stay_as_text() -> None:
    """Word の表は 63 列まで（超えると開けない）。"""

    def tables(columns: int) -> int:
        row = "|" + "a|" * columns
        rule = "|" + "-|" * columns
        return len(_docx(_export(ExportAnswer(f"{row}\n{rule}\n{row}\n\n{row}\n{row}"))).tables)

    assert (tables(63), tables(64)) == (2, 0)
