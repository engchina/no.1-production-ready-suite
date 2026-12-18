#!/usr/bin/env python3
"""文書の先頭の項目・リンク・大きさ・目次を確かめる（#6139。基準は \
docs/agents/knowledge.md と change-control.md）。

使い方:
  scripts/check-docs.py check  [<repo の直下>]   # 違反があれば \
1 で終わる（CI の Docs check と pre-commit）
  scripts/check-docs.py report [<repo の直下>]   # 月次の確認の一覧を Markdown で出す（常に 0）

対象は git が管理する Markdown。`docs/` の下の文書を種類に分け、
種類ごとに先頭の項目（front matter）を確かめる。
  - 仕様の文書（下のどれでもない `docs/` の下の文書）: title /
  version（x.y.z）/ status（draft・review・approved）/
    owner（platform・rag・nl2sql・agent・suite）/ created / updated（YYYY-MM-DD）
  - 決定（`docs/decisions/D-<番号>-*.md`）: id（ファイル名の D-<番号>）
  / status（approved・superseded）/ decided / issue
  - 知見（`docs/knowledge/playbook/ACE-<PR>-<連番>.md`）: id /
  added / origin_pr / category / helpful / harmful
  - 保管（`docs/archive/` の下。README.md を除く）: status: archived
利用者向けの手引き（`docs/manuals/`）・記事（`docs/qiita/`）・Issue
ごとの更新手順（`docs/deployment/updates/`）は
先頭の項目を求めない。

check が失敗にするもの: 先頭の項目の違反、切れた相対リンク、1,200
行を超える文書（保管と LARGE_DOCS を除く）、
どの Markdown からも参照されない仕様の文書（自分自身と保管した文書からのリンクは数えない）、
root の AGENTS.md の表に入口の無い直下のディレクトリ。
report は加えて、800 行を超える文書と、updated から 6 か月を超えた文書を出す。
"""

from __future__ import annotations

import datetime as dt
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

