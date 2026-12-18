"""scripts/test-pyramid.py の層の決め方を確かめる（実 Oracle
の印は oracle-integration.yml と同じ定義）。
"""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "test_pyramid", Path(__file__).resolve().parent.parent / "test-pyramid.py"
)
assert spec is not None and spec.loader is not None
test_pyramid = importlib.util.module_from_spec(spec)
spec.loader.exec_module(test_pyramid)
layer_of = test_pyramid.layer_of


class LayerOfTest(unittest.TestCase):
    def test_layers_by_file_name(self) -> None:
        self.assertEqual(layer_of("rag/frontend/e2e/a.spec.ts", ""), "e2e")
        self.assertEqual(layer_of("rag/frontend/src/a.test.tsx", ""), "unit")
        self.assertEqual(layer_of("rag/backend/tests/test_a.py", "def test_a(): ..."), "unit")
        self.assertIsNone(layer_of("rag/backend/app/a.py", ""))
        self.assertIsNone(layer_of("rag/backend/tests/conftest.py", "oracle_db"))

    def test_real_oracle_marks_are_integration(self) -> None:
        for text in (
            "def test_a(oracle_db): ...",
            "from tests import _oracle_test_db",
            'os.environ.get("NL2SQL_RUN_ORACLE_INTEGRATION")',
            'os.environ.get("AGENT_RUN_ORACLE_INTEGRATION")',
        ):
            self.assertEqual(layer_of("x/backend/tests/test_a.py", text), "integration", text)

    def test_similar_names_stay_unit(self) -> None:
        # 設定の名前・製品の状態の値・別のテストの名前は、実 Oracle の印ではない。
        for text in (
            "settings.oracle_db_test_timeout_seconds == 15.0",
            '{"status": "requires_oracle"}',
            "from tests.test_oracle_db_paths import _recipe_row",
        ):
            self.assertEqual(layer_of("x/backend/tests/test_a.py", text), "unit", text)


if __name__ == "__main__":
    unittest.main()
