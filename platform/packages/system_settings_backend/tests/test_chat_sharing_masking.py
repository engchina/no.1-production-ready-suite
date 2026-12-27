"""共有した回答の本文から、見られない資料の名前を除く（D-7303）。会話での動きは製品のテストで確かめる。"""

from __future__ import annotations

import unicodedata

import pytest

from pr_system_settings.chat_sharing.masking import SourceNames, without_sections


def test_hidden_name_inside_a_readable_name_is_not_masked() -> None:
    names = SourceNames.of(["新規程.pdf", None], ["規程.pdf", ""])
    assert names.mask("新規程.pdf と 規程.pdf") == "新規程.pdf と （権限の無い根拠）"
    # 同じ名前の資料が見られれば、その名前は伏せない。
    assert SourceNames.of(["A.pdf"], ["A.pdf"]).mask("A.pdf") == "A.pdf"
    assert SourceNames.of([], []).mask("A.pdf") == "A.pdf"


@pytest.mark.parametrize(
    ("line", "kept"),
    [
        ("根拠：新規程.pdf p.3", True),
        ("出典：受注の表（APP.ITEMS）", True),
        ("根拠：知らない資料.pdf p.3", False),
        ("根拠：新規程.pdf、知らない資料.docx", False),
        ("根拠：最新規程.pdf p.3", False),
    ],
)
def test_source_without_a_record_is_kept_only_for_a_reader_of_every_document(
    line: str, kept: bool
) -> None:
    assert SourceNames.of(["新規程.pdf"], []).keeps_unrecorded_source(line) is kept
    # 見られない資料が 1 つでもあれば残さない（名前が無い・見られる資料と同じ名前でも）。
    for hidden in ("規程.pdf", "新規程.pdf", None):
        assert not SourceNames.of(["新規程.pdf"], [hidden]).keeps_unrecorded_source(line)


WRITTEN_NAMES = {
    "エスケープ": r"見られない\_データ\(2024\) 案.pdf",
    "濁点の分かれ": unicodedata.normalize("NFD", "見られない_データ(2024) 案.pdf"),
    "全角": "見られない＿データ（２０２４）　案．ｐｄｆ",
    "半角カナ": "見られない_ﾃﾞｰﾀ(2024) 案.pdf",
    "大文字": "見られない_データ(2024) 案.PDF",
    "途中の改行": "見られない_データ\n(2024) 案.pdf",
    "空白の改行": "見られない_データ(2024)\n案.pdf",
}


@pytest.mark.parametrize("written", WRITTEN_NAMES.values(), ids=WRITTEN_NAMES)
def test_a_name_written_in_another_form_is_the_same_name(written: str) -> None:
    name = "見られない_データ(2024) 案.pdf"
    text = f"期限は{written}のとおり。"
    assert SourceNames.of([], [name]).mask(text) == "期限は（権限の無い根拠）のとおり。"
    assert SourceNames.of([], [written]).mask(f"{name} を参照") == "（権限の無い根拠） を参照"
    # 見られる資料の名前なら、どの書き方でも残す。
    assert SourceNames.of([name], [written]).mask(text) == text
    line = f"根拠：{written} p.3"
    assert SourceNames.of([name], []).keeps_unrecorded_source(line)
    assert not SourceNames.of(["別の資料.pdf"], []).keeps_unrecorded_source(line)


@pytest.mark.parametrize(
    ("name", "written"),
    [
        ("guide-2024.pdf", "guide\u20112024.pdf"),
        ("guide-2024.pdf", "guide\u22122024.pdf"),
        ("guide-2024.pdf", "guide\u20132024.pdf"),
        ("規程II.pdf", "規程Ⅱ.pdf"),
        ("(株)規程1.pdf", "㈱規程①.pdf"),
    ],
)
def test_a_compatible_character_is_the_same_character(name: str, written: str) -> None:
    for recorded, shown in ((name, written), (written, name)):
        assert SourceNames.of([], [recorded]).mask(f"{shown} を参照") == "（権限の無い根拠） を参照"
        everyone = SourceNames.of([recorded], [])
        assert everyone.mask_row(f"| {shown} p.3 | 30 |") == f"| {shown} p.3 | 30 |"


@pytest.mark.parametrize("name", ["公開手引.pdf", "a.pdf", "2024.pdf"])
def test_an_item_number_before_a_name_does_not_hide_it(name: str) -> None:
    assert SourceNames.of([], [name]).mask(f"①{name}") == "①（権限の無い根拠）"
    assert SourceNames.of([name], []).mask(f"①{name}") == f"①{name}"


def test_a_name_starting_with_a_letter_is_not_a_part_of_another_word() -> None:
    names = SourceNames.of([], ["a.md"])
    text = "data.md と A.md と 資料はa.md"
    assert names.mask(text) == "data.md と （権限の無い根拠） と 資料は（権限の無い根拠）"


def test_a_table_row_keeps_its_values() -> None:
    names = SourceNames.of(["新規程.pdf"], [r"規程|案.pdf"])
    rows = {
        r"| 規程\|案.pdf p.3 | 30 日 |": "| （権限の無い根拠） p.3 | 30 日 |",
        "| 出典：知らない資料.pdf | 新規程.pdf | 10 |": "| （権限の無い根拠） | 新規程.pdf | 10 |",
        "|---|---|": "|---|---|",
        "| 1．CSV出力 | 10.PDF出力 | .pdf、.docx |": "| 1．CSV出力 | 10.PDF出力 | .pdf、.docx |",
        "| 項目 |  | 1.5 |": "| 項目 |  | 1.5 |",
    }
    assert {row: names.mask_row(row) for row in rows} == rows
    everyone = SourceNames.of(["新規程.pdf"], [])
    for name in ("知らない資料.pdf", "1.pdf p.3", "新規程.pdf.xlsx"):
        assert everyone.mask_row(f"| {name} | 10 |") == "| （権限の無い根拠） | 10 |"


@pytest.mark.parametrize("heading", ["**次に行うこと**", "## 次に行うこと"])
@pytest.mark.parametrize("gap", ["\n", "\n\n"])
def test_the_next_heading_ends_the_removed_section(heading: str, gap: str) -> None:
    text = f"要約。\n\n**見出し**\n\n- 1 件目{gap}{heading}\n\n- 申請する"
    assert without_sections(text, {"見出し"}) == f"要約。\n\n{heading}\n\n- 申請する"


def test_sections_are_removed_with_their_items() -> None:
    text = "要約。\n\n## 見出し：\n案内の文。\n- 1 件目\n\n- 2 件目\n  続き\n\n次の節\n\n- 残る"
    assert without_sections(text, {"見出し"}) == "要約。\n\n次の節\n\n- 残る"
    assert without_sections("本文。\n", {"見出し"}) == "本文。\n"
