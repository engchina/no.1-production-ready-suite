"""共有した回答の本文から、見られない資料の名前を除く（D-7303）。会話での動きは製品のテストで確かめる。"""

from __future__ import annotations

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


@pytest.mark.parametrize("heading", ["**次に行うこと**", "## 次に行うこと"])
@pytest.mark.parametrize("gap", ["\n", "\n\n"])
def test_the_next_heading_ends_the_removed_section(heading: str, gap: str) -> None:
    text = f"要約。\n\n**見出し**\n\n- 1 件目{gap}{heading}\n\n- 申請する"
    assert without_sections(text, {"見出し"}) == f"要約。\n\n{heading}\n\n- 申請する"


def test_sections_are_removed_with_their_items() -> None:
    text = "要約。\n\n## 見出し：\n案内の文。\n- 1 件目\n\n- 2 件目\n  続き\n\n次の節\n\n- 残る"
    assert without_sections(text, {"見出し"}) == "要約。\n\n次の節\n\n- 残る"
    assert without_sections("本文。\n", {"見出し"}) == "本文。\n"
