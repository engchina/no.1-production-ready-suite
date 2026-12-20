"""業務経路の対応表に欠落や移動済みの参照が残らないことを確認する。"""

import ast
import unittest
from pathlib import Path

from scripts.integration_paths import PATHS

ROOT = Path(__file__).resolve().parents[2]


def _functions(nodes: list[ast.stmt]) -> set[str]:
    return {node.name for node in nodes if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)}


class PathInventoryTest(unittest.TestCase):
    def test_routes(self) -> None:
        self.assertEqual(set(PATHS), {f"{i}.{j}" for i in range(9, 15) for j in "ABCD"})

    def test_references(self) -> None:
        for key, item in PATHS.items():
            with self.subTest(key=key):
                self.assertTrue(item.verifies.strip())
                self.assertTrue(item.follow_up.strip())
                path = ROOT / item.path
                self.assertTrue(path.is_file(), item.path)
                if path.suffix == ".mjs":
                    self.assertEqual(item.check, "")
                    continue
                body = ast.parse(path.read_text(encoding="utf-8")).body
                names = _functions(body)
                for node in body:
                    if isinstance(node, ast.ClassDef):
                        names.update(f"{node.name}.{name}" for name in _functions(node.body))
                self.assertIn(item.check, names)
