"""3 製品共通の CSV の出力（監査ログ・質問テンプレート）。"""

import csv
import re
from collections.abc import Iterable
from io import StringIO

# BOM が無いと、日本語の Excel が Shift_JIS として読む。
CSV_BOM = "\ufeff"


def csv_cell(value: object) -> str:
    """表計算ソフトで開いても、数式として実行せず、番号の先頭の 0 を落とさない値にする。

    数式の対策は OWASP の CSV injection。画面の `csvCell`（`lists/csv.ts`）と同じ規則にする。
    """
    text = "" if value is None else str(value)
    if re.fullmatch(r"0[0-9]+", text):
        return f'="{text}"'
    return "'" + text if text.startswith(("=", "+", "-", "@", "\t", "\r")) else text


def csv_lines(rows: Iterable[Iterable[object]]) -> str:
    """行を CSV の文にする（値はすべて `csv_cell` を通す）。"""
    buffer = StringIO()
    csv.writer(buffer).writerows([csv_cell(value) for value in row] for row in rows)
    return buffer.getvalue()
