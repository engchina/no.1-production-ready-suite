"""質問に使う添付の文を選ぶ（RAG・NL2SQL の共通の処理。#7123）。

会話の添付を解析し、画像の頁と文書の中の画像を上限の数まで読み取る（`read_images`）。合計が
`MODEL_TEXT_TOKENS` までなら全文、超えたら質問に関係する箇所を同じ量まで選ぶ（rerank。使えなければ
文字の一致）。選んだ文は、モデルに渡す前に安全チェックで確かめ、問題のある添付だけを外して選び直す。
使わなかった・一部だけ使ったことは `notices` に残す。

製品は結果をその製品の形（RAG の根拠・NL2SQL の表と参考の文）にするだけにする。Agent はモデルが
ツールで読む（`tools.ChatAttachmentToolset`）。
"""

from __future__ import annotations

import asyncio
import logging
import re
import unicodedata
from collections.abc import Awaitable, Callable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from dataclasses import dataclass
from typing import Final

from anyio import to_thread
from pr_backend_core.token_estimate import estimate_input_tokens

from .limits import MODEL_TEXT_TOKENS
from .models import (
    NOTICE_PARTIAL,
    NOTICE_TABLE_NOT_USED,
    TABULAR_KINDS,
    AttachmentNotice,
    ChatAttachmentRecord,
    ParsedAttachment,
    ParsedSheet,
    SourceLocation,
)
from .tools import ChatAttachmentToolError, ChatAttachmentToolset, text_values

logger = logging.getLogger(__name__)

# 1 つの箇所にする節の文字数と、表の行の数・文字数（長いセルの表も、選べる大きさに分ける）。
UNIT_CHARACTERS: Final = 1_500
ROWS_PER_UNIT: Final = 20
ROW_UNIT_CHARACTERS: Final = 6_000
# rerank に渡す箇所の数（多い添付は文字の一致の多い順に絞ってから渡す）。
RERANK_CANDIDATES: Final = 1_000
# 表として使うときに、モデルに見せる先頭の行の数。
TABLE_SAMPLE_ROWS: Final = 3

# rerank（質問, 候補の文, 上位の数）→ [(候補の位置, 値)]。
RerankFunction = Callable[[str, list[str], int], Awaitable[list[tuple[int, float]]]]
# 続けた失敗を製品の診断に残す関数（処理の種類, 例外）。
ReportDegraded = Callable[[str, BaseException], None]


@dataclass(frozen=True)
class AttachmentUnit:
    """添付の 1 箇所（節の一部・表の行のまとまり）。"""

    record: ChatAttachmentRecord
    unit_id: str
    text: str
    section_title: str | None = None
    page: int | None = None
    sheet_name: str | None = None
    row_start: int | None = None
    row_end: int | None = None
    # Excel の元のセルの範囲（出典の表示に使う。CSV は None）。
    cell_range: str | None = None

    def shown(self) -> list[str]:
        """モデルに渡り得る文（安全チェックの対象。見出し・シート名は出典の表示に使う）。"""
        return [value for value in (self.section_title, self.sheet_name, self.text) if value]


@dataclass(frozen=True)
class AttachmentReading:
    # 選んだ箇所（添付の中の順）と、質問との関連の値。
    units: tuple[tuple[AttachmentUnit, float], ...] = ()
    # 表として使うシートと、添付の中の番号（1 始まり。`as_tables` のとき。全部の行を持つ）。
    sheets: tuple[tuple[ChatAttachmentRecord, int, ParsedSheet], ...] = ()
    notices: tuple[AttachmentNotice, ...] = ()


def run_coroutine[T](factory: Callable[[], Awaitable[T]]) -> T:
    """同期の処理から coroutine を実行する（event loop の thread なら別の thread で）。"""

    async def run() -> T:
        return await factory()

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(run())
    with ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(copy_context().run, asyncio.run, run()).result()


def _split(text: str, size: int) -> list[str]:
    """段落の区切りで `size` 文字ほどに分ける（長い段落は途中で切る）。"""
    pieces: list[str] = []
    current = ""
    for paragraph in re.split(r"\n{2,}", text):
        while len(paragraph) > size:
            if current:
                pieces.append(current)
                current = ""
            pieces.append(paragraph[:size])
            paragraph = paragraph[size:]
        if current and len(current) + len(paragraph) + 2 > size:
            pieces.append(current)
            current = ""
        current = f"{current}\n\n{paragraph}" if current else paragraph
    if current.strip():
        pieces.append(current)
    return pieces


