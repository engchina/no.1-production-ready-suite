"""回答の根拠（成果物 kind=`answer_evidence`・「回答の根拠」。#2328）。

チャットの回答の下の「AI に渡した N 件 ／ 回答で引用 M 件」（RAG のチャットと同じ
共有の部品）と、外部の MCP クライアントへの `sources` の正本。組み込み Runtime は
回答を確定するときに 1 回作る。

- AI に渡した根拠: その Run でモデルに渡したツールの結果のうち、根拠を返すツール
  （検索の `evidence` と原文読み取りの chunk）。同じ chunk
  （`document_id`・`chunk_id`）は 1 回だけ、出てきた順。
- 回答で引用した根拠: 利用者に見せる回答が書いた根拠の ID
  （省いて書いた形を含む。`answer_references.cited_chunk_ids`）と、決定的な照合で段落に結び付けた根拠。
- 回答での使われ方（`answer_use`。該当確認済み / 参考）は、回答で引用した根拠に、
  RAG が同じ根拠に付けた値があれば残す。
- 会話の添付の根拠（#2554）: 添付を読むツール（`chat_attachment_read_section` /
  `chat_attachment_read_rows` / `chat_attachment_find`）が返した節・行・一致した箇所。
  `document_id` は `attachment:<添付の ID>`（RAG の文書ではないので、根拠の原文・図を
  開く確かめ（`passed_evidence`）には入れない）。添付は根拠の ID の
  印が無いため、回答で引用は回答がその添付のファイル名を書いたときに付ける。

- 利用者が選んだ登録済みQ&A（#5136）: RAG の回答のツール（`rag_search` /
  `rag_chat`）が返した `approved_faq`。`document_id` は `approved_faq:<Q&A の ID>`
  （RAG の文書ではないので、会話の添付と同じく原文・図を開く確かめには入れない）。利用者が選んで
  RAG が返した登録済みの回答で、その Run の回答の根拠なので、回答で引用にする。

- 段落に結び付ける根拠: 段落が書いた根拠の ID の印と、段落の特徴（引用・ID・コード・見出し・
  同じ文字の並び）の決定的な照合で決める（#4714）。
"""

from __future__ import annotations

import functools
import itertools
import re
import sys
import unicodedata
from collections.abc import Collection, Mapping, Sequence
from typing import TYPE_CHECKING, Any

from pr_system_settings.chat_attachments.tools import (
    FIND_TOOL_NAME,
    LIST_TOOL_NAME,
    READ_ROWS_TOOL_NAME,
    READ_SECTION_TOOL_NAME,
    VIEW_IMAGE_TOOL_NAME,
)

from app.features.agent.answer_data import DataReferenceError
from app.features.agent.answer_passages import (
    KIND_CITATION,
    non_claim_passages,
    passage_spans,
)
from app.features.agent.answer_references import cited_chunk_ids, evidence_items, locator_labels
from app.features.agent.evidence_match import (
    EvidenceText,
    answer_features,
    matched_features,
    order_weights,
)
from app.features.agent.support_task import (
    RAG_ANSWER_TOOLS,
    RAG_APPROVED_FAQ_TOOLS,
    chosen_approved_faq,
)
from app.features.agent.tools import mcp_base_tool_name

if TYPE_CHECKING:
    from app.features.agent.runtime import RunStep

JsonObject = dict[str, Any]

ANSWER_EVIDENCE_KIND = "answer_evidence"
ANSWER_EVIDENCE_NAME = "回答の根拠"
# 1 つの Run の根拠の上限（画面の一覧と成果物の大きさ）。
MAX_ANSWER_EVIDENCE = 200
# 会話の添付の根拠（#2554）。
ATTACHMENT_DOCUMENT_PREFIX = "attachment:"
ATTACHMENT_EVIDENCE_TYPE = "chat_attachment"
# 添付の根拠の抜粋の上限（節は 1 回に 8000 文字まで読めるので、画面と成果物では縮める）。
ATTACHMENT_EXCERPT_CHARACTERS = 2_000
# 利用者が選んだ登録済みQ&Aの根拠（#5136）。
APPROVED_FAQ_DOCUMENT_PREFIX = "approved_faq:"
APPROVED_FAQ_EVIDENCE_TYPE = "approved_faq"
APPROVED_FAQ_SOURCE_NAME = "登録済み Q&A"
# RAG の文書ではない根拠の document_id の接頭辞（RAG の文書・chunk の ID として扱わない）。
NON_RAG_DOCUMENT_PREFIXES = (ATTACHMENT_DOCUMENT_PREFIX, APPROVED_FAQ_DOCUMENT_PREFIX)
_ANSWER_USES = frozenset({"confirmed", "reference"})
# 決定的な照合で 1 つの段落に結び付ける根拠の上限（当たりの重みの大きい順）。
MAX_TEXT_BOUND_PER_PASSAGE = 3
# 「参考情報」に出す根拠の原文の上限の文字数。
REFERENCE_QUOTE_CHARACTERS = 200
# RAG の根拠の項目のうち、そのまま写すもの。
_COPIED_FIELDS = (
    "document_id",
    "chunk_id",
    "file_name",
    "excerpt",
    "truncated",
    # 本文を省いた・切った範囲（#3321。公開の MCP の sources が chunk の中の位置を返す）。
    "text_omitted",
    "text_length",
    "excerpt_range",
    "header_range",
    "next_offset",
    "locator",
    "role",
    "content_kind",
    "evidence_type",
    "image_ref",
    "score",
    "rerank_score",
    "superseded",
    "chat_attachment_id",
    "approved_faq_id",
)


