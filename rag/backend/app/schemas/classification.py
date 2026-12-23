"""文書の分類の値の表記の正規化(保存・検索の絞り込み・候補・一括の正規化で共通。#547)。

schemas/document と schemas/search の両方から使うため、どちらにも依存しない module に置く。
"""

import re
import unicodedata

CLASSIFICATION_CATEGORY_KEYS = ("large_category", "middle_category", "small_category")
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
