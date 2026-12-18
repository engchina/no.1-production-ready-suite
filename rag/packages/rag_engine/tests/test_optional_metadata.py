"""解析結果の任意フィールドに対する既定値と正常値を確認する。"""

from typing import Any
from unittest import TestCase

from rag_engine.chunking.records import _record_visual_role
from rag_engine.parsing.table_structure import _header_row_count


class OptionalMetadataTests(TestCase):
    def test_visual_role_uses_only_a_dictionary(self) -> None:
        records: list[dict[str, Any]] = [{}, {"raw": None}, {"raw": "文字列"}, {"raw": []}, {"raw": {}}]
        for record in records:
            with self.subTest(record=record):
                self.assertEqual(_record_visual_role(record), "")
        self.assertEqual(_record_visual_role({"raw": {"visual_role": " Picture "}}), "picture")

    def test_header_rows_stop_at_missing_or_invalid_cells(self) -> None:
        header = {"cells": [{"is_header": True}]}
        rows: list[dict[str, Any]] = [{}, {"cells": None}, {"cells": "文字列"}, {"cells": {}}, {"cells": []}]
        for row in rows:
            with self.subTest(row=row):
                self.assertEqual(_header_row_count([header, row, header]), 1)
        self.assertEqual(_header_row_count([header, header]), 2)