def passed_evidence(
    steps: Sequence[RunStep], *, limit: int | None = MAX_ANSWER_EVIDENCE
) -> list[JsonObject]:
    """その Run でモデルに渡した根拠（chunk で重複を除き、出てきた順）。

    画面の根拠の一覧（`items`）と、画面から根拠の原文・図を開くときの確かめ（`rag_figures`）が
    同じこの関数を使う（2 つの集合をずらさない。#2427）。

    同じ chunk を後の呼び出しが返し、RAG がそこで回答での使われ方（`answer_use`）を付けていれば、
    その値を足す。
    """
    items: dict[tuple[str, str], JsonObject] = {}
    for step in steps:
        call, result = step.tool_call, step.tool_result
        if call is None or result is None or not result.success or step.status != "completed":
            continue
        output = result.output
        if not isinstance(output, dict):
            continue
        for item in evidence_items(mcp_base_tool_name(call.name), output):
            document_id, chunk_id = item["document_id"], item["chunk_id"]
            known = items.get((document_id, chunk_id))
            if known is not None:
                if known.get("answer_use") not in _ANSWER_USES:
                    known["answer_use"] = item.get("answer_use")
                continue
            if limit is None or len(items) < limit:
                items[(document_id, chunk_id)] = dict(item)
    return list(items.values())


def selected_answer_evidence(steps: Sequence[RunStep], answer: str) -> list[JsonObject]:
    """上限内で明示引用を必ず残し、残りは取得順で選ぶ。引用自体が上限を超えたら確定しない。"""
    passed = passed_evidence(steps, limit=None)
    explicit = cited_chunk_ids(answer, [item["chunk_id"] for item in passed])
    cited = [item for item in passed if item["chunk_id"] in explicit]
    if len(cited) != len(explicit):
        raise DataReferenceError("片段IDが複数の文書に対応するため、引用を一意に解決できません。")
    if len(cited) > MAX_ANSWER_EVIDENCE:
        raise DataReferenceError(
            f"回答の根拠が上限 {MAX_ANSWER_EVIDENCE} 件を超えています。"
            "引用する根拠を絞ってください。"
        )
    selected = {(item["document_id"], item["chunk_id"]) for item in cited}
    for item in passed:
        if len(selected) >= MAX_ANSWER_EVIDENCE:
            break
        selected.add((item["document_id"], item["chunk_id"]))
    return [item for item in passed if (item["document_id"], item["chunk_id"]) in selected]


def _completed_outputs(steps: Sequence[RunStep], names: frozenset[str]) -> list[tuple[str, Any]]:
    outputs: list[tuple[str, Any]] = []
    for step in steps:
        call, result = step.tool_call, step.tool_result
        if call is None or result is None or not result.success or step.status != "completed":
            continue
        if call.name in names:
            outputs.append((call.name, result.output))
    return outputs


def _excerpt(text: str) -> tuple[str, bool]:
    if len(text) <= ATTACHMENT_EXCERPT_CHARACTERS:
        return text, False
    return text[:ATTACHMENT_EXCERPT_CHARACTERS], True


def _row_line(values: Any) -> str:
    if not isinstance(values, Mapping):
        return ""
    return " / ".join(f"{column}: {value}" for column, value in values.items() if value is not None)


def _attachment_item(
    attachment_id: str,
    file_name: str,
    chunk_id: str,
    text: str,
    *,
    locator: JsonObject,
    section_title: str | None = None,
    content_kind: str,
) -> JsonObject:
    excerpt, truncated = _excerpt(text)
    item: JsonObject = {
        "document_id": f"{ATTACHMENT_DOCUMENT_PREFIX}{attachment_id}",
        "chunk_id": chunk_id,
        "file_name": file_name,
        "excerpt": excerpt,
        "truncated": truncated,
        "locator": locator,
        "content_kind": content_kind,
        "evidence_type": ATTACHMENT_EVIDENCE_TYPE,
        "chat_attachment_id": attachment_id,
    }
    # PDF の節の見出しは「p.N」（頁と同じ）なので、頁があれば見出しに重ねない。
    if section_title and section_title != f"p.{locator.get('page_start')}":
        item["section"] = {"title": section_title}
    return item


