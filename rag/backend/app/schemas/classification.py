"""文書の分類の値の表記の正規化(保存・検索の絞り込み・候補・一括の正規化で共通。#547)。

schemas/document と schemas/search の両方から使うため、どちらにも依存しない module に置く。
"""

import json
import re
import unicodedata
from collections.abc import Mapping, Sequence

CLASSIFICATION_CATEGORY_KEYS = ("large_category", "middle_category", "small_category")
# 絞り込みの 1 つの段で選べる値の数。
MAX_CATEGORY_FILTER_VALUES = 100
_WHITESPACE_RUN = re.compile(r"\s+")


def normalize_category_value(value: object) -> str | None:
    """分類の値の表記をそろえる(保存・絞り込み・候補で共通。#547)。

    NFKC(全角英数・半角カナ・全角空白の統一)の後、前後の空白を除き、連続する空白を 1 つにする。
    比較はこの値の完全一致で行う。先頭の番号の違い(`10_業務A` と `20_業務A`)は別の分類
    (D-7071)。空は None。
    """
    if value is None:
        return None
    text = _WHITESPACE_RUN.sub(" ", unicodedata.normalize("NFKC", str(value))).strip()
    return text or None


def encode_category_lists(filters: object) -> object:
    """検索の ``filters`` の分類を配列でも受ける（``filters`` は dict[str, str] のため JSON の
    文字列にする。#7271）。"""
    if not isinstance(filters, Mapping):
        return filters
    encoded = dict(filters)
    for key in CLASSIFICATION_CATEGORY_KEYS:
        if isinstance(value := encoded.get(key), list):
            encoded[key] = json.dumps(value, ensure_ascii=False) if value else ""
    return encoded


def _category_items(value: str) -> list[object]:
    """名前 1 つか、JSON の配列。配列として読めない ``[`` で始まる値は、その名前の分類。"""
    if value.lstrip().startswith("["):
        try:
            items = json.loads(value)
        except ValueError:
            items = None
        if (
            isinstance(items, list)
            and items
            and all(isinstance(item, (str, list)) for item in items)
        ):
            return items
    return [value]


def parse_category_filter(key: str, value: str | None) -> list[tuple[str, ...]]:
    """分類の絞り込みの 1 つの段の値を読む（#7271）。どれかに一致する文書が当たる。

    値は名前 1 つか JSON の配列。配列の項目は名前か、大分類からその段までの名前の配列。別の
    大分類の下に同じ名前の中分類があるので、画面は後者で送る（``["経理", "申請"]``）。戻り値は
    名前だけなら長さ 1、親からの並びなら段の数の長さ。
    """
    depth = CLASSIFICATION_CATEGORY_KEYS.index(key) + 1
    found: dict[tuple[str, ...], None] = {}
    for item in _category_items(value or ""):
        names = item if isinstance(item, list) else [item]
        if len(names) not in (1, depth) or not all(isinstance(name, str) for name in names):
            raise ValueError("分類の条件は、名前か、大分類からの名前の並びで指定してください。")
        path = tuple(normalize_category_value(name) or "" for name in names)
        if all(path):
            found[path] = None
        elif len(path) > 1:
            raise ValueError("分類の条件の名前は空にできません。")
    if len(found) > MAX_CATEGORY_FILTER_VALUES:
        raise ValueError(f"分類は 1 つの段で {MAX_CATEGORY_FILTER_VALUES} 件まで選べます。")
    return list(found)


def format_category_filter(paths: Sequence[tuple[str, ...]]) -> str:
    """``parse_category_filter`` が読む文字列。1 つの名前は今までどおり名前だけにする。"""
    if not paths:
        return ""
    if len(paths) == 1 and len(paths[0]) == 1 and not paths[0][0].startswith("["):
        return paths[0][0]
    return json.dumps(
        [path[0] if len(path) == 1 else list(path) for path in paths],
        ensure_ascii=False,
        separators=(",", ":"),
    )


def category_filter_label(key: str, value: str | None) -> str:
    """回答の指示と処理の記録に出す、分類の条件の文。"""
    return "、".join(" > ".join(path) for path in parse_category_filter(key, value))
