"""添付のプレビュー（3 製品共通。#7123）。

送る前も後も、画面が添付の中身を開く。PDF は頁の画像、画像は原本、テキストは原本の文字、Word・
PowerPoint は読み取った文、Excel・CSV は読み取った表を返す。モデルは呼ばない。

PDF の頁は、解析と同じ時間とメモリの上限を付けた別の process で描く。Word・PowerPoint・Excel・CSV は
質問のときと同じ解析（`ensure_parsed`）の結果を使い、結果は質問でもそのまま使う。
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Final, Literal

from pydantic import BaseModel, Field

from .errors import ChatAttachmentError, attachment_not_found
from .isolation import (
    AttachmentReadStopped,
    ReadControl,
    page_sizes_isolated,
    render_page_isolated,
)
from .limits import MAX_PDF_PAGES, PARSE_TIMEOUT_SECONDS, VISUAL_TIMEOUT_SECONDS
from .models import CellValue, ChatAttachmentKind, ChatAttachmentRecord, ParsedAttachment
from .parsing import decode_text
from .service import AttachmentPrincipal, ChatAttachmentService

# 1 回に返す本文の文字数（共通の `DocumentPreview` の 1 頁）。
TEXT_PAGE_CHARACTERS: Final = 8_192
# 1 回の表示で待つ時間（秒）。空きを待つ時間を足し、解析そのものの時間切れ（失敗の回数に数え、理由を
# 出す）が先に来るようにする。
PREVIEW_WAIT_SECONDS: Final = PARSE_TIMEOUT_SECONDS + VISUAL_TIMEOUT_SECONDS

PreviewView = Literal["pages", "image", "text", "table"]
_VIEWS: Final[dict[ChatAttachmentKind, PreviewView]] = {
    "pdf": "pages",
    "image": "image",
    "text": "text",
    "word": "text",
    "powerpoint": "text",
    "excel": "table",
    "csv": "table",
}


class AttachmentPreviewPage(BaseModel):
    """PDF の頁の大きさ（pt）。"""

    page_number: int
    width: float
    height: float


class AttachmentPreviewTable(BaseModel):
    name: str
    columns: list[str]
    row_count: int


class AttachmentPreviewData(BaseModel):
    attachment_id: str
    file_name: str
    view: PreviewView
    # 原本ではなく、読み取った文・表か（Word・PowerPoint・Excel・CSV）。
    extracted: bool = False
    pages: list[AttachmentPreviewPage] = Field(default_factory=list)
    # 上限（`MAX_PDF_PAGES`）を超えて出していない頁があるか。
    pages_truncated: bool = False
    tables: list[AttachmentPreviewTable] = Field(default_factory=list)
    # 表のほかに読み取った文があるか（Excel の注記・手順など）。
    has_text: bool = False
    warnings: list[str] = Field(default_factory=list)


class AttachmentTextRange(BaseModel):
    """本文の一部（文字の位置は Unicode codepoint）。"""

    text: str
    offset: int
    total: int
    limit: int = TEXT_PAGE_CHARACTERS
    previous_offset: int | None = None
    next_offset: int | None = None


class AttachmentTableRows(BaseModel):
    rows: list[list[CellValue]]
    offset: int
    total: int


def _busy() -> ChatAttachmentError:
    return ChatAttachmentError(
        503,
        "添付ファイルを表示できませんでした。しばらくしてからもう一度お試しください。",
        code="CHAT_ATTACHMENT_PREVIEW_BUSY",
        retryable=True,
    )


class ChatAttachmentPreviewer:
    """見える添付だけの中身を返す（見えない・期限切れは 404）。"""

    def __init__(self, service: ChatAttachmentService) -> None:
        self._service = service

    def preview(self, principal: AttachmentPrincipal, attachment_id: str) -> AttachmentPreviewData:
        record = self._service.visible_record(principal, attachment_id)
        view = _VIEWS[record.kind]
        data = AttachmentPreviewData(
            attachment_id=attachment_id, file_name=record.file_name, view=view
        )
        if view == "pages":
            sizes = self._isolated(
                lambda control: page_sizes_isolated(
                    record.file_name, self._content(record), control
                )
            )
            data.pages = [
                AttachmentPreviewPage(page_number=number, width=width, height=height)
                for number, (width, height) in enumerate(sizes[:MAX_PDF_PAGES], start=1)
            ]
            data.pages_truncated = len(sizes) > MAX_PDF_PAGES
        elif record.kind not in ("image", "text"):
            parsed = self._parsed(record)
            data.extracted = True
            data.has_text = bool(parsed.sections)
            data.warnings = parsed.warnings
            data.tables = [
                AttachmentPreviewTable(
                    name=sheet.sheet, columns=sheet.columns, row_count=len(sheet.rows)
                )
                for sheet in parsed.sheets
            ]
        return data

    def image(self, principal: AttachmentPrincipal, attachment_id: str) -> tuple[bytes, str]:
        """画像の原本と MIME type（画像のほかは 404）。"""
        record = self._service.visible_record(principal, attachment_id)
        if record.kind != "image":
            raise attachment_not_found()
        return self._content(record), record.media_type

    def page(
        self, principal: AttachmentPrincipal, attachment_id: str, page_number: int, dpi: int
    ) -> bytes:
        """PDF の頁の画像（PNG）。"""
        record = self._service.visible_record(principal, attachment_id)
        if record.kind != "pdf" or page_number > MAX_PDF_PAGES:
            raise attachment_not_found()
        # ponytail: 頁ごとに原本を読んで process を起動する（約 1 秒）。遅ければ原本を短く持つ。
        return self._isolated(
            lambda control: render_page_isolated(
                record.file_name, self._content(record), page_number, dpi, control
            )
        )

    def text(
        self, principal: AttachmentPrincipal, attachment_id: str, offset: int
    ) -> AttachmentTextRange:
        record = self._service.visible_record(principal, attachment_id)
        if record.kind == "text":
            text = decode_text(self._content(record))
        elif _VIEWS[record.kind] in ("text", "table"):
            text = "\n\n".join(section.text for section in self._parsed(record).sections)
        else:
            raise attachment_not_found()
        start = min(offset, len(text))
        end = start + TEXT_PAGE_CHARACTERS
        return AttachmentTextRange(
            text=text[start:end],
            offset=start,
            total=len(text),
            previous_offset=max(0, start - TEXT_PAGE_CHARACTERS) if start else None,
            next_offset=end if end < len(text) else None,
        )

    def rows(
        self,
        principal: AttachmentPrincipal,
        attachment_id: str,
        *,
        table: int,
        offset: int,
        limit: int,
    ) -> AttachmentTableRows:
        record = self._service.visible_record(principal, attachment_id)
        sheets = self._parsed(record).sheets if _VIEWS[record.kind] == "table" else []
        if table >= len(sheets):
            raise attachment_not_found()
        rows = sheets[table].rows
        return AttachmentTableRows(
            rows=rows[offset : offset + limit], offset=offset, total=len(rows)
        )

    def _content(self, record: ChatAttachmentRecord) -> bytes:
        content = self._service.content(record.attachment_id)
        if content is None:
            raise attachment_not_found()
        return content

    def _parsed(self, record: ChatAttachmentRecord) -> ParsedAttachment:
        """読み取った内容（未解析なら解析する。画像を読んだ文も元の場所に入れる）。"""
        result = self._isolated(
            lambda control: self._service.ensure_parsed(record.attachment_id, control)
        )
        if result.parsed is not None:
            return result.parsed.readable()
        if result.status == "missing":
            raise attachment_not_found()
        if result.status == "parsing":  # 質問・別の表示が読み取り中か、空きを待ち切れなかった
            raise _busy()
        raise ChatAttachmentError(
            422,
            result.message or "添付ファイルを読み取れません。",
            code=result.error_code or "CHAT_ATTACHMENT_PREVIEW_UNAVAILABLE",
        )

    @staticmethod
    def _isolated[T](run: Callable[[ReadControl], T]) -> T:
        """別 process の処理を、待つ時間の上限を付けて行う。"""
        try:
            return run(ReadControl(deadline=time.monotonic() + PREVIEW_WAIT_SECONDS))
        except ChatAttachmentError:
            raise
        except (AttachmentReadStopped, RuntimeError) as exc:  # 待つ時間切れ・外からの停止
            raise _busy() from exc