def _section_locator(page: Any) -> JsonObject:
    if isinstance(page, int) and not isinstance(page, bool) and page > 0:
        return {"page_start": page, "page_end": page}
    return {}


def _rows_locator(sheet: str, start: int, end: int) -> JsonObject:
    return {"sheet_name": sheet, "row_start": start, "row_end": end}


def attachment_evidence(steps: Sequence[RunStep]) -> list[JsonObject]:
    """その Run で添付を読むツールが返した根拠（#2554。節・行の範囲で重複なし、出てきた順）。

    `chat_attachment_find` の結果は頁・見出しを返さないので、同じ Run の
    `chat_attachment_list` の節から引く。
    """
    sections: dict[tuple[str, str], tuple[str | None, Any]] = {}
    for _name, output in _completed_outputs(steps, frozenset({LIST_TOOL_NAME})):
        attachments = output.get("attachments") if isinstance(output, Mapping) else None
        for attachment in attachments if isinstance(attachments, list) else []:
            if not isinstance(attachment, Mapping):
                continue
            for section in attachment.get("sections") or []:
                if isinstance(section, Mapping):
                    sections[
                        (str(attachment.get("attachment_id")), str(section.get("section_id")))
                    ] = (
                        section.get("title") if isinstance(section.get("title"), str) else None,
                        section.get("page"),
                    )
    items: dict[str, JsonObject] = {}

    def add(item: JsonObject) -> None:
        if item["chunk_id"] not in items and len(items) < MAX_ANSWER_EVIDENCE:
            items[item["chunk_id"]] = item

    read_tools = frozenset(
        {READ_SECTION_TOOL_NAME, READ_ROWS_TOOL_NAME, FIND_TOOL_NAME, VIEW_IMAGE_TOOL_NAME}
    )
    for name, output in _completed_outputs(steps, read_tools):
        if not isinstance(output, Mapping):
            continue
        if name == VIEW_IMAGE_TOOL_NAME:
            image = _image_evidence(output)
            if image is not None:
                add(image)
        elif name == READ_SECTION_TOOL_NAME:
            attachment_id, section_id = output.get("attachment_id"), output.get("section_id")
            content = output.get("content")
            if not isinstance(attachment_id, str) or not isinstance(section_id, str):
                continue
            if not isinstance(content, str) or not content.strip():
                continue
            add(
                _attachment_item(
                    attachment_id,
                    str(output.get("file_name") or attachment_id),
                    f"{ATTACHMENT_DOCUMENT_PREFIX}{attachment_id}:{section_id}",
                    content,
                    locator=_section_locator(output.get("page")),
                    section_title=output.get("title")
                    if isinstance(output.get("title"), str)
                    else None,
                    content_kind="text",
                )
            )
        elif name == READ_ROWS_TOOL_NAME:
            attachment_id, sheet = output.get("attachment_id"), output.get("sheet")
            rows = [row for row in output.get("rows") or [] if isinstance(row, Mapping)]
            numbers: list[int] = [
                number for row in rows if isinstance(number := row.get("row_number"), int)
            ]
            if not isinstance(attachment_id, str) or not isinstance(sheet, str) or not numbers:
                continue
            start, end = min(numbers), max(numbers)
            add(
                _attachment_item(
                    attachment_id,
                    str(output.get("file_name") or attachment_id),
                    f"{ATTACHMENT_DOCUMENT_PREFIX}{attachment_id}:{sheet}:{start}-{end}",
                    "\n".join(_row_line(row.get("values")) for row in rows),
                    locator=_rows_locator(sheet, start, end),
                    content_kind="sheet",
                )
            )
        else:
            for match in output.get("matches") or []:
                if not isinstance(match, Mapping):
                    continue
                attachment_id, snippet = match.get("attachment_id"), match.get("snippet")
                if not isinstance(attachment_id, str) or not isinstance(snippet, str):
                    continue
                file_name = str(match.get("file_name") or attachment_id)
                section_id, sheet, row = (
                    match.get("section_id"),
                    match.get("sheet"),
                    match.get("row_number"),
                )
                if isinstance(section_id, str):
                    title, page = sections.get((attachment_id, section_id), (None, None))
                    add(
                        _attachment_item(
                            attachment_id,
                            file_name,
                            f"{ATTACHMENT_DOCUMENT_PREFIX}{attachment_id}:{section_id}",
                            snippet,
                            locator=_section_locator(page),
                            section_title=title,
                            content_kind="text",
                        )
                    )
                elif isinstance(sheet, str) and isinstance(row, int):
                    add(
                        _attachment_item(
                            attachment_id,
                            file_name,
                            f"{ATTACHMENT_DOCUMENT_PREFIX}{attachment_id}:{sheet}:{row}-{row}",
                            snippet,
                            locator=_rows_locator(sheet, row, row),
                            content_kind="sheet",
                        )
                    )
    return list(items.values())


