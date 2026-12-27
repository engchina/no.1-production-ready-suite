"""会話と回答の Word・Excel の出力（#7302）。

製品は、画面で本人に見えている中身（質問・回答・参照元・日時・モデル名・SQL）だけを
`ChatExport` にして渡す。権限・分岐・見せない根拠の判断は製品が済ませておき、ここでは書式だけを
決める。モデルは使わない。

- Word は本文の Markdown を Word の書式にする。Excel は 1 回答 1 行で、本文は Markdown の記号の
  まま残す（1 つのセルに表や入れ子の箇条書きの書式は付けられないため）。
- 図・グラフ・添付・作ったファイルは中身を入れず、名前だけを書く。
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO
from math import ceil
from typing import Any, Literal
from unicodedata import east_asian_width

from docx.document import Document as DocxDocument
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.oxml.numbering import CT_Num
from docx.oxml.table import CT_Tbl
from docx.shared import Mm, Pt, RGBColor
from docx.table import Table
from docx.text.paragraph import Paragraph
from fastapi import Response
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.properties import PageSetupProperties
from pr_backend_core.timezones import local_now

from ..docx_document import DOCX_MEDIA_TYPE, FONT_NAME, new_document
from ..file_names import attachment_disposition, file_name_with_extension
from .markdown import Block, Inline, parse_blocks, parse_inline

ChatExportFormat = Literal["docx", "xlsx"]

XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DEFAULT_TITLE = "会話"
# 本文と案内を見分ける印。
WARNING_PREFIX = "注意: "
CODE_FONT_NAME = "Consolas"
# Excel の 1 セルの文字数の上限（UTF-16 の単位で数える）と、切ったことを示す文。
EXCEL_CELL_MAX_CHARS = 32_767
EXCEL_TRUNCATED = (
    "\n…（1 つのセルに入る文字数を超えたため、ここまでです。全文は Word で保存できます。）"
)
# XML に入れられない文字（改行・タブは残す）。
_INVALID_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_MUTED = RGBColor(0x59, 0x59, 0x59)
_LINK = RGBColor(0x05, 0x63, 0xC1)
_HEADER_FILL = "D9D9D9"
# Excel の行の高さの上限と、本文の 1 行の高さ（ポイント）。
_ROW_MAX_HEIGHT_PT = 409
_LINE_HEIGHT_PT = 18.75
# Word の既定のひな型の箇条書きの書式は 3 段まで。
_MAX_LIST_DEPTH = 3
# 質問・回答（見出し 2）の下に、本文の見出しを置く段。
_BODY_HEADING_LEVEL = 3


@dataclass(frozen=True, slots=True)
class ExportSource:
    """参照元 1 件（抜粋は入れない）。"""

    name: str
    # 章・頁・シートなど。
    location: str = ""
    # 本文の引用の番号（「[1]」）。本文に番号が無ければ空。
    mark: str = ""
    # 「個人用の資料」など、画面が名前に付ける印。
    badge: str = ""


@dataclass(frozen=True, slots=True)
class ExportAnswer:
    """回答 1 件。`note` は、失敗・停止など画面が本文と別に出す状態の文。"""

    text: str = ""
    note: str = ""
    model: str = ""
    created_at: datetime | None = None
    sql: Sequence[str] = ()
    sources: Sequence[ExportSource] = ()
    # 今の権限では見られない根拠の数（名前・場所は渡さない。画面と同じく数だけを書く）。
    withheld_sources: int = 0
    files: Sequence[str] = ()
    # 画面が回答の下に出す案内（安全チェック・使わなかった添付など。画面と同じ文）。
    warnings: Sequence[str] = ()
    # 回答の注意書き（システム設定の文）。
    notice: str = ""
    # 本文のうち、記号が無くても見出しとして出す行。
    headings: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class ExportTurn:
    """1 往復。回答が 2 件以上なのは、同じ質問に複数のモデルが答えたとき。"""

    question: str
    asked_at: datetime | None = None
    attachments: Sequence[str] = ()
    # 回答前に確認した内容（確認の質問, 答え）。
    confirmations: Sequence[tuple[str, str]] = ()
    answers: Sequence[ExportAnswer] = ()


@dataclass(frozen=True, slots=True)
class ChatExport:
    title: str
    turns: Sequence[ExportTurn]
    # 1 つの回答だけを書き出す（ファイル名と見出しを会話全体と分ける）。
    single_answer: bool = False


def chat_export_response(
    export: ChatExport, export_format: ChatExportFormat, settings: object
) -> Response:
    """会話を Word か Excel にした、ダウンロードの応答（日時はシステムの時間帯）。"""
    title = " ".join(_clean(export.title).split()) or DEFAULT_TITLE
    if export_format == "docx":
        content, media_type = _docx(title, export, settings), DOCX_MEDIA_TYPE
    else:
        content, media_type = _xlsx(title, export, settings), XLSX_MEDIA_TYPE
    # 長い会話の名前で「_回答」が切れて、会話全体と同じ名前にならないようにする。
    suffix = "_回答" if export.single_answer else ""
    file_name = file_name_with_extension(title, f"{suffix}.{export_format}", default=DEFAULT_TITLE)
    return Response(
        content=content,
        media_type=media_type,
        headers={
            "Content-Disposition": attachment_disposition(file_name),
            "Cache-Control": "no-store",
        },
    )


def _clean(text: str) -> str:
    return _INVALID_XML.sub("", text.replace("\r\n", "\n").replace("\r", "\n"))


def _question_text(turn: ExportTurn) -> str:
    """質問の文と、回答前に確認した内容。"""
    if not turn.confirmations:
        return turn.question
    answers = "\n".join(f"・{prompt}: {answer}" for prompt, answer in turn.confirmations)
    return f"{turn.question}\n\n回答前に確認した内容\n{answers}"


def _source_lines(answer: ExportAnswer) -> list[str]:
    """参照元の行。同じ文書・同じ場所は 1 件にまとめる。"""
    withheld = [f"権限の無い根拠 {answer.withheld_sources} 件"] if answer.withheld_sources else []
    marks: dict[tuple[str, str, str], list[str]] = {}
    for source in answer.sources:
        found = marks.setdefault((source.name, source.badge, source.location), [])
        if source.mark and source.mark not in found:
            found.append(source.mark)
    return [
        _clean(
            " ".join(
                part
                for part in ("".join(found), f"{name}（{badge}）" if badge else name, location)
                if part
            )
        )
        for (name, badge, location), found in marks.items()
    ] + withheld


# --- Word ---


def _docx(title: str, export: ChatExport, settings: object) -> bytes:
    word = new_document(title)
    section = word.sections[0]
    section.page_width, section.page_height = Mm(210), Mm(297)
    section.left_margin = section.right_margin = Mm(20)
    section.top_margin = section.bottom_margin = Mm(20)
    document = _DocxFile(word)
    if not export.turns:
        document.add_paragraph("この会話には、まだ質問がありません。")
    for number, turn in enumerate(export.turns, start=1):
        document.add_heading("質問" if export.single_answer else f"質問 {number}", level=1)
        _meta(document, [("日時", _local(turn.asked_at, settings))])
        document.add_paragraph(_clean(_question_text(turn)))
        _meta(document, [("添付", "、".join(turn.attachments))], keep_with_next=False)
        for answer in turn.answers:
            document.add_heading("回答", level=2)
            _write_answer(document, answer, settings)
    buffer = BytesIO()
    word.save(buffer)
    return buffer.getvalue()


class _DocxFile:
    """段落と表を文書の末尾に足す。

    python-docx の `Document.add_*` は、1 つ足すたびに全部のスタイルと文書全体を探し直すので、長い
    会話では時間が長さの 2 乗になる。ここでは足す位置とスタイルの ID を 1 回だけ調べる。
    """

    def __init__(self, document: DocxDocument) -> None:
        section = document.sections[0]
        self._parent = document._body
        # 本文の最後の要素（用紙の設定）。この前に足す。
        self._end: Any = section._sectPr
        self._width = Mm(170)
        self._styles = document.styles
        self._style_ids = {style.name: style.style_id for style in document.styles}
        self._numbering: Any = document.part.numbering_part.element
        self._next_number = 1 + max(map(int, self._numbering.xpath("./w:num/@w:numId")), default=0)
        self._numberings: dict[str, int] = {}

    def add_paragraph(self, text: str = "", style: str | None = None) -> Paragraph:
        element: Any = OxmlElement("w:p")
        self._end.addprevious(element)
        if style:
            element.style = self._style_ids[style]
        paragraph = Paragraph(element, self._parent)
        if text:
            paragraph.add_run(text)
        return paragraph

    def add_heading(self, text: str = "", *, level: int) -> Paragraph:
        return self.add_paragraph(text, f"Heading {level}")

    def add_table(self, rows: int, cols: int) -> Table:
        """罫線のある表。直後の段落とくっつかないように、後ろに空の段落を置く。"""
        element: Any = CT_Tbl.new_tbl(rows, cols, self._width)
        element.tblStyle_val = self._style_ids["Table Grid"]
        self._end.addprevious(element)
        self.add_paragraph()
        return Table(element, self._parent)

    def restarted_numbering(self, style: str, start: int) -> int:
        """`start` から数え直す番号（既定の書式のままでは、前の番号付きの箇条書きから続く）。"""
        if style not in self._numberings:
            base = self._styles[style].element.pPr.numPr.numId.val
            definition = self._numbering.num_having_numId(base)
            self._numberings[style] = definition.abstractNumId.val
        # python-docx の型の情報に無い要素を足す。
        number_class: Any = CT_Num
        number = number_class.new(self._next_number, self._numberings[style])
        self._numbering._insert_num(number)
        number.add_lvlOverride(ilvl=0).add_startOverride(start)
        self._next_number += 1
        return int(number.numId)


def _local(value: datetime | None, settings: object) -> str:
    return f"{local_now(settings, now=value):%Y-%m-%d %H:%M:%S}" if value else ""


def _meta(
    document: _DocxFile, details: Sequence[tuple[str, str]], *, keep_with_next: bool = True
) -> None:
    """日時・モデルなどの小さい行（値の無い項目は書かない）。既定で、次の本文と頁を分けない。"""
    text = "　".join(f"{label}: {_clean(value)}" for label, value in details if value)
    if text:
        paragraph = document.add_paragraph()
        paragraph.paragraph_format.keep_with_next = keep_with_next
        run = paragraph.add_run(text)
        run.font.size = Pt(9)
        run.font.color.rgb = _MUTED


def _write_answer(document: _DocxFile, answer: ExportAnswer, settings: object) -> None:
    _meta(document, [("日時", _local(answer.created_at, settings)), ("モデル", answer.model)])
    if answer.note:
        document.add_paragraph().add_run(_clean(answer.note)).italic = True
    blocks = parse_blocks(_clean(answer.text), answer.headings)
    _DocxBody(document, blocks).write(blocks)
    for warning in answer.warnings:
        document.add_paragraph(_clean(WARNING_PREFIX + warning))
    if answer.notice:
        document.add_paragraph(_clean(answer.notice))
    if answer.sql:
        document.add_heading("SQL", level=_BODY_HEADING_LEVEL)
        for sql in answer.sql:
            _code(document, _clean(sql))
    sources = _source_lines(answer)
    if sources:
        document.add_heading("参照元", level=_BODY_HEADING_LEVEL)
        for line in sources:
            document.add_paragraph(line, style="List Bullet")
    if answer.files:
        document.add_heading("作成したファイル", level=_BODY_HEADING_LEVEL)
        for name in answer.files:
            document.add_paragraph(_clean(name), style="List Bullet")


def _code(document: _DocxFile, text: str) -> None:
    """コード・SQL の枠（質問テンプレートの本文と同じ 1 マスの表）。"""
    run = document.add_table(1, 1).cell(0, 0).paragraphs[0].add_run(text)
    run.font.name = CODE_FONT_NAME
    run.font.size = Pt(9.5)


class _DocxBody:
    """本文のブロックを Word の段落・表にする。"""

    def __init__(self, document: _DocxFile, blocks: Sequence[Block]) -> None:
        self._document = document
        # 本文の一番上の見出しを「回答」の 1 つ下の段にそろえる。
        levels = [block.level for block in blocks if block.kind == "heading"]
        self._shift = _BODY_HEADING_LEVEL - min(levels, default=_BODY_HEADING_LEVEL)

    def write(self, blocks: Sequence[Block], *, depth: int = 0, quoted: bool = False) -> None:
        """`depth` は箇条書きの中の段（0 は箇条書きの外）。"""
        for block in blocks:
            match block.kind:
                case "heading":
                    heading = self._document.add_heading(
                        level=min(9, max(_BODY_HEADING_LEVEL, block.level + self._shift))
                    )
                    _write_inline(heading, block.text)
                case "paragraph":
                    style = (
                        "Quote" if quoted else f"List Continue{_suffix(depth)}" if depth else None
                    )
                    _write_inline(self._document.add_paragraph(style=style), "\n".join(block.lines))
                case "list":
                    self._write_list(block, depth + 1)
                case "code":
                    _code(self._document, block.text)
                case "quote":
                    self.write(block.blocks, depth=depth, quoted=True)
                case "table":
                    self._write_table(block)
                case "rule":
                    _bottom_border(self._document.add_paragraph())

    def _write_list(self, block: Block, depth: int) -> None:
        kind = "List Number" if block.ordered else "List Bullet"
        style = f"{kind}{_suffix(depth)}"
        number_id = (
            self._document.restarted_numbering(style, block.start) if block.ordered else None
        )
        for item in block.items:
            paragraph = self._document.add_paragraph(style=style)
            if number_id is not None:
                # python-docx の型の情報に無い要素を足す。
                properties: Any = paragraph._p.get_or_add_pPr()
                numbering = properties.get_or_add_numPr()
                numbering.get_or_add_ilvl().val = 0
                numbering.get_or_add_numId().val = number_id
            rest = item
            if item and item[0].kind == "paragraph":
                _write_inline(paragraph, "\n".join(item[0].lines))
                rest = item[1:]
            self.write(rest, depth=depth)

    def _write_table(self, block: Block) -> None:
        table = self._document.add_table(len(block.rows), len(block.rows[0]))
        for index, (row, values) in enumerate(zip(table.rows, block.rows, strict=True)):
            header = block.has_header and index == 0
            for cell, value in zip(row.cells, values, strict=True):
                _write_inline(cell.paragraphs[0], value, bold=header)
                if header:
                    shading = OxmlElement("w:shd")
                    shading.set(qn("w:val"), "clear")
                    shading.set(qn("w:fill"), _HEADER_FILL)
                    cell._tc.get_or_add_tcPr().append(shading)


def _suffix(depth: int) -> str:
    return "" if depth <= 1 else f" {min(depth, _MAX_LIST_DEPTH)}"


def _bottom_border(paragraph: Paragraph) -> None:
    borders = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for name, value in (("val", "single"), ("sz", "6"), ("space", "1"), ("color", "A6A6A6")):
        bottom.set(qn(f"w:{name}"), value)
    borders.append(bottom)
    properties: Any = paragraph._p.get_or_add_pPr()
    properties.append(borders)


def _write_inline(paragraph: Paragraph, text: str, *, bold: bool = False) -> None:
    for part in parse_inline(text, bold=bold):
        _write_run(paragraph, part)


def _write_run(paragraph: Paragraph, part: Inline) -> None:
    # 見出しの書式の太さを消さないよう、強調の無い所は指定しない。
    run = paragraph.add_run(part.text)
    run.bold = part.bold or None
    run.italic = part.italic or None
    if part.code:
        run.font.name = CODE_FONT_NAME
    if part.href:
        run.font.color.rgb = _LINK
        run.font.underline = True
        link: Any = OxmlElement("w:hyperlink")
        link.set(
            qn("r:id"),
            paragraph.part.relate_to(part.href, RELATIONSHIP_TYPE.HYPERLINK, is_external=True),
        )
        link.append(run._r)
        paragraph._p.append(link)


# --- Excel ---


def _xlsx(title: str, export: ChatExport, settings: object) -> bytes:
    """1 回答 1 行（同じ質問に複数のモデルが答えたときは、質問を繰り返す）。"""
    rows: list[list[object]] = [
        [
            number,
            _excel_time(turn.asked_at, settings),
            _question_text(turn),
            "\n".join(turn.attachments),
            _excel_time(answer.created_at, settings),
            answer.model,
            "\n\n".join(
                part
                for part in (
                    answer.note,
                    answer.text,
                    *(WARNING_PREFIX + warning for warning in answer.warnings),
                    answer.notice,
                )
                if part
            ),
            "\n\n".join(answer.sql),
            "\n".join(_source_lines(answer)),
            "\n".join(answer.files),
        ]
        for number, turn in enumerate(export.turns, start=1)
        for answer in (turn.answers or [ExportAnswer()])
    ]
    columns = [
        ("番号", 6, True),
        ("質問日時", 20, True),
        ("質問", 40, True),
        ("添付", 24, False),
        ("回答日時", 20, True),
        ("モデル", 18, True),
        ("回答", 80, True),
        ("SQL", 60, False),
        ("参照元", 40, False),
        ("作成したファイル", 24, False),
    ]
    # 製品・会話によって使わない列（SQL・添付など）は、すべて空なら出さない。
    used = [
        index
        for index, (_, _, always) in enumerate(columns)
        if always or any(row[index] for row in rows)
    ]
    workbook = Workbook()
    workbook.properties.title = title
    workbook.properties.creator = ""
    sheet = workbook.worksheets[0]
    sheet.title = DEFAULT_TITLE
    for column, index in enumerate(used, start=1):
        name, width, _ = columns[index]
        sheet.column_dimensions[get_column_letter(column)].width = width
        for row_number, value in enumerate([name, *(row[index] for row in rows)], start=1):
            cell = sheet.cell(row_number, column)
            _set_cell(cell, value)
            cell.font = Font(name=FONT_NAME, size=11, bold=row_number == 1)
            cell.alignment = Alignment(vertical="top", wrap_text=True)
            if row_number == 1:
                cell.fill = PatternFill("solid", fgColor=_HEADER_FILL)
    for row_number, row in enumerate(rows, start=2):
        # 高さを書かないと、開くソフトによって折り返した文が 1 行しか見えない。
        lines = max(_wrapped_lines(str(row[index] or ""), columns[index][1]) for index in used)
        sheet.row_dimensions[row_number].height = min(
            _ROW_MAX_HEIGHT_PT, lines * _LINE_HEIGHT_PT + 2
        )
    sheet.freeze_panes = "A2"
    # 印刷は横向きで、列を 1 頁の幅に収める。
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
    sheet.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    sheet.page_setup.fitToHeight = 0
    buffer = BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _wrapped_lines(text: str, width: int) -> int:
    """幅 `width`（半角の文字数）の列で折り返したときの、おおよその行数。"""
    # 折り返しは語や禁則で早まるので、列の幅より 1 割狭く見積もる。
    usable = width * 0.9
    return sum(
        max(1, ceil(sum(2 if east_asian_width(char) in "WFA" else 1 for char in line) / usable))
        for line in text.split("\n")
    )


def _excel_time(value: datetime | None, settings: object) -> datetime | None:
    # Excel の日時は時間帯を持てない（システムの時間帯の時刻をそのまま入れる）。
    return local_now(settings, now=value).replace(tzinfo=None, microsecond=0) if value else None


def _set_cell(cell: Any, value: object) -> None:
    """文字は必ず文字列のセルにする（`=` などで始まっても数式にしない）。"""
    if not isinstance(value, str):
        cell.value = value
        if isinstance(value, datetime):
            cell.number_format = "yyyy-mm-dd hh:mm:ss"
        return
    text = _excel_text(value)
    cell.value = text
    if text:
        cell.data_type = "s"
        # セルを編集して確定しても数式にならない印（Excel の先頭の `'` と同じ）。
        cell.quotePrefix = text.startswith(("=", "+", "-", "@", "\t"))


def _excel_text(value: str) -> str:
    text = _clean(value)
    if _utf16_length(text) <= EXCEL_CELL_MAX_CHARS:
        return text
    limit = EXCEL_CELL_MAX_CHARS - _utf16_length(EXCEL_TRUNCATED)
    head = text.encode("utf-16-le")[: limit * 2].decode("utf-16-le", errors="ignore")
    return head + EXCEL_TRUNCATED


def _utf16_length(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2
