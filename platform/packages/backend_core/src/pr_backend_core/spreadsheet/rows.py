"""`.xlsx` を openpyxl に渡す前の、行の数の確認（会話の添付の上限。#7123）。

openpyxl はブックの全部の行をセルにしてから返すので、行の多いブックでは、使わない行にも時間と
メモリがかかる。シートの XML の `row` を数え、上限を超えた行を XML から除く。
"""

from __future__ import annotations

import io
import re
import zipfile
from itertools import islice

from .shapes import sheet_parts

_ROW_RE = re.compile(rb"<(?:\w+:)?row[\s/>]")
_SHEET_DATA_END_RE = re.compile(rb"</(?:\w+:)?sheetData\s*>")
_FORMULA_RE = re.compile(rb"<(?:\w+:)?f[\s/>]")
# 値か数式のあるセル（書式だけの行は、除いても表は欠けない）。
_CONTENT_RE = re.compile(rb"<(?:\w+:)?(?:[vt](?:\s[^>]*)?>[^<]|f[\s/>])")


def has_formulas(source_bytes: bytes) -> bool:
    """数式のあるブックか（確かめられなければ True）。"""
    try:
        with zipfile.ZipFile(io.BytesIO(source_bytes)) as package:
            parts = sheet_parts(package).values()
            return not parts or any(_FORMULA_RE.search(package.read(part)) for part in parts)
    except (KeyError, ValueError, SyntaxError, OSError, zipfile.BadZipFile):
        return True


def limit_sheet_rows(source_bytes: bytes, max_rows: int) -> tuple[bytes, frozenset[str]]:
    """先頭の `max_rows` 行だけを残したブックと、値のある行を除いたシートの名前。

    除く行が無い・読めないブックは元のまま返す（読めない理由は、開くときに分かる）。
    """
    kept: dict[str, bytes] = {}
    cut: set[str] = set()
    try:
        with zipfile.ZipFile(io.BytesIO(source_bytes)) as package:
            for name, part in sheet_parts(package).items():
                xml = package.read(part)
                extra = next(islice(_ROW_RE.finditer(xml), max_rows, None), None)
                end = _SHEET_DATA_END_RE.search(xml, extra.start()) if extra else None
                if extra and end:
                    kept[part] = xml[: extra.start()] + xml[end.start() :]
                    if _CONTENT_RE.search(xml, extra.start(), end.start()):
                        cut.add(name)
            if not kept:
                return source_bytes, frozenset()
            output = io.BytesIO()
            with zipfile.ZipFile(output, "w") as target:
                for info in package.infolist():
                    target.writestr(
                        info.filename, kept.get(info.filename) or package.read(info.filename)
                    )
            return output.getvalue(), frozenset(cut)
    except (KeyError, ValueError, SyntaxError, OSError, zipfile.BadZipFile):
        return source_bytes, frozenset()