def approved_faq_evidence(steps: Sequence[RunStep]) -> list[JsonObject]:
    """利用者が選んだ登録済みQ&Aの根拠（RAG の検索が返した `approved_faq`。Q&A ごとに 1 件）。"""
    items: dict[str, JsonObject] = {}
    for step in steps:
        call, result = step.tool_call, step.tool_result
        if call is None or result is None or not result.success or step.status != "completed":
            continue
        if mcp_base_tool_name(call.name) not in RAG_APPROVED_FAQ_TOOLS:
            continue
        faq = chosen_approved_faq(result.output)
        if faq is None or str(faq["id"]) in items:
            continue
        faq_id = str(faq["id"])
        question = faq.get("question")
        answer = faq.get("answer")
        if not isinstance(answer, str):
            # rag_search は登録済みの回答を answer（回答の本文）に返す。
            output = result.output
            answer = output.get("answer") if isinstance(output, Mapping) else None
        excerpt, truncated = _excerpt(answer if isinstance(answer, str) else "")
        item: JsonObject = {
            "document_id": f"{APPROVED_FAQ_DOCUMENT_PREFIX}{faq_id}",
            "chunk_id": f"{APPROVED_FAQ_DOCUMENT_PREFIX}{faq_id}",
            "file_name": APPROVED_FAQ_SOURCE_NAME,
            "excerpt": excerpt,
            "truncated": truncated,
            "evidence_type": APPROVED_FAQ_EVIDENCE_TYPE,
            "approved_faq_id": faq_id,
        }
        if isinstance(question, str) and question:
            item["section"] = {"title": question}
        items[faq_id] = item
    return list(items.values())


def _image_evidence(output: Mapping[str, Any]) -> JsonObject | None:
    """画像の原本を読んだ根拠（#2652）。モデルへ届いた画像か、Vision モデルが読んだ文だけ。

    モデルに渡らなかった画像（非対応・上限）は読んだ扱いにしない。
    """
    attachment_id, sha = output.get("attachment_id"), output.get("content_sha256")
    if not isinstance(attachment_id, str) or not isinstance(sha, str):
        return None
    focus = str(output.get("focus") or "")
    refs = [ref for ref in output.get("content_images") or [] if isinstance(ref, Mapping)]
    delivered = [ref for ref in refs if ref.get("model_input") == "attached"]
    reading = output.get("content")
    if delivered:
        text = f"原画像（観点: {focus}）"
        provenance: JsonObject = {
            "image_id": delivered[0].get("image_id"),
            "model_input": "attached",
        }
    elif isinstance(reading, str) and reading.strip():
        text = reading
        provenance = {
            "read_by": output.get("read_by"),
            "content_source": output.get("content_source"),
        }
    else:
        return None
    item = _attachment_item(
        attachment_id,
        str(output.get("file_name") or attachment_id),
        f"{ATTACHMENT_DOCUMENT_PREFIX}{attachment_id}:image:{sha[:16]}",
        text,
        locator={},
        content_kind="image",
    )
    item["image_reading"] = {**provenance, "focus": focus, "content_sha256": sha}
    return item


# ファイル名の照合で同じとみなすダッシュ（モデルは「-」を「‑」などに書き換えることがある）。
_DASHES = str.maketrans(dict.fromkeys("‐‑‒–—―−－", "-"))


def _comparable(text: str) -> str:
    return unicodedata.normalize("NFKC", text).translate(_DASHES).casefold()


def _attachment_cited(answer: str, file_name: str) -> bool:
    """回答が添付のファイル名（拡張子つき、または拡張子なし）を書いたか。"""
    name = _comparable(file_name).strip()
    if not name:
        return False
    text = _comparable(answer)
    stem = name.rsplit(".", 1)[0] if "." in name else name
    return name in text or (len(stem) >= 3 and stem in text)


# 回答が本文に書いた根拠の ID の印（「【証拠 ID: 0f3a…:7】」「〔根拠: …〕」「[evidence_id: …]」）。
# 中の ID を根拠に引き当てられた印だけを数える（Markdown のリンク `[文](URL)` は除く）。
_MARKER_BRACKETS = {"【": "】", "〔": "〕", "[": "]"}


@functools.cache
def _marker() -> re.Pattern[str]:
    """括弧を重ねた印（`【【…】】`）も 1 つの印として読む。中身には同じ種類の括弧を含めない。

    重ねた括弧の間には、改行を除く空白と書式文字（一般カテゴリ Cf。ZWSP・BOM など）を許す（初めて
    使うときに Unicode のデータから作る）。
    """
    format_chars = "".join(
        chr(code) for code in range(sys.maxunicode + 1) if unicodedata.category(chr(code)) == "Cf"
    )
    pad = rf"(?:[^\S\n]|[{re.escape(format_chars)}])*"
    patterns = []
    for open_, close in _MARKER_BRACKETS.items():
        o, c = re.escape(open_), re.escape(close)
        link = r"(?!\()" if open_ == "[" else ""
        patterns.append(rf"{o}(?:{pad}{o})*[^{o}{c}\n]{{1,200}}{c}(?:{pad}{c})*+{link}")
    return re.compile("|".join(patterns))


