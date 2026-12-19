"""ブラウザーの定義と接続先が CI の起動経路に合うことを確認する。"""

from __future__ import annotations

import unittest
from pathlib import Path

from scripts.browser_inventory import classify

ROOT = Path(__file__).resolve().parents[2]


class BrowserInventoryTest(unittest.TestCase):
    def test_playwright_directories_use_hermetic_api(self) -> None:
        for product in ("agent", "nl2sql", "rag"):
            with self.subTest(product=product):
                frontend = ROOT / product / "frontend"
                config = (frontend / "playwright.config.ts").read_text()
                self.assertIn('PLAYWRIGHT_HERMETIC_API: "1"', config)
                directory = "tests/e2e" if product == "nl2sql" else "e2e"
                self.assertIn(f'testDir: "./{directory}"', config)
                path = f"{product}/frontend/{directory}/nested/backend.spec.ts"
                self.assertEqual(classify(path, ""), "browser_mock")

    def test_only_registered_suites_use_real_api(self) -> None:
        runner = (ROOT / "scripts/browser_integration/browser.mjs").read_text()
        self.assertIn('local("e2e/oracle.browser.mjs")', runner)
        self.assertIn("target: process.env.BACKEND_URL", runner)
        for product in ("agent", "nl2sql", "rag"):
            path = f"{product}/frontend/e2e/oracle.browser.mjs"
            self.assertEqual(classify(path, (ROOT / path).read_text()), "browser_real")

    def test_unknown_runner_is_not_evidence_of_real_api(self) -> None:
        text = "export async function check({ page }) {}"
        self.assertEqual(classify("rag/frontend/e2e/other.browser.mjs", text), "browser_unknown")
        self.assertEqual(classify("other/frontend/e2e/oracle.browser.mjs", text), "browser_unknown")
        self.assertEqual(classify("nl2sql/frontend/tests/other.spec.tsx", ""), "browser_unknown")

    def test_helpers_and_unit_tests_do_not_count(self) -> None:
        path = "nl2sql/frontend/e2e/oracle.browser.mjs"
        for text in (
            "export async function peerReady(page) {}",
            "export async function checkExtra() {}",
            "// export async function check() {}",
            "async function check() {}",
        ):
            self.assertIsNone(classify(path, text))
        self.assertIsNone(classify("example.test.mjs", "export async function check() {}"))
