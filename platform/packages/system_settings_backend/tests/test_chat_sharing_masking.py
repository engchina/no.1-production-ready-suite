"""共有した回答の本文から、見られない資料の名前を除く（D-7303）。会話での動きは製品のテストで確かめる。"""

from __future__ import annotations

import pytest

from pr_system_settings.chat_sharing.masking import SourceNames, without_sections

NAMES = SourceNames.of(
    ["新規程.pdf", "手引き.pdf", None],
    ["新規程.pdf", "手引き.pdf", "規程.pdf", "旧手順書.markdown", ""],
)


def test_hidden_name_inside_a_readable_name_is_not_masked() -> None:
    assert NAMES.mask("新規程.pdf と 規程.pdf") == "新規程.pdf と （権限の無い根拠）"
    # 同じ名前の資料が 1 つでも見られれば、その名前は伏せない。
    assert SourceNames.of(["A.pdf"], ["A.pdf", "A.pdf"]).mask("A.pdf") == "A.pdf"
    assert SourceNames.of([], []).mask("A.pdf") == "A.pdf"


@pytest.mark.parametrize(
    ("line", "readable"),
    [
        ("根拠：新規程.pdf p.3-5", True),
        ("根拠：新規程.pdf シート「売上、費用」 A6:F6", True),
        ("- 出典：新規程.pdf（第 2 章、p.3）", True),
        ("根拠：新規程.pdf p.3、5", True),
        ("根拠：新規程.pdf p.3、手引き.pdf 第 2 章、第 3 章", True),
        ("根拠：新規程 p.3", True),
        ("根拠：「新規程.pdf」 p.3", True),
        ("（出典：新規程.pdf、p.3）", True),
        ("出典：「新規程.pdf、第 2 章」", True),
        ("根拠：（新規程.pdf、知らない資料）", False),
        ("根拠：規程.pdf p.3", False),
        ("根拠：旧手順書 p.3、手引き.pdf p.1", False),
        ("根拠：新規程.pdf p.3・規程.pdf p.1", False),
        ("根拠：新規程.pdf（知らない資料.docx）", False),
        ("根拠：新規程.pdf（知らない資料.markdown）", False),
        ("根拠：新規程.pdf（旧手順書）", False),
        ("根拠：新規程.pdf、知らない資料", False),
        ("根拠：知らない資料 p.3", False),
    ],
)
def test_line_without_evidence_is_kept_only_for_readable_names(line: str, readable: bool) -> None:
    assert NAMES.cites_only_readable(line) is readable


@pytest.mark.parametrize("names", [[], ["新規程.pdf"]])
def test_reader_of_every_document_keeps_other_sources(names: list[str]) -> None:
    sources = SourceNames.of(names, names)
    assert sources.cites_only_readable("出典：受注の表")
    assert sources.cites_only_readable("出典：APP.ITEMS")
    assert not sources.cites_only_readable("出典：知らない資料.pdf")


@pytest.mark.parametrize("heading", ["**次に行うこと**", "## 次に行うこと"])
@pytest.mark.parametrize("gap", ["\n", "\n\n"])
def test_the_next_heading_ends_the_removed_section(heading: str, gap: str) -> None:
    text = f"要約。\n\n**見出し**\n\n- 1 件目{gap}{heading}\n\n- 申請する"
    assert without_sections(text, {"見出し"}) == f"要約。\n\n{heading}\n\n- 申請する"


def test_sections_are_removed_with_their_items() -> None:
    text = "要約。\n\n## 見出し：\n案内の文。\n- 1 件目\n\n- 2 件目\n  続き\n\n次の節\n\n- 残る"
    assert without_sections(text, {"見出し"}) == "要約。\n\n次の節\n\n- 残る"
    assert without_sections("本文。\n", {"見出し"}) == "本文。\n"