def _row_groups(sheet: ParsedSheet) -> Iterator[tuple[int, int, str]]:
    """表の行を、行の数と文字数の上限でまとめる（最初の行の番号, 最後の行の番号, 文）。"""
    start = 1
    lines: list[str] = []
    size = 0
    for number, row in enumerate(sheet.rows, start=1):
        line = f"行 {number}: " + " / ".join(
            f"{column}: {value}"
            for column, value in zip(sheet.columns, row, strict=False)
            if value is not None
        )
        if lines and (len(lines) >= ROWS_PER_UNIT or size + len(line) > ROW_UNIT_CHARACTERS):
            yield start, number - 1, "\n".join(lines)
            lines, size, start = [], 0, number
        # 1 行だけで上限を超える行は、同じ行の番号のまま分ける。
        while len(line) > ROW_UNIT_CHARACTERS:
            yield number, number, line[:ROW_UNIT_CHARACTERS]
            line = f"行 {number}（続き）: {line[ROW_UNIT_CHARACTERS:]}"
        lines.append(line)
        size += len(line)
    if lines:
        yield start, len(sheet.rows), "\n".join(lines)


def _cell_bounds(locations: Sequence[SourceLocation]) -> tuple[int, int, str] | None:
    """全部の行（帳票は項目）を囲む、元のシートの最初の行・最後の行・セルの範囲。"""
    if not locations:
        return None
    from openpyxl.utils.cell import coordinate_to_tuple, get_column_letter

    corners = [
        coordinate_to_tuple(corner)
        for location in locations
        for corner in location.cell_range.split(":")
    ]
    rows, columns = [row for row, _ in corners], [column for _, column in corners]
    top, bottom = min(rows), max(rows)
    left, right = get_column_letter(min(columns)), get_column_letter(max(columns))
    return top, bottom, f"{left}{top}:{right}{bottom}"


def attachment_units(
    record: ChatAttachmentRecord, content: ParsedAttachment, *, with_sheets: bool = True
) -> list[AttachmentUnit]:
    """1 つの添付を箇所に分ける（節は `UNIT_CHARACTERS`、表は `_row_groups`）。"""
    units = [
        AttachmentUnit(
            record=record,
            unit_id=f"{section.section_id}.{index}",
            text=piece,
            section_title=section.title,
            page=section.page,
        )
        for section in content.sections
        for index, piece in enumerate(_split(section.text, UNIT_CHARACTERS), start=1)
    ]
    for sheet_index, sheet in enumerate(content.sheets if with_sheets else (), start=1):
        # 表の全部を渡したかを、読む側が確かめられるようにする（途中で切れた表の全体の数は不明）。
        total = "" if sheet.truncated else f"全 {len(sheet.rows)} 行のうち "
        for index, (start, end, text) in enumerate(_row_groups(sheet), start=1):
            # Excel は元のシートの行とセルの範囲で示す（文の中の「行 N」は、表の中の番号）。
            located = _cell_bounds((sheet.locations or [])[start - 1 : end])
            units.append(
                AttachmentUnit(
                    record=record,
                    unit_id=f"t{sheet_index}.{index}",
                    text=f"シート「{sheet.sheet}」（{total}{start}〜{end} 行目）\n{text}",
                    sheet_name=sheet.sheet,
                    row_start=located[0] if located else start,
                    row_end=located[1] if located else end,
                    cell_range=located[2] if located else None,
                )
            )
    return units


def _bigrams(text: str) -> set[str]:
    normalized = re.sub(r"\s+", "", unicodedata.normalize("NFKC", text).casefold())
    return {normalized[index : index + 2] for index in range(max(len(normalized) - 1, 0))}


def _lexical_scores(question: str, units: Sequence[AttachmentUnit]) -> list[float]:
    """文字の 2-gram の重なり（rerank が使えないときの並べ方）。"""
    wanted = _bigrams(question)
    if not wanted:
        return [0.0 for _ in units]
    return [len(wanted & _bigrams(unit.text)) / len(wanted) for unit in units]


async def _relevance(
    question: str,
    units: Sequence[AttachmentUnit],
    rerank: RerankFunction | None,
    report_degraded: ReportDegraded,
) -> list[float]:
    """箇所ごとの質問との関連の値（`units` と同じ並び）。"""
    lexical = await to_thread.run_sync(_lexical_scores, question, units)
    if rerank is None:
        return lexical
    order = sorted(range(len(units)), key=lambda index: (-lexical[index], index))
    candidates = order[:RERANK_CANDIDATES]
    try:
        ranked = await rerank(
            question, [units[index].text for index in candidates], len(candidates)
        )
    except Exception as exc:  # rerank の失敗は文字の一致で続ける
        logger.warning("chat_attachments_rerank_failed", extra={"error_type": type(exc).__name__})
        report_degraded("chat_attachment_rerank", exc)
        return lexical
    # rerank に渡さなかった箇所は、渡した箇所より後ろにする。
    scores = [-1.0] * len(units)
    for position, score in ranked:
        scores[candidates[position]] = float(score)
    return scores


