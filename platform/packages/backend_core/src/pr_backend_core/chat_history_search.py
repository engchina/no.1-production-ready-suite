"""チャットの「会話の履歴」のキーワード検索（3 製品共通。#7301）。

4 つのチャット（RAG チャット・NL2SQL チャット・NL2SQL DB 管理チャット・Agent チャット）の会話を、
会話名・質問・回答の本文に入っている語で探す。

- **API の形**: 一覧の API と同じ道に `/search` を足した POST。絞り込みとページ（`limit` /
  `offset`）は一覧と同じ query、語だけは body の `query`（`ChatHistorySearchRequest`）で受け取る。
  語は会話の中身に当たるので、アクセスのログ・エラーのログに残る URL に入れない。ログ・監査・
  トレースにも書かない。応答は一覧と同じページの型で、各会話に `match`（`ChatHistoryMatch`）を足す。
- **一致**: 句の部分一致。大文字と小文字は区別しない。`%` `_` `\\` もただの文字として探す。
- **対象**: 本人の会話だけ（system_admin も同じ）。削除した会話は出さない。期間
  （`chat_history_window`）の外の会話も出す。
- **一致した前後の文**: 画面に出ている質問・回答だけから作る。何を渡すかは製品が決める（保存用の文・
  失敗の文・作成中の回答は渡さない）。
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Final

from pydantic import BaseModel, Field, field_validator

# 検索語の長さの上限（ほかの一覧の検索と同じ）。
CHAT_HISTORY_QUERY_MAX_LENGTH: Final = 200
# 一致の前に出す文字数。履歴の列は狭く 1 行で省略するので、一致が見える長さにする。
_BEFORE_CHARS: Final = 10
_AFTER_CHARS: Final = 80
# 記号を外すと短くなるので、出す長さより広く取ってから切る。
_WINDOW_CHARS: Final = 400

_LINK = re.compile(r"!?\[([^\]\n]*)\]\([^)\n]*\)")
_TABLE_RULE = re.compile(r"^[ \t]*\|?[ \t]*:?-{3,}[-:| \t]*$", re.MULTILINE)
_TABLE_ROW = re.compile(r"^[ \t]*\|.*$", re.MULTILINE)
_LINE_MARK = re.compile(r"^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|`{3,}.*$)", re.MULTILINE)
_INLINE_MARK = re.compile(r"\*\*|`")
_SPACES = re.compile(r"\s+")
# 一致の両端の印（本文に使わない私用領域の文字）。
_MARK_START, _MARK_END = "\ue000", "\ue001"
_MARKS = re.compile(f"[{_MARK_START}{_MARK_END}]")
# 直前の文字に付く文字（濁点の結合文字・異体字セレクタ・ZWJ）。ここでは切らない。
_JOINING = re.compile(
    r"[\u0300-\u036f\u200d\u3099\u309a\ufe00-\ufe0f\U0001f3fb-\U0001f3ff\U000e0100-\U000e01ef]"
)


class ChatHistorySearchRequest(BaseModel):
    """会話の検索の body（語は URL に入れない）。"""

    query: str = Field(
        min_length=1,
        max_length=CHAT_HISTORY_QUERY_MAX_LENGTH,
        description="探す語（会話名・質問・回答の部分一致。大文字と小文字は区別しない）",
    )

    @field_validator("query", mode="before")
    @classmethod
    def _strip(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class ChatHistoryMatch(BaseModel):
    """検索語が会話のどこに一致したか。範囲は Unicode の文字の番号 `[始まり, 終わり)`。"""

    title_ranges: list[tuple[int, int]] = Field(
        default_factory=list, description="会話名の中の一致"
    )
    excerpt: str = Field(default="", description="一致した質問・回答の前後の文（無ければ空）")
    excerpt_ranges: list[tuple[int, int]] = Field(
        default_factory=list, description="`excerpt` の中の一致"
    )
    item_id: str | None = Field(
        default=None,
        description="一致した質問・回答の ID（その分岐を開くのに使う）",
    )


def chat_history_like_pattern(query: str) -> str:
    """部分一致の LIKE のパターン。`LOWER(列) LIKE LOWER(:p) ESCAPE '\\'` で使う。"""
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def chat_history_match(
    query: str, *, title: str, texts: Iterable[tuple[str, str]] = ()
) -> ChatHistoryMatch | None:
    """会話名と本文（`(ID, 文)`。先に出したいものから）を調べる。一致しなければ None。"""
    pattern = re.compile(re.escape(query), re.IGNORECASE)
    in_title = pattern.search(title)
    title_ranges = [in_title.span()] if in_title else []
    for item_id, text in texts:
        found = pattern.search(text)
        if found is None:
            continue
        before, matched, after = _around(text, *found.span())
        return ChatHistoryMatch(
            title_ranges=title_ranges,
            excerpt=f"{before}{matched}{after}",
            excerpt_ranges=[(len(before), len(before) + len(matched))],
            item_id=item_id,
        )
    return ChatHistoryMatch(title_ranges=title_ranges) if title_ranges else None


def _around(text: str, start: int, end: int) -> tuple[str, str, str]:
    """一致の前・一致・後の文。Markdown の記号と改行を外し、切った所に「…」を付ける。"""
    # 行頭の記号・表・リンクは一致をまたいで続くので、一致の両端に印を入れてつないだまま外す。
    head, matched, tail = (
        _MARKS.sub("", part)
        for part in (
            text[max(0, start - _WINDOW_CHARS) : start],
            text[start:end],
            text[end : end + _WINDOW_CHARS],
        )
    )
    parts = _MARKS.split(_plain(f"{head}{_MARK_START}{matched}{_MARK_END}{tail}"))
    if len(parts) != 3 or not parts[1].strip():
        # 記号そのもの・リンクの URL に一致したときは、外さずに出す。
        parts = [_SPACES.sub(" ", part) for part in (head, matched, tail)]
    before, matched, after = parts[0].lstrip(), parts[1], parts[2].rstrip()
    if len(before) > _BEFORE_CHARS:
        cut = len(before) - _BEFORE_CHARS
        while cut > 0 and (_JOINING.match(before[cut]) or before[cut - 1] == "\u200d"):
            cut -= 1
        before = f"…{before[cut:].lstrip()}"
    if len(after) > _AFTER_CHARS:
        cut = _AFTER_CHARS
        while cut < len(after) and (_JOINING.match(after[cut]) or after[cut - 1] == "\u200d"):
            cut += 1
        after = f"{after[:cut].rstrip()}…"
    return before, matched, after


def _plain(text: str) -> str:
    text = _TABLE_RULE.sub("", text)
    text = _TABLE_ROW.sub(lambda row: row.group().replace("|", " "), text)
    text = _LINE_MARK.sub("", _LINK.sub(r"\1", text))
    return _SPACES.sub(" ", _INLINE_MARK.sub("", text))


__all__ = [
    "CHAT_HISTORY_QUERY_MAX_LENGTH",
    "ChatHistoryMatch",
    "ChatHistorySearchRequest",
    "chat_history_like_pattern",
    "chat_history_match",
]