SPEC_STATUS = {"draft", "review", "approved"}
OWNERS = {"platform", "rag", "nl2sql", "agent", "suite"}
CATEGORIES = {"rag", "nl2sql", "agent", "platform", "ui", "ci", "deploy", "process"}
SPLIT_AT = 1200
SUGGEST_AT = 800
STALE_DAYS = 183
# 1,200 行を超えているが、分割を別の Issue で扱う文書（足さない。分割したら外す）。
# platform のデザインシステムの 2 つは #6157 で分けたので、今は空。
LARGE_DOCS: set[str] = set()
SEMVER = re.compile(r"^\d+\.\d+\.\d+$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def parse_date(value: str) -> dt.date | None:
    """YYYY-MM-DD の実在する日付。形が違う・実在しない日付（02-30 など）は None。"""
    if not DATE.match(value):
        return None
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        return None


LINK = re.compile(r"\]\(([^)\s]+?)(?:#[^)]*)?\)")
FENCE = re.compile(r"^(```|~~~)")


def kind_of(path: str) -> str | None:
    """文書の種類。先頭の項目を求めない文書は None。"""
    parts = path.split("/")
    if "docs" not in parts[:-1] or not path.endswith(".md"):
        return None
    below = parts[parts.index("docs") + 1 :]
    if below[0] in {"manuals", "qiita"}:
        return None
    if below[:2] == ["deployment", "updates"]:
        # Issue ごとの更新手順の記録（1 Issue 1 ファイル）。題・担当・日付は Issue と git が持つ。
        return None
    name = below[-1]
    if below[0] == "archive":
        return None if name == "README.md" else "archive"
    if below[0] == "decisions" and re.match(r"^D-\d+", name):
        return "decision"
    if below[:2] == ["knowledge", "playbook"] and name.startswith("ACE-"):
        return "playbook"
    return "spec"


def front_matter(text: str) -> dict[str, str] | None:
    """先頭の `---` から `---` までの `key: value`（一覧の行は読まない）。無ければ None。"""
    lines = text.split("\n")
    if not lines or lines[0].strip() != "---":
        return None
    fields: dict[str, str] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            return fields
        match = re.match(r"^([A-Za-z_]+):\s*(.*)$", line)
        if match:
            fields[match.group(1)] = match.group(2).strip().strip("\"'")
    return None


def check_front_matter(path: str, text: str) -> list[str]:
    kind = kind_of(path)
    if kind is None:
        return []
    fields = front_matter(text)
    if fields is None:
        return [f"{path}: 先頭の項目（--- で囲んだ front matter）が無い（種類: {kind}）"]
    errors: list[str] = []

    def need(key: str, ok: Callable[[str], object], hint: str) -> None:
        value = fields.get(key, "")
        if not value or not ok(value):
            errors.append(f"{path}: {key} は {hint}（今: {value or '無し'}）")

    def date(value: str) -> bool:
        return parse_date(value) is not None

    def number(value: str) -> bool:
        return value.isdigit()

    name = path.rsplit("/", 1)[-1]
    if kind == "spec":
        need("title", lambda v: True, "文書の名前")
        need("version", SEMVER.match, "x.y.z")
        need("status", SPEC_STATUS.__contains__, " / ".join(sorted(SPEC_STATUS)))
        need("owner", OWNERS.__contains__, " / ".join(sorted(OWNERS)))
        need("created", date, "YYYY-MM-DD")
        need("updated", date, "YYYY-MM-DD")
    elif kind == "decision":
        expected = re.match(r"^(D-\d+)", name).group(1)  # type: ignore[union-attr]
        need("id", lambda v: v == expected, f"ファイル名と同じ {expected}")
        need("status", {"approved", "superseded"}.__contains__, "approved / superseded")
        need("decided", date, "YYYY-MM-DD")
        need("issue", number, "Issue の番号")
    elif kind == "playbook":
        expected = name[: -len(".md")]
        need("id", lambda v: v == expected, f"ファイル名と同じ {expected}")
        need("added", date, "YYYY-MM-DD")
        need("origin_pr", number, "PR の番号")
        need("category", CATEGORIES.__contains__, " / ".join(sorted(CATEGORIES)))
        need("helpful", number, "0 以上の整数")
        need("harmful", number, "0 以上の整数")
    elif kind == "archive":
        need("status", lambda v: v == "archived", "archived")
    return errors


def links_of(text: str) -> list[str]:
    """本文の相対リンクの先（コードの囲みの中と URL は除く）。"""
    targets: list[str] = []
    fenced = False
    for line in text.split("\n"):
        if FENCE.match(line.strip()):
            fenced = not fenced
            continue
        if fenced:
            continue
        for target in LINK.findall(re.sub(r"`[^`]*`", "", line)):
            if not re.match(r"^[a-z][a-z0-9+.-]*:", target) and not target.startswith("#"):
                targets.append(target)
    return targets


def normalize(path: str) -> str:
    parts: list[str] = []
    for part in path.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            if parts:
                parts.pop()
            continue
        parts.append(part)
    return "/".join(parts)


def analyze(root: Path, files: list[str], today: dt.date) -> tuple[list[str], list[str]]:
    """(check の違反, report だけに出す注意) を返す。files は git が管理するすべてのファイル。"""
    tracked = set(files)
    directories = {"/".join(f.split("/")[:i]) for f in files for i in range(1, f.count("/") + 1)}
    markdown = [f for f in files if f.endswith(".md")]
    errors: list[str] = []
    notes: list[str] = []
    linked: set[str] = set()
    texts: dict[str, str] = {}
    for path in markdown:
        full = root / path
        if not full.is_file():
            continue
        text = full.read_text(encoding="utf-8", errors="replace")
        texts[path] = text
        errors += check_front_matter(path, text)
        for target in links_of(text):
            dest = normalize(
                target if target.startswith("/") else f"{Path(path).parent.as_posix()}/{target}"
            )
            if dest in tracked or dest in directories or dest == "":
                # 自分自身へのリンクと、保管した文書からのリンクは、入口に数えない。
                if dest != path and kind_of(path) != "archive":
                    linked.add(dest)
            elif kind_of(path) != "archive":
                errors.append(f"{path}: リンクの先が無い（{target}）")

    for path, text in texts.items():
        kind = kind_of(path)
        if kind is None:
            continue
        lines = len(text.splitlines())  # `wc -l` と同じ数え方（末尾の改行を 1 行に数えない）
        if kind != "archive":
            if lines > SPLIT_AT and path not in LARGE_DOCS:
                errors.append(f"{path}: {lines} 行（{SPLIT_AT} 行を超えたら分割する）")
            elif lines > SUGGEST_AT:
                notes.append(f"{path}: {lines} 行（{SUGGEST_AT} 行を超えたら分割を勧める）")
        if kind == "spec":
            # ディレクトリへのリンク（例: deployment/updates/）は、その下の文書の入口として数える。
            covered = path in linked or any(
                path.startswith(d + "/") for d in linked if d in directories and d.count("/") >= 2
            )
            if not covered:
                errors.append(
                    f"{path}: どの Markdown からも参照されていない（その領域の AGENTS.md "
                    "の表・製品の docs/README.md・親の文書のどれかに足す）"
                )
            updated = (front_matter(text) or {}).get("updated", "")
            updated_on = parse_date(updated)
            if updated_on and (today - updated_on).days > STALE_DAYS:
                notes.append(
                    f"{path}: updated {updated} から 6 か月を超えた（保管するか、"
                    "内容を確かめて updated を直す）"
                )

    index = texts.get("AGENTS.md", "")
    for top in sorted({f.split("/", 1)[0] for f in files if "/" in f}):
        if top.startswith(".") and top != ".github":
            continue
        if f"`{top}/`" not in index:
            errors.append(f"AGENTS.md: 直下の `{top}/` の下で作業する前に読む文書が表に無い")
    return errors, notes


def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] not in {"check", "report"}:
        print(__doc__.split("\n\n")[1], file=sys.stderr)
        return 2
    root = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parent.parent
    files = subprocess.run(
        ["git", "-C", str(root), "-c", "core.quotepath=off", "ls-files"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.splitlines()
    errors, notes = analyze(root, files, dt.date.today())
    if sys.argv[1] == "check":
        for line in errors:
            print(f"NG: {line}")
        print(f"check-docs: 違反 {len(errors)} 件")
        return 1 if errors else 0
    print(f"## 文書の月次の確認（{dt.date.today().isoformat()}）\n")
    print(
        "基準は `docs/agents/knowledge.md`「文書の大きさと保管」。違反 "
        f"{len(errors)} 件、注意 {len(notes)} 件。\n"
    )
    for title, items in (
        ("違反（`scripts/check-docs.py check` が失敗にする）", errors),
        ("注意", notes),
    ):
        print(f"### {title}\n")
        print("\n".join(f"- {item}" for item in items) if items else "なし")
        print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