def _fit(
    units: Sequence[AttachmentUnit],
    scores: Sequence[float],
    tokens: Sequence[int],
    indexes: Sequence[int],
    max_tokens: int,
) -> list[int]:
    """関連の高い順に、合計が `max_tokens` に収まるだけ選ぶ（結果は添付の中の順）。"""
    chosen: list[int] = []
    total = 0
    for index in sorted(indexes, key=lambda item: (-scores[item], item)):
        if total + tokens[index] <= max_tokens:
            chosen.append(index)
            total += tokens[index]
    return sorted(chosen)


def _load(
    toolset: ChatAttachmentToolset, attachment_id: str, report_degraded: ReportDegraded
) -> ParsedAttachment | None:
    try:
        return toolset.parsed(attachment_id)
    except ChatAttachmentToolError as exc:
        # 読めない理由は `toolset.notices` に残る。
        report_degraded("chat_attachments", exc)
        return None


async def read_attachments(
    toolset: ChatAttachmentToolset,
    question: str,
    *,
    rerank: RerankFunction | None = None,
    as_tables: bool = False,
    wanted: Callable[[str], bool] = lambda _attachment_id: True,
    report_degraded: ReportDegraded = lambda _kind, _exc: None,
    max_tokens: int = MODEL_TEXT_TOKENS,
    read_images: bool = True,
) -> AttachmentReading:
    """会話の添付から、質問に使う文（と表）を選ぶ。

    `as_tables` は Excel・CSV のシートを文にせず、表のまま返す（NL2SQL の照合・集計）。途中で切れた
    表は誤った集計になるので使わない。呼び出しの取消しでは、解析の途中でも止める。
    `read_images=False` は、同じ質問で先に読み取りを済ませた呼び出し（1 回の質問の上限を二重に
    使わない）。
    """
    records = [record for record in toolset.records if wanted(record.attachment_id)]
    if not records:
        return AttachmentReading()

    def load_all() -> list[ParsedAttachment | None]:
        # 実行の記録・利用量・ログの文脈を引き継ぐ（同じ context は同時に使えない）。
        with ThreadPoolExecutor(max_workers=len(records)) as pool:
            futures = [
                pool.submit(
                    copy_context().run, _load, toolset, record.attachment_id, report_degraded
                )
                for record in records
            ]
            contents = [future.result() for future in futures]
        ready = [
            record.attachment_id
            for record, content in zip(records, contents, strict=True)
            if content is not None
        ]
        toolset.read_images(ready, read=read_images)
        return [
            toolset.parsed(record.attachment_id) if content is not None else None
            for record, content in zip(records, contents, strict=True)
        ]

    try:
        contents = await to_thread.run_sync(load_all, abandon_on_cancel=True)
    except BaseException:
        toolset.stop()
        raise

    units: list[AttachmentUnit] = []
    sheets: list[tuple[ChatAttachmentRecord, int, ParsedSheet]] = []

    def arrange() -> list[int]:
        for record, content in zip(records, contents, strict=True):
            if content is None:
                continue
            tables = as_tables and record.kind in TABULAR_KINDS
            units.extend(attachment_units(record, content, with_sheets=not tables))
            for number, sheet in enumerate(content.sheets if tables else (), start=1):
                if sheet.truncated:
                    toolset.notify(record, NOTICE_TABLE_NOT_USED)
                else:
                    sheets.append((record, number, sheet))
        return [estimate_input_tokens(unit.text) for unit in units]

    # 大きい表では数秒かかるので、event loop の外で行う。
    tokens = await to_thread.run_sync(arrange)
    scores: list[float] | None = None
    while True:
        usable = [
            index
            for index, unit in enumerate(units)
            if not toolset.is_blocked(unit.record.attachment_id)
        ]
        if sum(tokens[index] for index in usable) <= max_tokens:
            chosen = usable
        else:
            if scores is None:
                scores = await _relevance(question, units, rerank, report_degraded)
            chosen = _fit(units, scores, tokens, usable, max_tokens)
        sheets = [item for item in sheets if not toolset.is_blocked(item[0].attachment_id)]
        texts: dict[str, list[str]] = {}
        for index in chosen:
            texts.setdefault(units[index].record.attachment_id, []).extend(units[index].shown())
        for record, _number, sheet in sheets:
            shown = [sheet.sheet, sheet.columns, sheet.rows[:TABLE_SAMPLE_ROWS]]
            texts.setdefault(record.attachment_id, []).append("\n".join(text_values(shown)))
        if not await to_thread.run_sync(toolset.screen, texts):
            break

    selected = set(chosen)
    for record in records:
        own = {i for i in usable if units[i].record.attachment_id == record.attachment_id}
        if own - selected:
            toolset.notify(record, NOTICE_PARTIAL)
    return AttachmentReading(
        units=tuple((units[index], scores[index] if scores else 1.0) for index in chosen),
        sheets=tuple(sheets),
        notices=tuple(toolset.notices),
    )
