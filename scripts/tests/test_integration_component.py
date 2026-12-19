"""確認した部品の結合テストだけを数える。"""

import ast
import unittest
from pathlib import Path

from scripts.component_inventory import COMPONENTS, is_component


class ComponentInventoryTest(unittest.TestCase):
    def test_exact_path_and_qualified_name(self) -> None:
        path = "platform/packages/backend_core/tests/test_app.py"
        self.assertTrue(is_component(path, "test_health_ok"))
        self.assertFalse(is_component(path, "Other.test_health_ok"))
        self.assertFalse(is_component(path, "test_health_ok_new"))
        self.assertFalse(is_component("tests/test_app.py", "test_health_ok"))

    def test_mixed_file_and_indirect_calls(self) -> None:
        path = "nl2sql/backend/tests/test_mcp.py"
        self.assertTrue(is_component(path, "test_missing_or_invalid_token_is_401"))
        self.assertFalse(
            is_component(path, "test_mcp_route_is_authenticated_without_route_permission")
        )
        path = "agent/backend/tests/test_agent_test_resources_cli.py"
        self.assertTrue(is_component(path, "test_requires_agent_admin"))
        self.assertFalse(is_component(path, "test_errors_show_only_client_error_reasons"))

    def test_reviewed_definitions_exist(self) -> None:
        root = Path(__file__).resolve().parents[2]
        for path, names in COMPONENTS.items():
            with self.subTest(path=path):
                tree = ast.parse((root / path).read_text(encoding="utf-8"), filename=path)
                groups = [("", tree.body)]
                groups.extend(
                    (item.name + ".", item.body)
                    for item in tree.body
                    if isinstance(item, ast.ClassDef)
                )
                defined = {
                    prefix + node.name
                    for prefix, body in groups
                    for node in body
                    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
                    and node.name.startswith("test_")
                }
                self.assertTrue(names)
                self.assertFalse(names - defined)
