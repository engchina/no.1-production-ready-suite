"""添付の知らせ（`AttachmentNotice`）の文。画面の外（会話の書き出しなど）で使う（#7302）。

画面の `chat-attachment-notices.tsx`（`packages/ui`）と同じ文にする（テストが照合する）。
"""

from __future__ import annotations

from collections.abc import Sequence

from .models import AttachmentNotice

TITLE = "添付ファイルの一部を使っていません"
# 頁などを並べる数。
_LISTED_PLACES = 10
PLACE_TEXTS = {
    "pdf_page_without_text": "ページの文字を読めませんでした。",
    "graphics_not_read": "ページのグラフ・図形は読み取っていません。",
}
TEXTS = {
    "macros_not_executed": "マクロは実行していません。",
    "no_content": "読み取れる内容がありませんでした。",
    "pdf_page_without_text": "文字を読めないページがあります。",
    "graphics_not_read": "グラフ・図形は読み取っていません。",
    "word_hidden_text": "隠し文字は読み取っていません。",
    "text_truncated": "長いため、途中までを読み取りました。",
    "rows_truncated": "行が多いため、途中までを読み取りました。",
    "columns_truncated": "列が多いため、一部の列を読み取りました。",
    "pages_truncated": "ページが多いため、途中までを読み取りました。",
    "excel_reparse_failed": "読み直せなかったため、前に読み取った内容を使いました。",
    "excel_header_low_confidence": "表の見出しの行を正しく読めていない可能性があります。",
    "excel_formula_without_cached_value": (
        "計算結果の無い数式のセルがあります。Excel で保存し直すと読み取れます。"
    ),
    "excel_sheet_skipped": "読み取っていないシートがあります。",
    "unavailable": "添付ファイルを読み込めず、使わずに回答しました。",
    "unreadable": "読み取れず、使わずに回答しました。",
    "partial": "質問に関係する箇所だけを使いました。",
    "image_not_read": "文書の中の画像を読めませんでした。",
    "table_not_used": "途中までしか読めない表は、集計に使っていません。",
    "safety_blocked": "安全チェックにより、使わずに回答しました。",
    "safety_unavailable": "安全チェックを行えず、使わずに回答しました。",
}
UNKNOWN_TEXT = "一部を読み取れていない可能性があります。"


def attachment_notices_text(notices: Sequence[AttachmentNotice]) -> str:
    """回答の下の知らせ（見出しと、ファイルごとに 1 行）。知らせが無ければ空。"""
    files: dict[str, tuple[str, dict[str, None]]] = {}
    for notice in notices:
        _name, texts = files.setdefault(notice.attachment_id, (notice.file_name, {}))
        texts[_text(notice)] = None
    lines = [
        f"・{name}: {''.join(texts)}" if name else f"・{''.join(texts)}"
        for name, texts in files.values()
    ]
    return "\n".join([TITLE, *lines]) if lines else ""


def _text(notice: AttachmentNotice) -> str:
    placed = PLACE_TEXTS.get(notice.code)
    if placed and notice.pages:
        listed = "、".join(str(page) for page in notice.pages[:_LISTED_PLACES])
        rest = len(notice.pages) - _LISTED_PLACES
        return f"{listed} ほか {rest} {placed}" if rest > 0 else f"{listed} {placed}"
    return TEXTS.get(notice.code.split(":", 1)[0], UNKNOWN_TEXT)
