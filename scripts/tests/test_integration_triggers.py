"""実 Oracle のテストを起動する製品と、共通の検査の接続を確かめる。"""

import re
import unittest
from pathlib import Path

CI = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text(encoding="utf-8")
PRODUCTS = ("agent", "nl2sql", "rag")


def patterns(name: str) -> set[str]:
    """paths-filter の filters のうち指定した 1 節だけを読む。"""
    block = CI.split(f"\n            {name}:\n", 1)[1]
    block = re.split(r"^ {0,12}\S", block, maxsplit=1, flags=re.M)[0]
    return set(re.findall(r'^              - "([^"]+)"$', block, re.M))


class IntegrationTriggersTest(unittest.TestCase):
    def test_python_tests_are_not_selected_by_name(self) -> None:
        for product in PRODUCTS:
            with self.subTest(product=product):
                paths = patterns(f"{product}_oracle")
                # 直下・サブディレクトリ・fixture とも、名前に oracle が無くても起動する。
                self.assertIn(f"{product}/backend/tests/**/*.py", paths)
                for other in PRODUCTS:
                    if other != product:
                        self.assertFalse(any(p.startswith(f"{other}/") for p in paths))
                self.assertIn(
                    f"{product}_oracle: "
                    + "${{ steps.filter.outputs."
                    + product
                    + "_oracle == 'true' || steps.filter.outputs.oracle_common == 'true' }}",
                    CI,
                )
                self.assertIn(f"if: needs.changes.outputs.{product}_oracle == 'true'", CI)

    def test_database_entry_points(self) -> None:
        required = {
            "agent": {
                "features/agent/*runtime*.py",
                "features/agent/tool_concurrency.py",
            },
            "nl2sql": {"features/nl2sql/*service.py", "features/nl2sql/sql_lexing.py"},
            "rag": {"clients/graph_*.py", "rag/pipeline.py", "mcp/**/*.py"},
        }
        for product, paths in required.items():
            with self.subTest(product=product):
                expected = {f"{product}/backend/app/{path}" for path in paths}
                self.assertLessEqual(expected, patterns(f"{product}_oracle"))

    def test_common_inventory_and_gates(self) -> None:
        self.assertLessEqual(
            {
                "scripts/oracle_inventory.py",
                "scripts/test-pyramid.py",
                ".github/workflows/oracle-integration.yml",
                ".github/scripts/pytest-skip-gate.py",
                ".github/scripts/oracle_ci_shard.py",
            },
            patterns("oracle_common"),
        )
        self.assertIn("scripts/**", patterns("scripts"))
        self.assertIn("unittest discover -s scripts/tests -p 'test_integration_*.py'", CI)
        self.assertIn("python3 scripts/test-pyramid.py --github", CI)

    def test_http_boundary(self) -> None:
        self.assertLessEqual(
            {"scripts/http_integration/**", "skills/**", ".github/scripts/pytest-skip-gate.py"},
            patterns("http_integration"),
        )
        job = CI.split("\n  http-integration:", 1)[1].split("runs-on:", 1)[0]
        for name in (
            *[f"{product}_backend" for product in PRODUCTS],
            "platform_backend",
            "http_integration",
            "mcp_contract",
            "rag_contracts",
        ):
            self.assertIn(f"needs.changes.outputs.{name} == 'true'", job)
        self.assertIn("      - http-integration", CI.split("\n  ci-ok:", 1)[1])

    def test_browser_database_is_an_independent_job(self) -> None:
        self.assertLessEqual(
            {
                "scripts/browser_integration/**",
                "scripts/http_integration/**",
                ".github/workflows/oracle-integration.yml",
            },
            patterns("browser_integration"),
        )
        gate = CI.split("\n  ci-ok:", 1)[1]
        for product in PRODUCTS:
            job = CI.split(f"\n  {product}-browser-oracle:", 1)[1].split("\n\n", 1)[0]
            for key in (
                "browser_integration",
                "platform_backend",
                "platform_frontend",
                f"{product}_frontend",
                f"{product}_backend",
            ):
                self.assertIn(f"needs.changes.outputs.{key} == 'true'", job)
            self.assertIn(f"product: {product}", job)
            self.assertIn("browser: true", job)
            self.assertIn(f"      - {product}-browser-oracle", gate)