def _balanced_marker(text: str) -> str:
    """印の範囲を括弧の対応で決める: 開きと閉じの少ない方の数だけ、内側から対にした範囲（#5190）。

    中身に同じ種類の括弧を含めないので、開きは先頭に、閉じは末尾にだけ並ぶ。閉じが多いときの残りは
    外側の本文の括弧と対になる（`【注: …【根拠: …】】`）。
    """
    close = _MARKER_BRACKETS[text[0]]
    opens = [index for index, char in enumerate(text) if char == text[0]]
    closes = [index for index, char in enumerate(text) if char == close]
    pairs = min(len(opens), len(closes))
    return text[opens[-pairs] : closes[pairs - 1] + 1]


def _ordered_ids(ids: set[str], order: Sequence[str]) -> list[str]:
    return [chunk_id for chunk_id in order if chunk_id in ids]


def _markers(answer: str, chunk_ids: Sequence[str]) -> list[JsonObject]:
    """回答の中の根拠の ID の印と、引き当てた根拠（印の原文, chunk の一覧）。"""
    markers: list[JsonObject] = []
    for text in dict.fromkeys(
        _balanced_marker(match.group(0)) for match in _marker().finditer(answer)
    ):
        ids = cited_chunk_ids(text, chunk_ids)
        if ids:
            markers.append({"text": text, "chunk_ids": _ordered_ids(ids, chunk_ids)})
    return markers


def _passages(
    answer: str,
    chunk_ids: Sequence[str],
    markers: list[JsonObject],
    text_bound: Mapping[str, list[str]],
) -> list[JsonObject]:
    """回答の段落ごとの根拠（段落の原文, chunk の一覧）。

    根拠は、段落が書いた根拠の ID の印の根拠と、決定的な照合で結び付けた根拠（`text_bound`）。
    画面は段落の下に
    「根拠：文書 p.N」を出す。根拠の無い段落は入れない。
    """
    passages: list[JsonObject] = []
    for text in dict.fromkeys(_answer_passages(answer)):
        ids: set[str] = set()
        for marker in markers:
            if marker["text"] in text:
                ids.update(marker["chunk_ids"])
        ids.update(text_bound.get(text, ()))
        if ids:
            passages.append({"text": text, "chunk_ids": _ordered_ids(ids, chunk_ids)})
    return passages


def _answer_passages(answer: str) -> list[str]:
    """回答の段落の原文（行ごとに分けた文）。"""
    return [
        text for line in answer.split("\n") for _start, _end, text in passage_spans(line) if text
    ]


# ---- 決定的な照合（検証が判定を出さなかったとき。#2707） ------------------------------

# 文書名の後ろの頁（「p.3」「p. 3-5」「pp.3–5」「3 頁」「3ページ」）。
_PAGE = re.compile(
    r"(?<![A-Za-z])p{1,2}\.?\s*([0-9]{1,4})(?:\s*[-–〜~]\s*([0-9]{1,4}))?"
    r"|([0-9]{1,4})\s*(?:[-–〜~]\s*([0-9]{1,4})\s*)?(?:ページ|頁)",
    re.IGNORECASE,
)
# 抜粋の中の HTML の印（表の抜粋）と、原文を文に分ける区切り。
_TAG = re.compile(r"<[^>]+>")
_SENTENCE_END = re.compile(r"(?<=[。！？!?])|\n+")
# 文書の表の行のセルの区切り（`\|` は文字）と、区切りの行のセル、Markdown の見出しの行。
_CELL_SEPARATOR = re.compile(r"(?<!\\)\|")
_TABLE_RULE = re.compile(r":?-+:?")
_MARKDOWN_HEADING = re.compile(r"\s*#{1,6}\s+\S")
# 表の引用のセルを縮めるときの最小の長さ。
_MIN_QUOTE_CELL_CHARACTERS = 20
_MIN_FILE_STEM_CHARS = 3


def _evidence_text(item: Mapping[str, Any]) -> EvidenceText:
    evidence = EvidenceText()
    evidence.add(item.get("excerpt"), locator_labels(dict(item)), [item.get("file_name")])
    return evidence


def _pages(text: str) -> list[tuple[int, int]]:
    ranges: list[tuple[int, int]] = []
    for match in _PAGE.finditer(unicodedata.normalize("NFKC", text)):
        start = int(match.group(1) or match.group(3))
        end = int(match.group(2) or match.group(4) or start)
        ranges.append((start, max(start, end)))
    return ranges


def _page_range(item: Mapping[str, Any]) -> tuple[int, int] | None:
    locator = item.get("locator")
    if not isinstance(locator, Mapping):
        return None
    start, end = locator.get("page_start"), locator.get("page_end")
    if not isinstance(start, int) or isinstance(start, bool) or start <= 0:
        return None
    if isinstance(end, int) and not isinstance(end, bool) and end >= start:
        return start, end
    return start, start


