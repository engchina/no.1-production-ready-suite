"""同梱の評価セットを読むテストの共通の部品。"""

from collections.abc import Mapping
from typing import Any


def referenced_files(golden_set: Mapping[str, Any]) -> list[str]:
    """評価セットが `file:` で参照するファイル名（出てきた順・重複なし）。"""
    names = [
        str(value).removeprefix("file:")
        for case in golden_set["cases"]
        for value in (
            *case.get("relevant_document_ids", []),
            *(item["document_id"] for item in case.get("required_evidence", [])),
        )
        if str(value).startswith("file:")
    ]
    return list(dict.fromkeys(names))
