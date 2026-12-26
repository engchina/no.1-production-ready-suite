"""既存の PDF の加工（結合・分割・回転・文字の透かし。#7198。D-7198）。

ツール `pdf_edit`（`pdf_edit_tool`）が使う。Run・DB には依らない。

- 外から来た PDF は、この process で開かない。子の process（`pdf_edit_worker`。標準ライブラリと
  `pypdf` だけ）に、作業のフォルダだけを渡して加工させる。メモリ・CPU・書けるファイルの大きさの
  上限を付け、時間切れ・Run の取消で止める。
- 透かしは、文字だけの 1 ページを LibreOffice で PDF にし（字体の埋め込みは `pdf_convert` と同じ）、
  子の process が重ねる。加工する PDF は LibreOffice に渡さない。
"""

from __future__ import annotations

import io
import json
import logging
import sys
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import docx
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Pt

from app.features.agent.docx_document import FONT_NAME
from app.features.agent.pdf_convert import conversion_slot, convert_to_pdf, run_process

logger = logging.getLogger(__name__)

EDIT_TIMEOUT_SECONDS = 60.0
# 1 回にできるページの数の合計（添付の PDF を読む上限と同じ桁）。
MAX_PAGES = 2_000
_MAX_MEMORY_BYTES = 2 * 1024**3
_WORKER = Path(__file__).with_name("pdf_edit_worker.py")
# 透かしの文字のページ（1 行に収める。大きさは重ねるときに決める）。
_WATERMARK_FONT_SIZE = 24
_WATERMARK_PAGE = (1500, 120)


class PdfEditError(Exception):
    """加工できない理由（`code` と、どのファイル・どの指定かの番号）。"""

    def __init__(self, code: str, detail: dict[str, Any] | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.detail = detail or {}


@dataclass(frozen=True, slots=True)
class EditedFile:
    # どの指定（`files` の番号）からできたか。
    number: int
    page_count: int
    data: bytes = field(repr=False)


@dataclass(frozen=True, slots=True)
class EditedPdf:
    files: list[EditedFile]
    # 電子署名のある元のファイルの番号。
    signed: list[int]


def _watermark_page(text: str) -> bytes:
    document = docx.Document()
    section = document.sections[0]
    section.page_width, section.page_height = (Pt(value) for value in _WATERMARK_PAGE)
    section.left_margin = section.right_margin = Pt(0)
    section.top_margin = section.bottom_margin = Pt(20)
    paragraph = document.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run(text)
    run.font.size = Pt(_WATERMARK_FONT_SIZE)
    run.font.name = FONT_NAME
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), FONT_NAME)
    buffer = io.BytesIO()
    document.save(buffer)
    return convert_to_pdf(buffer.getvalue(), ".docx").data


def edit_pdf(
    sources: Sequence[bytes],
    files: Sequence[dict[str, Any]],
    watermark: dict[str, Any] | None,
    *,
    max_file_bytes: int,
    max_total_bytes: int,
) -> EditedPdf:
    """`files` の指定のとおりに `sources` のページを並べた PDF を作る。

    `files` は `parts`（`source` の番号・`pages`・`rotate`）と `split_every`、`watermark` は
    `text` と `pages`。`pages` は 1 から数えた [最初, 最後] の並び（null は全部）。
    断る理由は `PdfEditError`。
    """
    stamp = _watermark_page(watermark["text"]) if watermark is not None else None
    with conversion_slot(), tempfile.TemporaryDirectory(prefix="agent-pdf-edit-") as name:
        folder = Path(name)
        for index, data in enumerate(sources):
            (folder / f"source-{index}.pdf").write_bytes(data)
        if stamp is not None:
            (folder / "watermark.pdf").write_bytes(stamp)
        spec = {
            "sources": len(sources),
            "files": list(files),
            "watermark": None if watermark is None else {"pages": watermark["pages"]},
            "max_pages": MAX_PAGES,
            "max_total_bytes": max_total_bytes,
            "max_file_bytes": max_file_bytes,
            "max_memory_bytes": _MAX_MEMORY_BYTES,
            "max_cpu_seconds": int(EDIT_TIMEOUT_SECONDS),
        }
        (folder / "spec.json").write_text(json.dumps(spec), encoding="utf-8")
        code = run_process(
            [sys.executable, "-I", str(_WORKER), str(folder)],
            cwd=folder,
            timeout_seconds=EDIT_TIMEOUT_SECONDS,
        )
        if code is None:
            raise PdfEditError("timeout")
        try:
            result = json.loads((folder / "result.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:  # 上限で止められた・異常終了した
            logger.warning("agent_pdf_edit_stopped", extra={"exit_code": code})
            raise PdfEditError("failed") from exc
        if error := result.get("error"):
            if error["code"] == "failed":
                logger.warning(
                    "agent_pdf_edit_failed", extra={"error_type": str(error.get("type"))}
                )
            raise PdfEditError(error["code"], error)
        return EditedPdf(
            files=[
                EditedFile(number, count, (folder / f"output-{index}.pdf").read_bytes())
                for index, (number, count) in enumerate(result["pages"])
            ],
            signed=result["signed"],
        )


__all__ = [
    "EDIT_TIMEOUT_SECONDS",
    "MAX_PAGES",
    "EditedFile",
    "EditedPdf",
    "PdfEditError",
    "edit_pdf",
]
