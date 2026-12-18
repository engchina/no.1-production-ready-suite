"""scripts/check-docs.py の判定を、一時ディレクトリの文書で確かめる（git・GitHub
には接続しない）。
"""

from __future__ import annotations

import datetime as dt
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location(
    "check_docs", Path(__file__).resolve().parent.parent / "check-docs.py"
)
assert spec is not None and spec.loader is not None
check_docs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check_docs)

SPEC = (
    "---\ntitle: T\nversion: 1.0.0\nstatus: approved\nowner: rag\n"
    "created: 2026-01-01\nupdated: {updated}\n---\n# T\n"
)
INDEX = "# 目次\n`rag/` `docs/` [a](rag/docs/a.md)\n"
TODAY = dt.date(2026, 12, 1)


class CheckDocsTest(unittest.TestCase):
    def run_check(self, files: dict[str, str]) -> tuple[list[str], list[str]]:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for path, text in files.items():
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text(text, encoding="utf-8")
            result: tuple[list[str], list[str]] = check_docs.analyze(root, sorted(files), TODAY)
            return result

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
            "rag/docs/decisions/D-12-x.md": "---\nid: D-12\nstatus: approved\ndecided: "
            "2026-01-01\nissue: 12\nguards:\n  - a.py\n---\n",
            "docs/knowledge/playbook/ACE-34-1.md": "---\nid: ACE-34-1\nadded: 2026-01-01\n"
            "origin_pr: 34\ncategory: ci\nhelpful: 0\nharmful: 2\n---\n",
            "rag/docs/archive/old.md": "---\nstatus: archived\n---\n" + "x\n" * 2000,
        }
        errors, _ = self.run_check(self.base(**ok))
        self.assertEqual(errors, [])
        bad = {
            "rag/docs/decisions/D-12-x.md": "---\nid: D-13\nstatus: "
            "done\ndecided: 2026-01-01\nissue: 12\n---\n",
            "docs/knowledge/playbook/ACE-34-1.md": "---\nid: ACE-34-1\nadded: 2026-01-01\n"
            "origin_pr: 34\ncategory: misc\nhelpful: -1\nharmful: 0\n---\n",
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
        doc = SPEC.format(updated="2026-11-01")
        unreferenced = "rag/docs/sub/b.md: どの Markdown からも参照されていない"
        # `rag/docs/sub/` へのリンクは、その下の文書の入口に数える。
        errors, _ = self.run_check(
            self.base(**{"rag/docs/a.md": doc + "[下の文書](./sub/)\n", "rag/docs/sub/b.md": doc})
        )
        self.assertEqual(errors, [])
        # 製品の `docs/` そのものへのリンクは浅すぎるので、入口に数えない。
        errors, _ = self.run_check(
            self.base(**{"rag/docs/a.md": doc + "[文書](./)\n", "rag/docs/sub/b.md": doc})
        )
        self.assertEqual(sum(unreferenced in e for e in errors), 1, errors)

    def test_self_link_and_archive_link_are_not_entries(self) -> None:
        doc = SPEC.format(updated="2026-11-01")
        unreferenced = "rag/docs/b.md: どの Markdown からも参照されていない"
        errors, _ = self.run_check(self.base(**{"rag/docs/b.md": doc + "[先頭へ](./b.md)\n"}))
        self.assertEqual(sum(unreferenced in e for e in errors), 1, errors)
        archived = "---\nstatus: archived\n---\n[b](../b.md) [無い](./none.md)\n"
        errors, _ = self.run_check(
            self.base(**{"rag/docs/b.md": doc, "rag/docs/archive/old.md": archived})
        )
        # 保管した文書からのリンクは入口に数えず、保管した文書の切れたリンクは失敗にしない。
        self.assertEqual(len(errors), 1, errors)
        self.assertIn(unreferenced, errors[0])

    def test_size_and_stale(self) -> None:
        head = SPEC.format(updated="2026-01-01")
        long_text = head + "x\n" * 900
        errors, notes = self.run_check(self.base(**{"rag/docs/a.md": long_text}))
        self.assertEqual(errors, [])
        self.assertEqual(len(notes), 2, notes)
        # 行数は `wc -l` と同じ: ちょうど 1,200 行は通り、1,201 行で失敗する。
        exact = head + "x\n" * (1200 - len(head.splitlines()))
        errors, _ = self.run_check(self.base(**{"rag/docs/a.md": exact}))
        self.assertEqual(errors, [])
        errors, _ = self.run_check(self.base(**{"rag/docs/a.md": exact + "x\n"}))
        self.assertEqual(errors, ["rag/docs/a.md: 1201 行（1200 行を超えたら分割する）"])
        # 分割を別の Issue で扱う文書（LARGE_DOCS）は失敗にしない。
        # 今は空なので、仕組みは値を差し替えて確かめる。
        large = "platform/docs/large.md"
        index = INDEX + f"`platform/` [large]({large})\n"
        files = self.base(
            **{
                "AGENTS.md": index,
                large: exact.replace("owner: rag", "owner: platform") + "x\n",
            }
        )
        with mock.patch.object(check_docs, "LARGE_DOCS", {large}):
            errors, _ = self.run_check(files)
        self.assertEqual(errors, [])
        errors, _ = self.run_check(files)
        self.assertEqual(errors, [f"{large}: 1201 行（1200 行を超えたら分割する）"])

    def test_impossible_date_is_a_violation(self) -> None:
        errors, notes = self.run_check(
            self.base(**{"rag/docs/a.md": SPEC.format(updated="2026-02-30")})
        )
        self.assertEqual(errors, ["rag/docs/a.md: updated は YYYY-MM-DD（今: 2026-02-30）"])
        self.assertEqual(notes, [])

    def test_top_level_directory_needs_entry(self) -> None:
        errors, _ = self.run_check(self.base(**{"suite/x.py": "", ".claude-plugin/p.json": "{}"}))
        self.assertEqual(
            errors, ["AGENTS.md: 直下の `suite/` の下で作業する前に読む文書が表に無い"]
        )


if __name__ == "__main__":
    unittest.main()
