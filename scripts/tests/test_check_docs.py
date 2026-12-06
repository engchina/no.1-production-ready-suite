"""scripts/check-docs.py の判定を、一時ディレクトリの文書で確かめる（git・GitHub には接続しない）。"""

from __future__ import annotations

import datetime as dt
import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "check_docs", Path(__file__).resolve().parent.parent / "check-docs.py"
)
check_docs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check_docs)

SPEC = "---\ntitle: T\nversion: 1.0.0\nstatus: approved\nowner: rag\ncreated: 2026-01-01\nupdated: {updated}\n---\n# T\n"
INDEX = "# 目次\n`rag/` `docs/` [a](rag/docs/a.md)\n"
TODAY = dt.date(2026, 12, 1)


class CheckDocsTest(unittest.TestCase):
    def run_check(self, files: dict[str, str]) -> tuple[list[str], list[str]]:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for path, text in files.items():
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text(text, encoding="utf-8")
            return check_docs.analyze(root, sorted(files), TODAY)

    def base(self, **extra: str) -> dict[str, str]:
        return {"AGENTS.md": INDEX, "rag/docs/a.md": SPEC.format(updated="2026-11-01"), **extra}

    def test_valid_documents_pass(self) -> None:
        errors, notes = self.run_check(self.base())
        self.assertEqual((errors, notes), ([], []))

    def test_spec_front_matter(self) -> None:
        errors, _ = self.run_check(self.base(**{"rag/docs/a.md": "# T\n"}))
        self.assertTrue(any("先頭の項目" in e for e in errors), errors)
        bad = (
            SPEC.format(updated="2026/11/01")
            .replace("1.0.0", "v1")
            .replace("owner: rag", "owner: someone")
        )
        errors, _ = self.run_check(self.base(**{"rag/docs/a.md": bad}))
        self.assertEqual(sum("rag/docs/a.md: " in e for e in errors), 3, errors)

    def test_manuals_need_no_front_matter(self) -> None:
        errors, _ = self.run_check(
            self.base(
                **{
                    "rag/docs/manuals/x/guide.md": "# 手引き\n",
                    "rag/docs/deployment/updates/12-x.md": "# 更新手順\n",
                }
            )
        )
        self.assertEqual(errors, [])

    def test_decision_playbook_archive(self) -> None:
        ok = {
            "rag/docs/decisions/D-12-x.md": "---\nid: D-12\nstatus: approved\ndecided: 2026-01-01\nissue: 12\nguards:\n  - a.py\n---\n",
            "docs/knowledge/playbook/ACE-34-1.md": "---\nid: ACE-34-1\nadded: 2026-01-01\norigin_pr: 34\ncategory: ci\nhelpful: 0\nharmful: 2\n---\n",
            "rag/docs/archive/old.md": "---\nstatus: archived\n---\n" + "x\n" * 2000,
        }
        errors, _ = self.run_check(self.base(**ok))
        self.assertEqual(errors, [])
        bad = {
            "rag/docs/decisions/D-12-x.md": "---\nid: D-13\nstatus: done\ndecided: 2026-01-01\nissue: 12\n---\n",
            "docs/knowledge/playbook/ACE-34-1.md": "---\nid: ACE-34-1\nadded: 2026-01-01\norigin_pr: 34\ncategory: misc\nhelpful: -1\nharmful: 0\n---\n",
            "rag/docs/archive/old.md": "# 古い文書\n",
        }
        errors, _ = self.run_check(self.base(**bad))
        self.assertEqual(len(errors), 5, errors)

    def test_broken_link_and_unreferenced(self) -> None:
        files = self.base(
            **{
                "rag/docs/b.md": SPEC.format(updated="2026-11-01")
                + "[無い](./none.md) `[code](x.md)`\n"
            }
        )
        errors, _ = self.run_check(files)
        self.assertEqual(sum("リンクの先が無い（./none.md）" in e for e in errors), 1, errors)
        self.assertEqual(
            sum("rag/docs/b.md: どの Markdown からも参照されていない" in e for e in errors),
            1,
            errors,
        )
        self.assertEqual(len(errors), 2, errors)

    def test_directory_link_covers_documents_below(self) -> None:
        files = self.base(
            **{
                "rag/docs/a.md": SPEC.format(updated="2026-11-01")
                + "[更新手順](./deployment/updates/)\n"
            }
        )
        files["rag/docs/deployment/updates/1-x.md"] = SPEC.format(updated="2026-11-01")
        errors, _ = self.run_check(files)
        self.assertEqual(errors, [])

    def test_size_and_stale(self) -> None:
        long_text = SPEC.format(updated="2026-01-01") + "x\n" * 900
        errors, notes = self.run_check(self.base(**{"rag/docs/a.md": long_text}))
        self.assertEqual(errors, [])
        self.assertEqual(len(notes), 2, notes)
        errors, _ = self.run_check(self.base(**{"rag/docs/a.md": long_text + "x\n" * 400}))
        self.assertTrue(any("1200 行を超えたら分割する" in e for e in errors), errors)

    def test_top_level_directory_needs_entry(self) -> None:
        errors, _ = self.run_check(self.base(**{"suite/x.py": "", ".claude-plugin/p.json": "{}"}))
        self.assertEqual(
            errors, ["AGENTS.md: 直下の `suite/` の下で作業する前に読む文書が表に無い"]
        )


if __name__ == "__main__":
    unittest.main()
