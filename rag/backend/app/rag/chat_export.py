"""RAG の会話を、Word・Excel の出力の中身にする（書式は `pr_system_settings.chat_export`。#7302）。

受け取るのは画面と同じ応答（`ConversationDetail`）なので、分岐と引用の権限の絞り込みは済んでいる。
見出しと引用の番号の付け方は、画面の `answer-text.ts` と `AnswerText.tsx` にそろえる。
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from pr_system_settings.chat_attachments import attachment_notices_text
from pr_system_settings.chat_export import ChatExport, ExportAnswer, ExportSource, ExportTurn

from app.rag.cross_references import split_section_path
from app.schemas.chat import ChatMessage, ConversationDetail, MessageRole, MessageStatus
from app.schemas.search import RetrievedChunk

ANSWER_IN_PROGRESS_NOTE = "回答を作成しています。"
APPROVED_FAQ_ANSWER = "登録済み Q&A の回答"
PERSONAL_DOCUMENT_BADGE = "個人用の資料"
CLARIFICATION_SKIPPED = "確認せずに回答"
GUARDRAIL_LABEL = "安全チェック"
# 画面の `search.answerDetails.citationMissing.*` と同じ文。
CITATION_MISSING_WARNING = (
    "本文と根拠を対応付けられませんでした\n"
    "この回答の本文には出典がありません。根拠の一覧で内容を確かめてください。"
)

# 表示形式（`answer_format`）を保存していない回答の、節の見出しと根拠の行の先頭。画面の
# `SECTION_TITLE` と同じ。
_SECTION_TITLE = re.compile(
    "|".join(
        [
            "資料により確認できた事項",
            "資料をもとに導いた結論",
            "質問の条件への当てはめ",
            "業務ガイドの案内",
            "質問.{1,12}?：.+",
            "参考情報",
            "資料から確認できなかった事項",
            "資料の読み込みに関する補足",
            "回答に未反映の関連章節",
            "回答時間の上限により省略した処理",
            "回答を確定するために確認すること",
            "(?:操作|確認)手順(?:（.+）)?",
            "確認できる内容",
            "資料の記載（今回への適用は未確認）",
            "資料からは確認できない点",
        ]
    )
)
_CITATION_PREFIX = "根拠："


def conversation_export(
    detail: ConversationDetail, model_names: Mapping[str, str], *, answer_id: str | None = None
) -> ChatExport:
    """会話の分岐（``answer_id`` があれば、その回答と質問だけ）を書き出す中身にする。"""
    turns: list[ExportTurn] = []
    for question in detail.messages:
        if question.role != MessageRole.USER:
            continue
        answers = [
            _answer(message, model_names)
            for message in detail.messages
            if message.role == MessageRole.ASSISTANT
            and message.reply_to_message_id == question.message_id
            and answer_id in {None, message.message_id}
        ]
        if answer_id is None or answers:
            turns.append(
                ExportTurn(
                    question.content,
                    asked_at=question.created_at,
                    attachments=[item.file_name for item in question.attachments],
                    confirmations=_confirmations(question),
                    answers=answers,
                )
            )
    return ChatExport(detail.title or "", turns, single_answer=answer_id is not None)


def _confirmations(question: ChatMessage) -> list[tuple[str, str]]:
    if question.clarification is None:
        return []
    return [
        (
            entry.prompt,
            "、".join([*entry.selected, *([entry.other_text] if entry.other_text else [])])
            or CLARIFICATION_SKIPPED,
        )
        for entry in question.clarification.entries
    ]


def _answer(message: ChatMessage, model_names: Mapping[str, str]) -> ExportAnswer:
    model = model_names.get(message.model or "", message.model or "")
    if message.status != MessageStatus.COMPLETE:
        # 失敗・停止は、画面と同じ理由の文だけを書く。
        note = (
            ANSWER_IN_PROGRESS_NOTE
            if message.status == MessageStatus.STREAMING
            else message.content
        )
        return ExportAnswer(
            note=note, model=model, created_at=message.created_at, warnings=_warnings(message)
        )
    answer_format = message.answer_format or {}
    text, marks = _number_citations(message.content, answer_format)
    return ExportAnswer(
        text,
        model=APPROVED_FAQ_ANSWER if message.approved_faq_answer else model,
        created_at=message.created_at,
        sources=_sources(message, marks),
        # 引用の無い回答の件数は、AI に渡しただけの根拠の数なので書かない。
        withheld_sources=(
            0 if message.answer_citation_missing else message.withheld_evidence_count
        ),
        warnings=_warnings(message),
        headings=_section_headings(text, answer_format),
        notice="" if message.approved_faq_answer else (message.notice or ""),
    )


def _warnings(message: ChatMessage) -> list[str]:
    """画面が回答の下に出す案内（同じ順）。"""
    guardrail = " / ".join(message.guardrail_warnings)
    found = (
        CITATION_MISSING_WARNING if message.answer_citation_missing else "",
        attachment_notices_text(message.attachment_notices),
        f"{GUARDRAIL_LABEL}: {guardrail}" if guardrail else "",
    )
    return [text for text in found if text]


def _number_citations(text: str, answer_format: Mapping[str, str]) -> tuple[str, dict[int, str]]:
    """根拠の行に、本文順の番号「[n]」を付ける（同じ行は同じ番号。回答の表の出典の列と合う）。

    2 つ目の値は、本文の何番目の根拠の行か（1 始まり。引用の ``answer_citation_lines``）→ 番号。
    """
    prefix = answer_format.get("citation_prefix") or _CITATION_PREFIX
    numbers: dict[str, int] = {}
    marks: dict[int, str] = {}
    lines = []
    for line in text.split("\n"):
        key = line.strip()
        if key.startswith(prefix):
            mark = f"[{numbers.setdefault(key, len(numbers) + 1)}]"
            marks[len(marks) + 1] = mark
            line = f"{line.rstrip()} {mark}"
        lines.append(line)
    return "\n".join(lines), marks


def _section_headings(text: str, answer_format: Mapping[str, str]) -> frozenset[str]:
    fixed = {value for key, value in answer_format.items() if key.endswith("_section")}
    patterns = [_SECTION_TITLE]
    steps = [
        re.escape(answer_format[key])
        for key in ("operation_steps_heading", "confirmation_steps_heading")
        if answer_format.get(key)
    ]
    if steps:
        heading = f"(?:{'|'.join(steps)})"
        template = answer_format.get("steps_heading_template") or "{heading}（{title}）"
        patterns.append(re.compile(heading))
        patterns.append(_template(template, heading=heading, title=".+"))
    if subquestion := answer_format.get("subquestion_heading_template"):
        patterns.append(_template(subquestion, label=".+?", text=".+"))
    return frozenset(
        line
        for line in (raw.strip() for raw in text.split("\n"))
        if line in fixed or any(pattern.fullmatch(line) for pattern in patterns)
    )


def _template(template: str, **values: str) -> re.Pattern[str]:
    """「{heading}（{title}）」のような書式の、値の所だけを正規表現にする。"""
    pattern = re.escape(template)
    for name, value in values.items():
        pattern = pattern.replace(re.escape(f"{{{name}}}"), value)
    return re.compile(pattern)


def _sources(message: ChatMessage, marks: Mapping[int, str]) -> list[ExportSource]:
    """回答で引用した根拠。引用が 1 件も無い回答は、渡しただけの根拠を参照元にしない。

    回答がまとまり（親）だけを引用した資料（#2710）は、番号で結べなければ、そのまとまりの箇所を
    書く。引用したかを記録していない古い回答は区別できないので、全件を書く。
    """
    if message.answer_citation_missing:
        return []
    sources = [(chunk, _chunk_marks(chunk, marks)) for chunk in message.citations]
    cited = [
        (chunk, mark)
        for chunk, mark in sources
        if mark or chunk.metadata.get("evidence_model_used") is True
    ]
    documents = {chunk.document_id for chunk, _ in cited}
    cited += [
        (chunk, mark)
        for chunk, mark in sources
        if chunk.document_id not in documents and chunk.metadata.get("evidence_parent_used") is True
    ]
    recorded = any("evidence_model_used" in chunk.metadata for chunk in message.citations)
    if not cited and not recorded and not message.withheld_evidence_count:
        cited = sources
    return [
        ExportSource(
            chunk.file_name or chunk.document_id,
            location=_location(chunk.metadata),
            mark=mark,
            badge=PERSONAL_DOCUMENT_BADGE if chunk.metadata.get("personal") is True else "",
        )
        for chunk, mark in cited
    ]


def _chunk_marks(chunk: RetrievedChunk, marks: Mapping[int, str]) -> str:
    """この箇所を引用した根拠の行の番号。位置が決まらない行は、画面がその行から開く箇所に付ける。"""
    keys = ("answer_citation_lines", "answer_citation_candidate_open_lines")
    found = [
        marks[line]
        for lines in map(chunk.metadata.get, keys)
        if isinstance(lines, list)
        for line in lines
        if isinstance(line, int) and line in marks
    ]
    return "".join(dict.fromkeys(found))


def _location(metadata: Mapping[str, Any]) -> str:
    """章・シート・頁。"""
    start = _page(metadata.get("page_start")) or _page(metadata.get("page_number"))
    end = _page(metadata.get("page_end"))
    page = f"p.{start}-{end}" if start and end > start else f"p.{start}" if start else ""
    parts = (
        " > ".join(split_section_path(metadata.get("section_path"))),
        str(metadata.get("sheet_name") or ""),
        page,
    )
    return " · ".join(part for part in parts if part)


def _page(value: object) -> int:
    """頁の番号（無い・数でない値は 0）。"""
    return int(value) if isinstance(value, int | float | str) and str(value).isdecimal() else 0
