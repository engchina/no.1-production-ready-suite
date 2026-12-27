"""添付の知らせの文が、画面（`packages/ui`）と同じか（#7302）。"""

from __future__ import annotations

import re
from pathlib import Path

from pr_system_settings.chat_attachments import AttachmentNotice, attachment_notices_text
from pr_system_settings.chat_attachments.notice_text import (
    PLACE_TEXTS,
    TEXTS,
    TITLE,
    UNKNOWN_TEXT,
)

SCREEN = Path(__file__).parents[2] / "ui/src/components/chat/chat-attachment-notices.tsx"


def test_texts_match_the_screen() -> None:
    source = SCREEN.read_text(encoding="utf-8")
    body = source.split("const TEXTS", 1)[1].split("\n};", 1)[0]
    assert dict(re.findall(r'^  (\w+): "(.*)",$', body, re.MULTILINE)) == TEXTS
    placed = re.findall(r"^  (\w+): \(places\) => `\$\{places\} (.*)`,$", source, re.MULTILINE)
    assert dict(placed) == PLACE_TEXTS
    assert f'title: "{TITLE}"' in source and f'UNKNOWN_TEXT = "{UNKNOWN_TEXT}"' in source


def test_notices_are_grouped_by_file() -> None:
    def notice(attachment_id: str, code: str, *pages: int) -> AttachmentNotice:
        name = f"{attachment_id}.pdf" if attachment_id else ""
        return AttachmentNotice(
            attachment_id=attachment_id, file_name=name, code=code, pages=list(pages)
        )

    text = attachment_notices_text(
        [
            notice("a", "pdf_page_without_text", *range(1, 13)),
            notice("b", "excel_sheet_skipped:表 1"),
            notice("a", "partial"),
            notice("a", "partial"),
            notice("", "new_code"),
        ]
    )
    assert text.split("\n") == [
        TITLE,
        "・a.pdf: 1、2、3、4、5、6、7、8、9、10 ほか 2 ページの文字を読めませんでした。"
        "質問に関係する箇所だけを使いました。",
        "・b.pdf: 読み取っていないシートがあります。",
        f"・{UNKNOWN_TEXT}",
    ]
    assert attachment_notices_text([]) == ""
