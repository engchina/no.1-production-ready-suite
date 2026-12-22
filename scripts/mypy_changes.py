"""専用 mypy が全体を扱わない Python プロジェクトで、型エラーの増加を検査する。"""

import argparse
import io
import json
import os
import subprocess
import sys
import tarfile
from collections import Counter
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory

from scripts.python_quality import PYTHON, git, paths

# 同名の app と tests が複数あるので配備単位で検査する。
FULL = {"rag/backend", "nl2sql/backend", "agent/backend", "suite/evaluation"}
# 専用の必須 job が、依存をそろえて src と tests の全件を strict で検査する共有 package。
# 軽量環境には pydantic が無く、BaseModel を継ぐ正しい class も新しい違反と数えてしまう（#7013）。
DEDICATED = FULL | {
    "platform/packages/backend_core",
    "platform/packages/system_settings_backend",
}
# 軽量環境で診断を解消済みの領域は、比較元に同じ違反が残っていても失敗させる。
CLEAN_PROJECTS = {
    Path("."),
    Path("platform/packages/ui/scripts"),
    Path("platform/scripts/tests"),
    Path("rag/services/parsers/xml_tree_json"),
    Path("rag/services/parsers/unstructured"),
    Path("rag/services/preprocess/csv_to_jsonl"),
    Path("rag/services/preprocess/excel_to_jsonl"),
    Path("rag/services/preprocess/office_to_pdf"),
    Path("rag/services/preprocess/word_to_jsonl"),
    Path(".github/scripts"),
    Path("platform/packages/enterprise_ai"),
    Path("platform/packages/evaluation_scoring"),
    Path("rag/examples/test-preprocess"),
    Path("rag/scripts"),
    Path("terraform/scripts"),
}
TOOL_INPUTS = {
    Path("scripts/mypy_changes.py"),
    Path(".github/scripts/mypy-changes.sh"),
    Path("rag/backend/uv.lock"),
}
Diagnostic = tuple[str, str, str, bytes]


def project(path: Path, configs: set[Path]) -> Path:
    for parent in path.parents:
        if parent / "pyproject.toml" in configs:
            return parent
    # tests から親の verify_stack_contract を直接 import する。
    if path.parent == Path("terraform/scripts/tests"):
        return path.parent.parent
    if path.parts[0] == "scripts":
        # scripts.foo で import するので、リポジトリ直下が探索の起点。
        return Path(".")
    return path.parent


def snapshot(tree: str, folder: Path, files: set[Path]) -> None:
    # 設定・プラグイン・仮想環境を持ち込まず、比較するソースだけを取り出す。
    data = git("--literal-pathspecs", "archive", tree, "--", *map(str, sorted(files)))
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for item in archive:
            if item.isfile() and Path(item.name) in files:
                archive.extract(item, folder, filter="data")
    if any(not (folder / file).is_file() for file in files):
        raise ValueError("比較用の Python ファイルを取り出せません")


def check(folder: Path, files: set[Path]) -> Counter[Diagnostic]:
    found: Counter[Diagnostic] = Counter()
    if not files:
        return found
    proc = subprocess.run(
        [
            sys.executable,
            "-I",
            "-m",
            "mypy",
            "--strict",
            "--config-file=",
            "--explicit-package-bases",
            "--output=json",
            "--",
            *map(str, sorted(files)),
        ],
        check=False,
        cwd=folder,
        stdout=subprocess.PIPE,
        env={**os.environ, "MYPYPATH": str(folder / "src")},
    )
    sources: dict[Path, list[bytes]] = {}
    for line in proc.stdout.splitlines():
        if not line.strip():
            continue
        entry = json.loads(line)
        if entry["severity"] != "error":
            continue
        file = Path(entry["file"])
        if file not in files:
            raise ValueError(f"検査範囲外の診断 {file}")
        if file not in sources:
            sources[file] = (folder / file).read_bytes().splitlines()
        source = sources[file]
        number = entry["line"]
        code = source[number - 1].strip() if 0 < number <= len(source) else b""
        found[str(file), entry["code"], entry["message"], code] += 1
    if proc.returncode != int(bool(found)):
        print(proc.stdout.decode(), file=sys.stderr)
        raise RuntimeError(f"mypy の実行が異常終了しました ({proc.returncode})")
    return found


