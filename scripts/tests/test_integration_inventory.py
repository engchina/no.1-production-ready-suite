"""実 DB の起動対象と、定義数を数えるときの判定を同じ入力で検査する。"""

from __future__ import annotations

import ast
import tempfile
import unittest
from pathlib import Path

from scripts.oracle_inventory import classify, classify_function, discover


class OracleInventoryTest(unittest.TestCase):
    def test_ignores_literals_and_similar_names(self) -> None:
        text = """# os.getenv('NL2SQL_RUN_ORACLE_INTEGRATION')
from tests.test_oracle_db_paths import row
def test_example():
    '''oracle_db を使用しない。'''
    assert 'oracle_db' != 'NL2SQL_SYNTHETIC_LIVE_TEST'
    assert settings.oracle_db_timeout
"""
        self.assertEqual(classify("test_example.py", text), "unit")

    def test_mixed_file_keeps_fixture_dependencies_separate(self) -> None:
        text = """@pytest.fixture
def scope(oracle_db): ...
def test_simple(): ...
async def test_uses_fixture(scope): ...
@pytest.mark.usefixtures("scope")
def test_uses_mark(): ...
@pytest.mark.usefixtures("oracle_db")
class TestLive:
    def test_class(self): ...
def test_locked(oracle_schema_locked): ...
"""
        self.assertEqual(classify("test_example.py", text), "free")
        self.assertEqual(
            {
                f.name: classify_function("test_example.py", text, f)
                for f in ast.walk(ast.parse(text))
                if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef))
                and f.name.startswith("test_")
            },
            {
                "test_simple": "unit",
                "test_uses_fixture": "free",
                "test_uses_mark": "free",
                "test_class": "free",
                "test_locked": "free",
            },
        )

    def test_renamed_fixture_and_class_autouse_are_scoped(self) -> None:
        for source in (
            '@pytest.fixture(name="scope")\ndef my_db(oracle_db): ...\ndef test_read(scope): ...',
            "class TestStore:\n    @pytest.fixture(autouse=True)\n"
            "    def setup(self,oracle_db): ...\n    def test_read(self): ...",
        ):
            with self.subTest(source=source):
                text = (
                    source
                    + """
def test_other(): ...
class TestUnit:
    @pytest.fixture(autouse=True)
    def setup(self): ...
    def test_local(self): ...
"""
                )
                self.assertEqual(classify("test_store.py", text), "free")
                self.assertEqual(
                    {
                        f.name: classify_function("test_store.py", text, f)
                        for f in ast.walk(ast.parse(text))
                        if isinstance(f, ast.FunctionDef) and f.name.startswith("test_")
                    },
                    {"test_read": "free", "test_other": "unit", "test_local": "unit"},
                )

    def test_module_fixture_or_connection(self) -> None:
        for lines in (
            'pytestmark = pytest.mark.usefixtures("oracle_db")\ndef test_read(): ...',
            "from tests import _oracle_test_db as db\ndef test_read(): db._schema_connection()",
            "from tests._oracle_test_db import _schema_connection as conn\ndef test_read(): conn()",
            "@pytest.fixture(autouse=True)\ndef setup(oracle_db): ...\ndef test_read(): ...",
            'def test_read(request): request.getfixturevalue("oracle_db")',
        ):
            with self.subTest(lines=lines):
                self.assertEqual(classify("test_read.py", lines), "free")

    def test_opt_in_through_helper_does_not_mix_environments(self) -> None:
        text = """def _needs_live():
    return os.getenv("NL2SQL_SYNTHETIC_ADB_LIVE_TEST")
def test_a(): _needs_live()
"""
        self.assertEqual(classify("test_db.py", text), "dedicated")
        with self.assertRaisesRegex(ValueError, "混在"):
            classify("test_db.py", text + "def test_b(oracle_db): ...")
        self.assertEqual(classify("test_db.py", text.replace("ADB_LIVE_TEST", "LIVE_TEST")), "free")

    def test_unknown_conditions_fail_closed(self) -> None:
        for name, text in (
            ("test_fresh_oracle_live.py", "def test_new(): ..."),
            ("test_new.py", 'def test_new(): os.getenv("NL2SQL_NEW_LIVE_TEST")'),
            (
                "test_new.py",
                "def test_a(oracle_db): ...\n"
                'def test_b(): os.environ["NL2SQL_SYNTHETIC_ADB_LIVE_TEST"]',
            ),
        ):
            with self.subTest(name=name, text=text), self.assertRaises(ValueError):
                classify(name, text)

    def test_discovery_sorted_without_import_or_silent_empty(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tests = root / "agent/backend/tests"
            (tests / "other").mkdir(parents=True)
            with self.assertRaises(ValueError):
                discover("agent", root)
            content = """raise RuntimeError("実行してはならない")
pytestmark = pytest.mark.skipif(os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1")
def test_read(): ...
"""
            for name in ("test_new.py", "other/extra_test.py", "conftest.py"):
                (tests / name).write_text(content, encoding="utf-8")
            self.assertEqual(
                discover("agent", root),
                ["tests/other/extra_test.py", "tests/test_new.py"],
            )

    def test_dedicated_and_mock_files_are_excluded(self) -> None:
        nl = set(discover("nl2sql"))
        self.assertIn("tests/test_nl2sql_name_order_oracle_live.py", nl)
        for name in (
            "test_deepsec_real_oracle_integration.py",
            "test_nl2sql_cross_schema_integration.py",
            "test_select_ai_quoted_object_list_oracle_live.py",
        ):
            self.assertNotIn(f"tests/{name}", nl)
        for name in (
            "test_nl2sql_synthetic_oracle_live.py",
            "test_nl2sql_synthetic_preview_oracle_live.py",
        ):
            self.assertIn(f"tests/{name}", nl)
            path = f"nl2sql/backend/tests/{name}"
            text = (Path(__file__).resolve().parents[2] / path).read_text(encoding="utf-8")
            self.assertEqual(
                {
                    classify_function(path, text, f)
                    for f in ast.parse(text).body
                    if isinstance(f, ast.FunctionDef) and f.name.startswith("test_")
                },
                {"free", "dedicated"},
            )
        rag = set(discover("rag"))
        self.assertIn("tests/test_query_history_retirement.py", rag)
        self.assertIn("tests/test_document_classification_restore_oracle.py", rag)
        self.assertNotIn("tests/test_config.py", rag)
        self.assertNotIn("tests/test_oracle_test_cleanup.py", rag)
        self.assertNotIn("tests/test_oracle_test_db_guard.py", rag)


if __name__ == "__main__":
    unittest.main()
