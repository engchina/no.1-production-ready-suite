"""Playwright の条件設定と実際の定義を区別する。"""

import runpy
import unittest
from pathlib import Path

definitions = runpy.run_path(str(Path(__file__).parent / "test-pyramid.py"))["definitions"]


class TestDefinitions(unittest.TestCase):
    def test_settings_are_not_tests(self) -> None:
        source = """
        test.describe("合成", () => {
          test.skip(
            !available, "条件"
          );
          test.setTimeout(5000);
          test.slow();
          test("通常", () => { test.skip(mobile); });
          test.skip(
            "保留", async () => {}
          );
          test.only("指定", callback);
        });
        """
        self.assertEqual(definitions("rag/frontend/e2e/demo.spec.ts", source), {"browser_mock": 3})

    def test_ignore_samples_and_count_each_once(self) -> None:
        source = """
        /* test("例", callback); */
        const sample = `
          test.skip("例", () => {});
        `;
        it.each([1, 2])("合成", (n) => {});
        it("単体", () => {});
        """
        self.assertEqual(definitions("test.test.ts", source), {"unit": 2})