def summarize(before: Counter[Diagnostic], after: Counter[Diagnostic]) -> dict[str, dict[str, int]]:
    """同じ規則で同数の増減があっても、診断を照合した後に集計する。"""
    counts = {}
    for key, entries in (
        ("before", before),
        ("resolved", before - after),
        ("added", after - before),
        ("after", after),
    ):
        rules: Counter[str] = Counter()
        for (_, rule, _, _), count in entries.items():
            rules[rule] += count
        counts[key] = dict(sorted(rules.items()))
    return counts


def inspect(base: str, full: bool, report: Path | None = None) -> int:
    if not base or not base.strip("0"):
        base = git("rev-parse", "HEAD^1").decode().strip()
    base = git("rev-parse", "--verify", "--end-of-options", f"{base}^{{commit}}").decode().strip()
    summaries = {}
    before = paths("ls-tree", "-rz", "--name-only", base)
    after = paths("ls-files", "-z")
    changes = paths("diff", "--name-only", "--no-renames", "-z", base)
    full = full or bool(changes & TOOL_INPUTS)
    configs = before | after
    groups: dict[Path, set[Path]] = {}
    for name in configs:
        if name.suffix in PYTHON:
            directory = project(name, configs)
            if str(directory) not in DEDICATED:
                groups.setdefault(directory, set()).add(name)
    failed = 0
    existing = 0
    for directory, group in sorted(groups.items()):
        if not full and directory not in CLEAN_PROJECTS and not group & changes:
            continue
        if not group & after and report is None:
            continue
        with TemporaryDirectory() as tmp:
            old, new = Path(tmp) / "old", Path(tmp) / "new"
            previous = group & before
            current = group & after
            if previous:
                snapshot(base, old, previous)
            for name in current:
                if name.is_symlink():
                    raise ValueError(f"リンクは検査できません {name}")
                target = new / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(name.read_bytes())
            result = check(new / directory, {p.relative_to(directory) for p in current})
            baseline = (
                check(old / directory, {p.relative_to(directory) for p in previous})
                if previous and (result or report is not None)
                else Counter()
            )
            if report is not None:
                summaries[str(directory)] = {
                    "files_before": len(previous),
                    "files_after": len(current),
                    "rules": summarize(baseline, result),
                }
            print(f"{directory}: {len(current)} 件、診断 {result.total()} 件")
            if directory in CLEAN_PROJECTS:
                for (path, rule, message, _), count in (result & baseline).items():
                    if rule not in ("import-not-found", "import-untyped"):
                        print(f"既存の違反 {directory / path} [{rule}] {message} ({count} 件)")
                        existing += count
            for (path, rule, message, _), count in (result - baseline).items():
                # 補助環境に全サービスの依存を入れない。専用 job の import 検査は従来どおり。
                if rule in ("import-not-found", "import-untyped"):
                    print(f"依存の要確認 {directory / path} [{rule}] {message}")
                else:
                    print(f"{directory / path} [{rule}] {message} ({count} 件)")
                    failed += count
    if report is not None:
        payload = {
            "base": base,
            "python": sys.version.split()[0],
            "mypy": version("mypy"),
            "pytest": version("pytest"),
            "all": full,
            "blocking_added": failed,
            "blocking_existing": existing,
            "projects": summaries,
        }
        with report.open("x", encoding="utf-8") as stream:
            json.dump(payload, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
    return int(bool(failed or existing))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--report", type=Path, help="規則別の増減を保存する新規 JSON ファイル")
    args = parser.parse_args()
    raise SystemExit(inspect(args.base, args.all, args.report))
