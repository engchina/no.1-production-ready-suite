"""名前で探す一覧の、Python で並べるときの既定の並び（#2765）。

画面の ``compareNames``（``@production-ready/ui``）に近い順にする:
空白・記号 → 数字（数値の順）→ ラテン文字 → かな → 漢字。
全角 / 半角・大文字 / 小文字・ひらがな / カタカナ・アクセントや濁点の有無は同じ文字として比べ、
同じなら元の文字列で決める。
Oracle の一覧は ``oracle_name_order`` を使う（DB で並べてからページングする）。

ponytail: Unicode の照合（UCA）ではなく、正規化した文字の番号の順。
記号どうし・漢字どうしの細かい順は画面と違うことがある。
合わない例が問題になったら ICU（PyICU）を入れる。
"""

from __future__ import annotations

import re
import unicodedata

_TOKEN = re.compile(r"\d+|\D+")
_KATAKANA_TO_HIRAGANA = {code: code - 0x60 for code in range(0x30A1, 0x30F7)}


def _char_class(char: str) -> int:
    if char.isdigit():
        return 1
    if "a" <= char <= "z":
        return 2
    if "぀" <= char <= "ヿ":
        return 3
    if char.isalpha():
        return 4
    return 0


def natural_name_key(name: str) -> tuple[tuple[tuple[int, int, str], ...], str]:
    """``sorted(items, key=lambda item: natural_name_key(item.name))`` に渡す並びのキー。"""
    decomposed = unicodedata.normalize("NFKD", name).casefold()
    folded = "".join(char for char in decomposed if not unicodedata.combining(char)).translate(
        _KATAKANA_TO_HIRAGANA
    )
    tokens: list[tuple[int, int, str]] = []
    for token in _TOKEN.findall(folded):
        if token.isdigit():
            tokens.append((1, int(token), ""))
        else:
            tokens.extend((_char_class(char), 0, char) for char in token)
    return tuple(tokens), name
