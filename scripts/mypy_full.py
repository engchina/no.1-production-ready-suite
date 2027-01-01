"""専用の全件検査がない Python 配備単位を、依存と型情報をそろえて検査する。"""

import argparse
import os
import subprocess
from pathlib import Path

from scripts.mypy_changes import FULL, project
from scripts.python_quality import PYTHON, paths

ROOT = Path(__file__).resolve().parents[1]
STUBS = Path("scripts/mypy_stubs")
ENGINE = Path("rag/packages/rag_engine")
PARSERS = Path("rag/services/parsers")
PACKAGES = Path("platform/packages")
# 独立したスクリプトと、利用先で有効になる任意依存だけを検査環境に追加する。
EXTRAS = {
    Path("docs/manuals/tools"): ("pillow==13.0.0",),
    Path("platform/deploy"): ("oracledb==4.0.2",),
    Path("terraform/stack/paf"): ("oracledb==3.3.0",),
    ENGINE: ("anthropic==2.18.0",),
    Path("rag/packages/rag_parser_core"): (
        "anthropic==2.18.0",
        "unstructured==0.27.40",
        "markdown-it-py==4.2.0",
    ),
}


def targets(files: set[Path]) -> dict[Path, list[str]]:
    groups: dict[Path, list[str]] = {}
    for path in sorted(files):
        if path.suffix not in PYTHON:
            continue
        directory = STUBS if STUBS in path.parents else project(path, files)
        if str(directory) not in FULL:
            groups.setdefault(directory, []).append(str(path.relative_to(directory)))
    return groups


def shard(directory: Path) -> str:
    if directory in (ENGINE, PARSERS / "docling"):
        return "engine"
    if directory in (PARSERS / "unstructured", Path("rag/packages/rag_parser_core")):
        return "parser"
    return "other"


def check(directory: Path, files: list[str]) -> int:
    folder = ROOT / directory
    search = [ROOT / STUBS, folder / "src"]
    if (
        directory not in (ENGINE, Path("rag/services/preprocess/word_to_jsonl"))
        and (folder / "tests").is_dir()
    ):
        search.append(folder / "tests")
    if directory == Path("."):
        search.append(ROOT / ".github/scripts")
    if directory == Path("platform/scripts/tests"):
        search.append(folder.parent)
    if directory in (ENGINE, Path("rag/packages/rag_parser_core")):
        search.extend(
            [
                ROOT / PACKAGES / "anthropic_messages/src",
                ROOT / PACKAGES / "enterprise_ai/src",
            ]
        )
    shared = directory in (
        Path("platform/scripts"),
        Path("platform/templates/backend-service"),
    )
    if shared:
        search.append(ROOT / PACKAGES / "backend_core/src")

    command = ["uv", "run", "--isolated", "--python", "3.12"]
    if shared:
        command.extend(
            [
                "--project",
                str(ROOT / PACKAGES / "backend_core"),
                "--locked",
                "--all-extras",
            ]
        )
    elif (folder / "uv.lock").is_file():
        command.extend(["--locked", "--all-extras"])
    else:
        command.append("--no-project")
    command.extend(
        [
            "--with-requirements",
            str(ROOT / "scripts/mypy-stubs.txt"),
            "--with",
            "pytest==9.1.1",
        ]
    )
    for dep in EXTRAS.get(directory, ()):
        command.extend(["--with", dep])
    config = ""
    if shared or directory in (
        PACKAGES / "backend_core",
        PACKAGES / "system_settings_backend",
    ):
        config = str(ROOT / "scripts/mypy-pydantic.ini")
    command.extend(
        [
            "python",
            "-I",
            "-m",
            "mypy",
            "--strict",
            "--no-incremental",
            "--explicit-package-bases",
            f"--config-file={config}",
            "--",
            *files,
        ]
    )
    env = dict(os.environ, MYPYPATH=os.pathsep.join(map(str, search)))
    print(f"{directory}: {len(files)} 件", flush=True)
    return subprocess.run(command, cwd=folder, env=env, check=False).returncode


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shard", choices=["engine", "parser", "other"])
    args = parser.parse_args()
    groups = targets(paths("ls-files", "-z"))
    results = [
        check(p, files) for p, files in groups.items() if not args.shard or shard(p) == args.shard
    ]
    return int(not results or any(results))


if __name__ == "__main__":
    raise SystemExit(main())
