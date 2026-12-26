"""回答の本文の見出し・定型文・出典の表示（言語資源の answer_labels。#2181 段 5）。

回答の組み立て（render）が書く語と、回答の検査・評価・指標が回答の本文を読み分ける語を、同じ言語資源から作る。
組み立ては言語資源の hash ごとに 1 回だけ。
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from rag_parser_core.language import LanguagePack, builtin_pack, per_pack

LEGACY_UNVERIFIED_SECTION = "回答に未反映の関連章節"
LEGACY_GUIDE_HANDOFF = "次の場合は{contact}へお問い合わせください: {conditions}"


@dataclass(frozen=True)
class AnswerLabels:
    """回答の本文の見出し・定型文・出典の表示。"""

    rules_section: str
    applications_section: str
    quote_only_section: str
    quote_only_note: str
    gaps_section: str
    unverified_section: str
    deadline_section: str
    confirmations_section: str
    confirmation_only_summary: str
    neutral_summary: str
    insufficient_evidence_summary: str
    empty_search_guidance: str
    abstention_guidance: str
    citation_prefix: str
    deadline_summary: str
    operation_steps_heading: str
    confirmation_steps_heading: str
    page_location: str
    sheet_location: str
    item_bullet: str
    steps_heading_template: str
    quote_template: str
    # 小問ごとの見出しの型（{label} に小問の印、{text} に小問の文。#2399）。
    subquestion_heading_template: str
    # 窓口・人へ引き継ぐ場合。{title} に業務ガイドの題名、{contact} に窓口、{conditions} に引き継ぐ場合。
    guide_notes_section: str
    guide_notes_note_template: str
    guide_handoff_template: str
    guide_acquisition_incomplete_template: str
    # 冒頭の回答の表の右端の出典の列名と、「資料をもとに導いた結論」で表の題の下に出す案内（#4812）。
    table_source_column: str
    table_above_note: str
    # 文書全体の要約（取込のときに作った説明）を根拠にしたときの、出典の場所の表示（#4793）。
    document_summary_location: str
    # 頁の無い原本（テキスト・Markdown など）の根拠の場所。最下位の見出しと原本の行の範囲（#5450）。
    section_location: str
    line_location: str
    line_range: str
    # render() が決定的に出力する見出し行と出典行、「参考情報」の節の原文の行と節の箇条の行。
    structural_line: re.Pattern[str]
    quote_only_line: re.Pattern[str]
    section_item_line: re.Pattern[str]
    subquestion_heading_line: re.Pattern[str]

    def page(self, page: object) -> str:
        return self.page_location.format(page=page)

    def sheet(self, sheet: str, cell_range: str) -> str:
        return self.sheet_location.format(sheet=sheet, cell_range=cell_range)

    def lines(self, title: str, start: int | None, end: int | None) -> str:
        """頁の無い根拠の場所（見出しと行の範囲。分からない部分は出さず、どちらも無ければ空）。"""
        section = self.section_location.format(title=title) if title else ""
        if start is None:
            return section
        span = str(start) if end is None or end <= start else self.line_range.format(start=start, end=end)
        return section + self.line_location.format(lines=span)

    def quote(self, text: str) -> str:
        return self.quote_template.format(quote=text)

    def steps_heading(self, heading: str, title: str) -> str:
        return self.steps_heading_template.format(heading=heading, title=title) if title else heading

    def subquestion_heading(self, label: str, text: str) -> str:
        return self.subquestion_heading_template.format(label=label, text=text)

    def guide_notes_note(self, title: str) -> str:
        return self.guide_notes_note_template.format(title=title)

    def guide_handoff(self, contact: str, conditions: str) -> str:
        return self.guide_handoff_template.format(contact=contact, conditions=conditions)


def _build(pack: LanguagePack) -> AnswerLabels:
    def text(key: str) -> str:
        return pack.text("answer_labels", key)

    unverified = text("unverified_section")
    # 保存済みの言語資源が旧既定の見出しを持つ場合も、新しい回答には補読の見出しを使う。
    if unverified == LEGACY_UNVERIFIED_SECTION:
        unverified = builtin_pack().text("answer_labels", "unverified_section")
    # 旧既定の型は、「〜に引き継ぐ」のような自由文とつながらない（#7229）。変えた型はそのまま使う。
    handoff = text("guide_handoff_template")
    if handoff == LEGACY_GUIDE_HANDOFF:
        handoff = builtin_pack().text("answer_labels", "guide_handoff_template")
    note = text("quote_only_note")
    note_sentences = tuple(sentence for sentence in re.split(r"(?<=。)", note) if sentence)
    page_head = re.escape(text("page_location").split("{", 1)[0])
    sheet_head = re.escape(text("sheet_location").split("{", 1)[0])
    steps = "|".join(re.escape(text(key)) for key in ("operation_steps_heading", "confirmation_steps_heading"))
    # 見出しの型の「{title}」の前後（「（」「）」）。
    title_open, _sep, title_close = text("steps_heading_template").partition("{title}")
    title_open = title_open.replace("{heading}", "")
    quote_open, _sep, quote_close = text("quote_template").partition("{quote}")
    item = rf"(?:{re.escape(text('item_bullet'))}|[0-9]+\.\s)"
    # 小問の見出しの型の {label}・{text} 以外の部分（「質問」「：」）。
    subquestion = re.escape(text("subquestion_heading_template"))
    subquestion = subquestion.replace(re.escape("{label}"), r".{1,12}?").replace(re.escape("{text}"), r".*")
    # 業務ガイドの案内の節の注記（{title} は業務ガイドの題名。#2792）。
    guide_note = re.escape(text("guide_notes_note_template")).replace(re.escape("{title}"), r".+")
    titles = (
        text("rules_section"),
        text("applications_section"),
        text("quote_only_section"),
        note,
        *note_sentences,
        text("gaps_section"),
        unverified,
        LEGACY_UNVERIFIED_SECTION,
        text("deadline_section"),
        text("guide_notes_section"),
        text("table_above_note"),
    )
    return AnswerLabels(
        rules_section=text("rules_section"),
        applications_section=text("applications_section"),
        quote_only_section=text("quote_only_section"),
        quote_only_note=note,
        gaps_section=text("gaps_section"),
        unverified_section=unverified,
        deadline_section=text("deadline_section"),
        confirmations_section=text("confirmations_section"),
        confirmation_only_summary=text("confirmation_only_summary"),
        neutral_summary=text("neutral_summary"),
        insufficient_evidence_summary=text("insufficient_evidence_summary"),
        empty_search_guidance=text("empty_search_guidance"),
        abstention_guidance=text("abstention_guidance"),
        citation_prefix=text("citation_prefix"),
        deadline_summary=text("deadline_summary"),
        operation_steps_heading=text("operation_steps_heading"),
        confirmation_steps_heading=text("confirmation_steps_heading"),
        page_location=text("page_location"),
        sheet_location=text("sheet_location"),
        item_bullet=text("item_bullet"),
        steps_heading_template=text("steps_heading_template"),
        quote_template=text("quote_template"),
        subquestion_heading_template=text("subquestion_heading_template"),
        guide_notes_section=text("guide_notes_section"),
        guide_notes_note_template=text("guide_notes_note_template"),
        guide_handoff_template=handoff,
        guide_acquisition_incomplete_template=text("guide_acquisition_incomplete_template"),
        table_source_column=text("table_source_column"),
        table_above_note=text("table_above_note"),
        document_summary_location=text("document_summary_location"),
        section_location=text("section_location"),
        line_location=text("line_location"),
        line_range=text("line_range"),
        structural_line=re.compile(
            "|".join(re.escape(title) for title in titles)
            + rf"|(?:{steps})(?:{re.escape(title_open)}.+{re.escape(title_close)})?|"
            + re.escape(text("citation_prefix"))
            + rf".*(?: {page_head}.*| {sheet_head}.+)"
            + f"|{subquestion}"
            + f"|{guide_note}"
        ),
        quote_only_line=re.compile(rf"{item}{re.escape(quote_open)}.*{re.escape(quote_close)}"),
        section_item_line=re.compile(item),
        subquestion_heading_line=re.compile(subquestion),
    )


answer_labels = per_pack(_build)
