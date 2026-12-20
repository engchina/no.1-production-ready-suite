"""scripts/test-pyramid.py の層の決め方を確かめる（実 Oracle
の印は oracle-integration.yml と同じ定義）。
"""

from __future__ import annotations

import importlib.util
import io
import os
import subprocess
import tempfile
import unittest
from collections import Counter
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "test_pyramid", Path(__file__).resolve().parent.parent / "test-pyramid.py"
)
assert spec is not None and spec.loader is not None
test_pyramid = importlib.util.module_from_spec(spec)
spec.loader.exec_module(test_pyramid)
layer_of = test_pyramid.layer_of


class LayerOfTest(unittest.TestCase):
    def test_comparison_uses_current_rules_and_ignores_deleted_files(self) -> None:
        # hook の GIT_DIR や GIT_INDEX_FILE が外側の作業場所を指さないようにする。
        isolated = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        with (
            patch.dict(os.environ, isolated, clear=True),
            tempfile.TemporaryDirectory() as directory,
        ):
            root = Path(directory)

            def git(*args: str) -> None:
                subprocess.run(
                    [
                        "git",
                        "-c",
                        "user.email=test@example.invalid",
                        "-c",
                        "user.name=test",
                        *args,
                    ],
                    cwd=root,
                    check=True,
                    capture_output=True,
                )

            git("init")
            source = root / "agent/frontend/e2e/oracle.browser.mjs"
            source.parent.mkdir(parents=True)
            source.write_text("export async function check() {}", encoding="utf-8")
            git("add", ".")
            git("commit", "-m", "合成")
            source.unlink()
            (root / "agent/test_sample.py").write_text("def test_example(): pass", encoding="utf-8")
            git("add", "-A")
            previous = test_pyramid.inventory(root, "HEAD")
            current = test_pyramid.inventory(root)
            self.assertEqual(previous["agent"], {"browser_real": 1})
            self.assertEqual(current["agent"], {"unit": 1})
            with redirect_stdout(io.StringIO()) as result:
                test_pyramid.report(current, False, previous)
            self.assertIn("| 合計 | +1 | +0 | -1 |", result.getvalue())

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

    def test_count_each_definition_once(self) -> None:
        text = '''
class TestFlow:
    @pytest.mark.parametrize("item", [1, 2])
    async def test_component(self, item):
        """境界を確かめる。
        integration: component
        """
    def test_http(self):
        """integration: http"""

def test_fixture():
    """integration: component と書く例"""
    data = """
def test_not_real(oracle_db): ...
"""
    def test_nested(): ...

def test_ambiguous():
    """integration: component
    integration: http
    """
'''
        self.assertEqual(
            test_pyramid.definitions("scripts/tests/test_a.py", text),
            {"unit": 2, "http": 1, "component": 1},
        )

    def test_inventory_inputs_are_not_real_connections(self) -> None:
        path = Path(__file__)
        counts = test_pyramid.definitions(
            "scripts/tests/test_test_pyramid.py", path.read_text(encoding="utf-8")
        )
        self.assertEqual(set(counts), {"unit"})
        self.assertEqual(
            counts["unit"],
            unittest.defaultTestLoader.loadTestsFromTestCase(LayerOfTest).countTestCases(),
        )

    def test_mixed_fixture_file(self) -> None:
        text = '''
def test_real(oracle_db):
    """integration: http"""
def test_ordinary():
    pass
'''
        self.assertEqual(
            test_pyramid.definitions("rag/backend/tests/test_a.py", text),
            {"unit": 1, "free": 1},
        )

    def test_dedicated_and_free(self) -> None:
        text = """
@pytest.mark.skipif(os.getenv("NL2SQL_SYNTHETIC_LIVE_TEST") != "1", reason="isolated Oracle opt-in")
def test_free(): ...

@pytest.mark.skipif(
    os.getenv("NL2SQL_SYNTHETIC_LLM_LIVE_TEST") != "1", reason="isolated Select AI opt-in"
)
def test_select_ai_generates_into_staging_only(): ...
"""
        self.assertEqual(
            test_pyramid.definitions(
                "nl2sql/backend/tests/test_nl2sql_synthetic_preview_oracle_live.py",
                text,
            ),
            {"free": 1, "dedicated": 1},
        )

    def test_summary_distinguishes_definitions_and_github_warnings(self) -> None:
        row = Counter(unit=97, free=1, dedicated=1, component=1)
        with tempfile.TemporaryDirectory() as directory:
            summary = Path(directory) / "summary"
            summary.write_text("先の記録\n", encoding="utf-8")
            output = io.StringIO()
            with (
                patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": str(summary)}),
                redirect_stdout(output),
            ):
                test_pyramid.report({"agent": row}, github=True)
            text = summary.read_text(encoding="utf-8")
            self.assertTrue(text.startswith("先の記録"))
            self.assertIn("定義数", text)
            self.assertIn("| 合計 | 97 | 3 | 0 | 97.00% / 3.00% / 0.00% | 1 | 1 | 1 | 0 |", text)
            self.assertIn("::warning::テストの比率: integration は 3%", output.getvalue())
            self.assertEqual(output.getvalue().count("::warning::"), 2)


if __name__ == "__main__":
    unittest.main()
