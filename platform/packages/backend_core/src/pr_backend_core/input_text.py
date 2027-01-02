"""名前・説明に使えない文字の検査（3 製品共通。#7988）。

入力（要求）のモデルの `field_validator(..., mode="before")` にだけ付ける。応答と保存済みのデータの
モデルには付けない（今あるデータが読めなくなる）。

- 名前など 1 行の欄（`check_name_chars`）: 改行・制御文字・見えない文字（幅の無い文字・向きを変える
  文字）・壊れた文字（片方だけのサロゲート）を断る。見分けられない名前ができるため。絵文字の
  組み合わせに使う文字（U+200D・U+FE0F・U+E0020〜U+E007F）は受け取る。
- 説明など複数行の欄（`check_text_chars`）: 改行とタブ以外の制御文字と、壊れた文字を断る。見えない
  文字は、貼り付けた文に混ざっていて利用者が見つけられないので断らない。
"""

from __future__ import annotations

import re

NAME_CHARS_MESSAGE = (
    "名前に使えない文字（改行や見えない文字など）が含まれています。入力し直してください。"
)
TEXT_CHARS_MESSAGE = "使えない文字（制御文字など）が含まれています。入力し直してください。"

_NAME_CHARS_RE = re.compile(
    r"[\x00-\x1f\x7f-\x9f\xad\u061c\u180e\u200b\u200c\u200e\u200f\u2028-\u202e"
    r"\u2060-\u206f\ufeff\ufff9-\ufffb\ufffe\uffff\ud800-\udfff]"
)
# U+FFFE・U+FFFF は Word・Excel（XML）に書けない。
_TEXT_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff\ud800-\udfff]")


def check_name_chars[T](value: T) -> T:
    """1 行の欄に使えない文字があれば `ValueError`。文字列でない値はそのまま返す。"""
    if isinstance(value, str) and _NAME_CHARS_RE.search(value):
        raise ValueError(NAME_CHARS_MESSAGE)
    return value


def check_text_chars[T](value: T) -> T:
    """複数行の欄に使えない文字があれば `ValueError`。文字列でない値はそのまま返す。"""
    if isinstance(value, str) and _TEXT_CHARS_RE.search(value):
        raise ValueError(TEXT_CHARS_MESSAGE)
    return value