def _names_document(text: str, file_name: str) -> bool:
    """段落が文書のファイル名（拡張子つき、または 3 文字以上の拡張子なしの名前）を書いたか。"""
    name = _comparable(file_name).strip()
    if not name:
        return False
    value = _comparable(text)
    stem = name.rsplit(".", 1)[0] if "." in name else name
    return name in value or (len(stem) >= _MIN_FILE_STEM_CHARS and stem in value)


def _located(text: str, items: Sequence[Mapping[str, Any]], *, citation: bool) -> list[str]:
    """段落が文書名と頁で指した根拠（文書名を書き、書いた頁が根拠の頁に重なるもの）。

    出典の行（`citation`）で頁を書いていないときは、その文書の最初の根拠に結び付ける（どの根拠か
    決まらないが、文書は回答が示した）。主張の段落の頁の無い文書名は結び付けない（特徴の照合に任せる）。
    """
    pages = _pages(text)
    found: list[str] = []
    for file_name in dict.fromkeys(str(item.get("file_name") or "") for item in items):
        if not file_name or not _names_document(text, file_name):
            continue
        same = [item for item in items if item.get("file_name") == file_name]
        if pages:
            for item in same:
                page = _page_range(item)
                if page and any(start <= page[1] and page[0] <= end for start, end in pages):
                    found.append(str(item["chunk_id"]))
        elif citation:
            found.append(str(same[0]["chunk_id"]))
    return found


def _featured(
    passage: str, items: Sequence[Mapping[str, Any]], texts: list[EvidenceText]
) -> list[str]:
    """段落の特徴（`evidence_match`）で当たった根拠。回答に固有の特徴（その特徴を持つ根拠が少ない）
    で当たったものを、当たりの重みの大きい順に `MAX_TEXT_BOUND_PER_PASSAGE` 件まで。"""
    features = answer_features(passage)
    matched = [matched_features(features, text) for text in texts]
    ranked = sorted(
        (
            (-weight, index)
            for index, ((distinct, weight), keys) in enumerate(
                zip(order_weights(matched), matched, strict=True)
            )
            if keys and distinct
        ),
    )
    return [str(items[index]["chunk_id"]) for _weight, index in ranked[:MAX_TEXT_BOUND_PER_PASSAGE]]


def _text_bound(answer: str, items: Sequence[Mapping[str, Any]]) -> dict[str, list[str]]:
    """決定的な照合で段落に結び付けた根拠（段落の原文 → chunk の一覧）。

    主張の段落は、段落の特徴で当たった根拠と、書いた文書名と頁で指した根拠。出典の行は、書いた
    文書名と頁で指した根拠。見出し・質問・不足の文などには結び付けない。
    """
    if not items:
        return {}
    kinds = non_claim_passages(answer)
    texts = [_evidence_text(item) for item in items]
    bound: dict[str, list[str]] = {}
    for passage in dict.fromkeys(_answer_passages(answer)):
        kind = kinds.get(passage)
        if kind is not None and kind != KIND_CITATION:
            continue
        ids = _located(passage, items, citation=kind == KIND_CITATION)
        if kind is None:
            ids.extend(_featured(passage, items, texts))
        if ids:
            bound[passage] = list(dict.fromkeys(ids))
    return bound


def _table_cells(line: str) -> list[str] | None:
    """`|` で始まる行（文書の表の行。終わりで切れた行を含む）のセル。表の行でなければ None。"""
    row = line.strip()
    if not row.startswith("|"):
        return None
    cells = [cell.strip() for cell in _CELL_SEPARATOR.split(row[1:])]
    return (cells if cells[-1] else cells[:-1]) or None


