"""Python 検査の境界と実際の Ruff の結果を確かめる（#6882）。"""

import unittest
from pathlib import Path

from scripts import python_quality as quality

PROJECT = Path("example/pyproject.toml")
CONFIG = b"""
[tool.ruff]
target-version = "py312"
line-length = 100
[tool.ruff.lint]
select = ["E", "F", "I", "UP", "B", "SIM"]
[tool.mypy]
python_version = "3.12"
strict = true
"""


class PolicyTests(unittest.TestCase):
    def test_standard(self) -> None:
        self.assertFalse(quality.check_config(PROJECT, b"", CONFIG))

    def test_no_weaker_checks(self) -> None:
        for bad in (
            CONFIG.replace(b"100", b"120"),
            CONFIG.replace(b"py312", b"py311"),
            CONFIG.replace(b', "I"', b""),
            CONFIG.replace(b"[tool.mypy]", b'ignore = ["F401"]\n[tool.mypy]'),
            CONFIG.replace(b"true", b"false"),
            CONFIG + b"ignore_missing_imports = true",
            CONFIG + b'disable_error_code = ["arg-type"]',
            CONFIG + b'untyped_calls_exclude = ["example"]',
            CONFIG + b'[[tool.mypy.overrides]]\nmodule = ["example"]\nignore_errors = true',
            CONFIG + b'[tool.ruff.lint.per-file-ignores]\n"file.py" = ["F401"]',
            CONFIG.split(b"[tool.mypy]")[0],
        ):
            with self.subTest(bad=bad):
                self.assertTrue(quality.check_config(PROJECT, CONFIG, bad))

    def test_expand_partial_type_checks(self) -> None:
        partial = CONFIG.replace(
            b"strict = true",
            b'files = ["first"]\nfollow_imports = "silent"\ncheck_untyped_defs = true',
        )
        wider = partial.replace(b'["first"]', b'["first", "second"]').replace(b"silent", b"normal")
        self.assertFalse(quality.check_config(PROJECT, partial, wider))
        self.assertTrue(quality.check_config(PROJECT, wider, partial))
        previous = partial + b"\nwarn_return_any = true"
        self.assertTrue(quality.check_config(PROJECT, previous, partial))
        self.assertTrue(quality.check_config(PROJECT, partial, CONFIG))
        self.assertTrue(quality.check_config(PROJECT, partial, partial.split(b"check_untyped")[0]))

    def test_config_deletion_is_allowed_only_with_the_whole_project(self) -> None:
        config = Path("app/pyproject.toml")
        kept = {Path("app/src/x.py"), Path("other/y.py")}
        self.assertTrue(quality.config_removed_from_kept_code(config, kept))
        self.assertFalse(quality.config_removed_from_kept_code(config, {Path("other/y.py")}))

    def test_reduce_exceptions(self) -> None:
        extended = CONFIG + b'untyped_calls_exclude = ["example"]'
        self.assertFalse(quality.check_config(PROJECT, extended, CONFIG))

    def test_ignore_example_text(self) -> None:
        self.assertFalse(quality.exemptions(b'x = "# noqa: F401"\n'))
        self.assertFalse(quality.exemptions(b'x = """\n# type: ignore\n"""\n'))

    def test_directives(self) -> None:
        for note in (
            "# noqa: F401",
            "# NOQA",
            "# type: ignore[attr-defined]",
            "# mypy: ignore-errors",
            "# ruff: noqa",
            "# fmt: off",
            "# isort: skip",
        ):
            with self.subTest(note=note):
                self.assertEqual(quality.exemptions(note.encode()).total(), 1)

    def test_directive_cannot_move_to_different_code_or_multiply(self) -> None:
        old = b"import sys  # noqa: F401\n"
        path = Path("sample.py")
        self.assertFalse(quality.check_python(path, old, b"\n" + old, False))
        self.assertTrue(quality.check_python(path, old, old * 2, False))
        self.assertTrue(quality.check_python(path, old, old.replace(b"sys", b"os"), False))

    def test_ruff_executable(self) -> None:
        path = Path("scripts/example.py")
        old = b"import sys\n"
        self.assertFalse(quality.check_python(path, old, b"# sample\n" + old, True))
        self.assertFalse(quality.check_python(path, old, b"x = 1\n", True))
        self.assertTrue(quality.check_python(path, old, old + b"import os\n", True))
        self.assertTrue(quality.check_python(path, b"", b"x=1\n", True))
        self.assertTrue(quality.check_python(path, b"", b"print(missing)\n", True))

    def test_coverage(self) -> None:
        self.assertTrue(quality.has_full_lint(Path("rag/backend/util.py")))
        self.assertTrue(quality.has_full_lint(Path("rag/services/parser.py")))
        self.assertFalse(quality.has_full_lint(Path("rag/backend_other/util.py")))
        self.assertFalse(quality.has_full_lint(Path("platform/packages/ui/scripts/file.py")))
