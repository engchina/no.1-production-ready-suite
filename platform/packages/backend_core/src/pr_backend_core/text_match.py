"""検索と照合で、表記だけの違いを同じとみなす形（3 製品と画面で共通。#7419）。

同じとみなす: 全角と半角（NFKC）、大文字と小文字、空白の有無、波線（〜 と ～）、ダッシュ（‐ と -）、
目に見えない書式文字。区別する: ひらがなとカタカナ、長音の「ー」とハイフン、濁点の有無。

比べる・探す・重複を調べるときだけ使う。保存する原文・画面の表示・モデルに渡す質問・生成した SQL の
値・ID・hash・DB の識別子には使わない。

Python（`match_key`）・Oracle の SQL（`match_key_sql`）・画面（`@production-ready/ui` の
`normalizeForMatch`）が同じ結果になることを、共通の見本 `tests/text_match_samples.json` で確かめる。
"""

from __future__ import annotations

import unicodedata

_WAVES = "〜～∼"
_DASHES = "－‐‑‒–—―−"
# 目に見えない書式文字（NFKC でも残るもの）。SQL と画面でも同じ一覧を使う。
_INVISIBLE = "\u00ad\u200b\u200c\u200d\u200e\u200f\u2060\ufeff"
# NFKC の後に残る空白。
_SPACES = " \t\n\r\u000b\u000c\u0085\u1680\u2028\u2029"

_FOLD = str.maketrans(
    {
        **dict.fromkeys(_WAVES, "~"),
        **dict.fromkeys(_DASHES, "-"),
        **dict.fromkeys(_INVISIBLE + _SPACES),
    }
)
# 直前の文字と合わせて NFKC を取る、半角の濁点と半濁点（「ｶﾞ」→「ガ」）。
_HALFWIDTH_SOUND_MARKS = "ﾞﾟ"


def match_key(text: object) -> str:
    """比べるための形。空なら空の文字列。"""
    folded = unicodedata.normalize("NFKC", str(text or "")).translate(_FOLD)
    # Σ は先に替え、語末だけ別の字にする `str.lower` の規則を使わない（SQL・画面と同じにする）。
    return folded.replace("Σ", "σ").lower()


def match_terms(query: object) -> list[str]:
    """空白で区切った語ごとの `match_key`（語をすべて含むものを探す一覧の検索に使う）。"""
    return [key for term in str(query or "").split() if (key := match_key(term))]


def contains_match(query: object, *texts: object) -> bool:
    """`texts` のどれかが `query` を含むか（表記の違いを区別しない）。空の `query` は常に含む。"""
    key = match_key(query)
    return any(key in match_key(text) for text in texts)


def find_match(query: str, text: str) -> tuple[int, int] | None:
    """`text` の中で最初に `query` に当たる範囲 `[始まり, 終わり)`（原文の文字の番号）。"""
    key = match_key(query)
    if not key or key not in match_key(text):
        return None
    chars: list[str] = []
    spans: list[tuple[int, int]] = []
    start = 0
    while start < len(text):
        end = start + 1
        while end < len(text) and (
            unicodedata.combining(text[end]) or text[end] in _HALFWIDTH_SOUND_MARKS
        ):
            end += 1
        folded = match_key(text[start:end])
        chars.append(folded)
        spans.extend([(start, end)] * len(folded))
        start = end
    index = "".join(chars).find(key)
    return None if index < 0 else (spans[index][0], spans[index + len(key) - 1][1])


def _xquery_literal(chars: str) -> str:
    return "".join(f"&#{ord(char)};" for char in chars)


def _key_xquery(value: str) -> str:
    source = _xquery_literal(_WAVES + _DASHES + _INVISIBLE + _SPACES)
    target = "~" * len(_WAVES) + "-" * len(_DASHES)
    return f'lower-case(translate(normalize-unicode({value},"NFKC"),"{source}","{target}"))'


def match_key_sql(expression: str) -> str:
    """`match_key` と同じ形を返す Oracle の SQL の式（等しいかを比べるとき）。

    `expression` は列の名前などの、コードの中の固定の `VARCHAR2` の式だけを渡す（値は bind）。
    XQuery は 4,000 バイトを超えた分をエラーなしで無視するため、CLOB・長い本文には使わない。
    """
    return (
        f"XMLCAST(XMLQUERY('{_key_xquery('$x')}' PASSING {expression} AS \"x\" "
        "RETURNING CONTENT) AS VARCHAR2(4000))"
    )


def match_contains_sql(expression: str, bind: str) -> str:
    """`expression` が bind の値（`match_key` を通した語）を含むかの条件。

    制限は `match_key_sql` と同じ。`LIKE` ではないので、`%` `_` の escape は要らない。
    """
    return (
        f"XMLEXISTS('$x[contains({_key_xquery('.')},$q)]' "
        f'PASSING {expression} AS "x", :{bind} AS "q")'
    )


__all__ = [
    "contains_match",
    "find_match",
    "match_contains_sql",
    "match_key",
    "match_key_sql",
    "match_terms",
]