def _table_quotes(rows: list[list[str]]) -> list[tuple[str, str]]:
    """表のデータの行ごとの（照合に使う行の文, 引用）。引用は見出しの行と組にする（#7682）。

    画面が表として描けるよう、改行と区切りの行を付けた Markdown の表にする。長いときは行を切らずに
    セルを縮める。区切りの行の無い表は、画面と同じく先頭の行を見出しとして扱う。データの行が無ければ空。
    """
    separated = len(rows) > 1 and all(_TABLE_RULE.fullmatch(cell) for cell in rows[1])
    limit = max(_MIN_QUOTE_CELL_CHARACTERS, REFERENCE_QUOTE_CHARACTERS // max(map(len, rows)))

    def line(cells: list[str]) -> str:
        shown = (cell if len(cell) <= limit else cell[:limit].rstrip() + "…" for cell in cells)
        return "| " + " | ".join(shown) + " |"

    header = f"{line(rows[0])}\n{line(['---'] * len(rows[0]))}"
    return [
        (" ".join(cells), f"{header}\n{line(cells)}")
        for cells in rows[2 if separated else 1 :]
        if any(cells)
    ]


def _quote_candidates(excerpt: str) -> list[tuple[str, str]]:
    """抜粋の引用の候補（照合に使う文, 引用）。文は 1 文ずつ、表はデータの行ごと。

    見出しの行だけの引用は値が無く読めないので、表の見出しの行は候補にしない（#7682）。Markdown の
    見出しの行と、見出しかデータか決まらない 1 行だけの表は、ほかに候補が無いときだけ使う。どれも
    行の形だけで見分ける。
    """
    found: list[tuple[str, str]] = []
    headings: list[tuple[str, str]] = []
    for is_table, group in itertools.groupby(
        excerpt.split("\n"), key=lambda line: _table_cells(line) is not None
    ):
        lines = list(group)
        if is_table:
            rows = [_table_cells(line) or [] for line in lines]
            found.extend(_table_quotes(rows))
            if len(rows) == 1 and (row := " ".join(filter(None, rows[0]))):
                headings.append((row, row))
            continue
        for line in lines:
            target = headings if _MARKDOWN_HEADING.match(line) else found
            sentences = (" ".join(part.split()) for part in _SENTENCE_END.split(line))
            target.extend((sentence, sentence) for sentence in sentences if sentence)
    return found or headings


def _reference_quote(item: Mapping[str, Any], passages: Sequence[str]) -> str:
    """「参考情報」に出す根拠の原文（抜粋の中で、結び付けた段落と最も多くの特徴が当たる文）。

    当たる文が無ければ抜粋の先頭の候補（`_quote_candidates`）。文が `REFERENCE_QUOTE_CHARACTERS` を
    超えたら縮めて「…」を付ける。原文の文字は変えない（表の抜粋の HTML の印だけを除き、空白を
    つめる）。表の行は見出しの行と組にした Markdown の表で返す。引用にできる行が無ければ空の文字列。
    """
    candidates = _quote_candidates(_TAG.sub(" ", str(item.get("excerpt") or "")))
    if not candidates:
        return ""
    features = [answer_features(passage) for passage in passages]
    best, score = candidates[0][1], 0
    for text, quote in candidates:
        evidence = EvidenceText()
        evidence.add(text, [])
        found = sum(len(matched_features(feature, evidence)) for feature in features)
        if found > score:
            best, score = quote, found
    if "\n" not in best and len(best) > REFERENCE_QUOTE_CHARACTERS:
        return best[:REFERENCE_QUOTE_CHARACTERS].rstrip() + "…"
    return best


def _references(
    passed: Sequence[Mapping[str, Any]], passages: Sequence[JsonObject]
) -> list[JsonObject]:
    """「参考情報」の根拠（根拠ごとの原文。回答の段落に結び付いた順）。"""
    by_chunk = {str(item["chunk_id"]): item for item in passed}
    used: dict[str, list[str]] = {}
    for passage in passages:
        for chunk_id in passage["chunk_ids"]:
            used.setdefault(chunk_id, []).append(passage["text"])
    references: list[JsonObject] = []
    for chunk_id, texts in used.items():
        item = by_chunk.get(chunk_id)
        quote = _reference_quote(item, texts) if item is not None else ""
        if quote:
            references.append({"quote": quote, "chunk_ids": [chunk_id]})
    return references


def answer_evidence(steps: Sequence[RunStep], answer: str) -> JsonObject:
    """成果物「回答の根拠」の内容。

    - `items`・`passed`・`cited`: AI に渡した根拠と、回答で引用した根拠の数。
    - `markers`: 回答の中の根拠の ID の印と引き当てた根拠（画面は印を文字で出さず、根拠の
      行にする）。
    - `passages`: 段落ごとの根拠（画面は段落の下に「根拠：文書 p.N」を出す）。
    - `references`: 「参考情報」の根拠（根拠の原文 `quote` と chunk）。
    - `citation_lines`: 根拠に結び付いた出典の行（画面は「参考情報」の根拠の行で示し、平文の行を
      重ねて出さない）。
    """
    passed = selected_answer_evidence(steps, answer)
    chunk_ids = [str(item["chunk_id"]) for item in passed]
    markers = _markers(answer, chunk_ids)
    text_bound = _text_bound(answer, passed)
    passages = _passages(answer, chunk_ids, markers, text_bound)
    cited = cited_chunk_ids(answer, chunk_ids) | {
        chunk_id for ids in text_bound.values() for chunk_id in ids
    }
    items: list[JsonObject] = []
    for item in passed:
        view: JsonObject = {key: item.get(key) for key in _COPIED_FIELDS if key in item}
        section = item.get("section")
        if isinstance(section, Mapping) and isinstance(section.get("title"), str):
            view["section_title"] = section["title"]
        used = item["chunk_id"] in cited
        view["cited"] = used
        view["answer_use"] = "reference" if used else None
        items.append(view)
    for item in attachment_evidence(steps)[: max(MAX_ANSWER_EVIDENCE - len(items), 0)]:
        view = {key: item.get(key) for key in _COPIED_FIELDS if key in item}
        section = item.get("section")
        if isinstance(section, Mapping) and isinstance(section.get("title"), str):
            view["section_title"] = section["title"]
        if isinstance(item.get("image_reading"), Mapping):
            # 画像を読んだ由来（モデルへ届いた画像か、読んだ Vision モデルと観点。#2652）。
            view["image_reading"] = dict(item["image_reading"])
        view["cited"] = _attachment_cited(answer, str(item.get("file_name") or ""))
        view["answer_use"] = None
        items.append(view)
    for item in approved_faq_evidence(steps)[: max(MAX_ANSWER_EVIDENCE - len(items), 0)]:
        view = {key: item.get(key) for key in _COPIED_FIELDS if key in item}
        view["section_title"] = item.get("section", {}).get("title")
        view["cited"] = True
        view["answer_use"] = None
        items.append(view)
    content: JsonObject = {
        "items": items,
        "passed": len(items),
        "cited": sum(1 for item in items if item["cited"]),
        "markers": markers,
        "passages": passages,
        "references": [],
        "citation_lines": [],
    }
    content["references"] = _references(passed, passages)
    kinds = non_claim_passages(answer)
    content["citation_lines"] = [
        passage["text"] for passage in passages if kinds.get(passage["text"]) == KIND_CITATION
    ]
    return content


def rag_answer_evidence(steps: Sequence[RunStep]) -> JsonObject:
    """RAG の回答をそのまま最終の回答にした Run の「回答の根拠」（#5342）。

    根拠は最後の RAG の回答のツールが返した `evidence`（AI に渡した資料の箇所）で、回答で引用した
    根拠は RAG が付けた `used_in_answer`（回答での使われ方は RAG の `answer_use`）。回答の文から
    根拠の印・段落を照合しない（RAG の回答の引用は RAG が決める）。本文の根拠の行と根拠の組も、
    RAG が返した `citation_lines` を写す（#7758。`unresolved_chunk_ids` は位置が確定していない
    候補。`chunk_ids` が無いのは、根拠が保存したものに無い行）。`answer_format`（RAG の回答の書式の
    語）は、画面が RAG 検索と同じ部品で描く印にもなる。利用者が選んだ登録済みQ&Aの回答なら、その
    Q&A を回答で引用した根拠にする。
    """
    last: tuple[str, Mapping[str, Any]] | None = None
    for step in steps:
        call, result = step.tool_call, step.tool_result
        if call is None or result is None or not result.success or step.status != "completed":
            continue
        tool = mcp_base_tool_name(call.name)
        if tool in RAG_ANSWER_TOOLS and isinstance(result.output, Mapping):
            last = (tool, result.output)
    items: list[JsonObject] = []
    if last is not None:
        tool, output = last
        for item in evidence_items(tool, dict(output))[:MAX_ANSWER_EVIDENCE]:
            view: JsonObject = {key: item.get(key) for key in _COPIED_FIELDS if key in item}
            section = item.get("section")
            if isinstance(section, Mapping) and isinstance(section.get("title"), str):
                view["section_title"] = section["title"]
            used = item.get("used_in_answer") is True
            view["cited"] = used
            answer_use = item.get("answer_use")
            view["answer_use"] = answer_use if used and answer_use in _ANSWER_USES else None
            items.append(view)
    output = last[1] if last is not None else {}
    passages = _rag_citation_passages(output, {item["chunk_id"] for item in items})
    answer_format = output.get("answer_format")
    for item in approved_faq_evidence(steps)[: max(MAX_ANSWER_EVIDENCE - len(items), 0)]:
        view = {key: item.get(key) for key in _COPIED_FIELDS if key in item}
        view["section_title"] = item.get("section", {}).get("title")
        view["cited"] = True
        view["answer_use"] = None
        items.append(view)
    return {
        "items": items,
        "passed": len(items),
        "cited": sum(1 for item in items if item["cited"]),
        "markers": [],
        "passages": passages,
        "references": [],
        "citation_lines": list(dict.fromkeys(passage["text"] for passage in passages)),
        **({"answer_format": answer_format} if isinstance(answer_format, Mapping) else {}),
    }


def _rag_citation_passages(
    output: Mapping[str, Any], chunk_ids: Collection[str]
) -> list[JsonObject]:
    """RAG の回答の根拠の行（本文に出る順）と、その行が指す根拠のうち保存するもの。"""
    lines = output.get("citation_lines")
    passages: list[JsonObject] = []
    for line in lines if isinstance(lines, list) else []:
        text = line.get("text") if isinstance(line, Mapping) else None
        if not isinstance(text, str) or not text:
            continue
        targets, unresolved = (
            [item for item in value if item in chunk_ids] if isinstance(value, list) else []
            for value in (line.get("evidence_ids"), line.get("unresolved_evidence_ids"))
        )
        passages.append(
            {"text": text, "chunk_ids": targets, "unresolved_chunk_ids": unresolved}
            if targets
            else {"text": text}
        )
    return passages
