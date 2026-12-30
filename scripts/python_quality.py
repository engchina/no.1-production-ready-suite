"""Python の検査設定と変更ファイルを監査する（#6882）。"""

import argparse
import io
import json
import re
import subprocess
import tokenize
import tomllib
from collections import Counter
from pathlib import Path
from typing import Any

# 独立して配備するパッケージには外側の設定を継承させず、実効値を照合する。
RULES = {"E", "F", "I", "UP", "B", "SIM"}
DIRECTIVE = re.compile(r"#\s*(?:type:\s*ignore|noqa\b|(?:ruff|flake8|mypy|fmt|isort)\s*:)", re.I)
CONFIG = {"pyproject.toml", "ruff.toml", ".ruff.toml", "mypy.ini", ".mypy.ini", "setup.cfg"}
PYTHON = {".py", ".pyi"}


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args])


def paths(*args: str) -> set[Path]:
    return {Path(p.decode()) for p in git(*args).split(b"\0") if p}


def exemptions(data: bytes) -> Counter[tuple[str, str]]:
    """説明文やテストの入力に含まれる文字列を数えない。"""
    return Counter(
        (token.line[: token.start[1]].strip(), token.string.strip())
        for token in tokenize.tokenize(io.BytesIO(data).readline)
        if token.type == tokenize.COMMENT and DIRECTIVE.search(token.string)
    )


def config(path: Path, data: bytes) -> dict[str, Any]:
    if not data:
        return {}
    if path.name == "pyproject.toml":
        return dict(tomllib.loads(data.decode()).get("tool", {}))
    if path.name == "ruff.toml":
        return {"ruff": tomllib.loads(data.decode())}
    raise ValueError(f"{path}: 個別の設定ファイルによる上書きはできません")


def check_config(path: Path, old: bytes, new: bytes) -> list[str]:
    if path.name == "setup.cfg" and not re.search(rb"(?im)^\s*\[mypy(?:-|\])", new):
        return []
    before, current = config(path, old), config(path, new)
    errors = []
    ruff = dict(current.get("ruff", {}))
    lint = dict(ruff.pop("lint", {}))
    allowed = before.get("ruff", {}).get("lint", {}).get("per-file-ignores", {})
    for pattern, codes in lint.pop("per-file-ignores", {}).items():
        if set(codes) - set(allowed.get(pattern, [])):
            errors.append("Ruff のファイル別除外の追加")
    # rag_engine はプロンプトを含む既存の 140 桁設定を維持する（#1590）。
    width = 140 if path == Path("rag/packages/rag_engine/pyproject.toml") else 100
    fmt = {
        "quote-style": "double",
        "indent-style": "space",
        "skip-magic-trailing-comma": False,
        "line-ending": "auto",
    }
    if (
        set(lint.pop("select", [])) != RULES
        or lint
        or ruff.pop("target-version", None) != "py312"
        or ruff.pop("line-length", None) != width
        or ruff.keys() - {"format"}
        or (fmt | ruff.get("format", {})) != fmt
    ):
        errors.append("Ruff の共通設定に不一致")
    mypy = current.get("mypy", {})
    previous = before.get("mypy", {})
    if previous or mypy:
        # 引数なしで mypy を使う既存プロジェクトは対象を追加できる。
        if "files" in previous and not set(previous["files"]).issubset(mypy.get("files", [])):
            errors.append("mypy の files の縮小")
        # 個別除外の削除と、follow_imports の既定値 normal への復帰は許す。
        removed = (
            previous.keys() - mypy.keys() - {"overrides", "untyped_calls_exclude", "follow_imports"}
        )
        if mypy.get("strict") is True:
            removed.discard("check_untyped_defs")
        for key in sorted(removed):
            errors.append(f"mypy の {key} の削除")
        if mypy.get("python_version") != "3.12" or (
            mypy.get("strict") is not True and (previous.get("strict") or "files" not in previous)
        ):
            errors.append("mypy の対象または strict の緩和")
        for key, value in mypy.items():
            if key in {"python_version", "strict", "plugins"}:
                continue
            if key == "files" and "files" in previous:
                continue
            if key == "follow_imports" and value == "normal":
                continue
            if key == "check_untyped_defs" and value is True:
                continue
            # 既存の個別除外は減らせるが、新設・拡大には検査方針の変更が必要。
            if key in {"overrides", "untyped_calls_exclude"}:
                if any(item not in previous.get(key, []) for item in value):
                    errors.append(f"mypy の {key} の追加")
            elif value != previous.get(key):
                errors.append(f"mypy の {key} の変更")
        if mypy.get("plugins", []) != previous.get("plugins", []) and previous:
            errors.append("mypy のプラグインの変更")
    return [f"{path}: {error}" for error in errors]


def ruff_result(path: Path, data: bytes) -> tuple[Counter[tuple[str, bytes]], bool]:
    # 既存の CI と別に、補助スクリプトにも同じ規則を明示して適用する。
    def run(*args: str) -> subprocess.CompletedProcess[bytes]:
        proc = subprocess.run(
            [
                "ruff",
                *args,
                "--config",
                "platform/scripts/ruff.toml",
                "--stdin-filename",
                str(path),
                "-",
            ],
            input=data,
            stdout=subprocess.PIPE,
        )
        if proc.returncode not in (0, 1):
            proc.check_returncode()
        return proc

    lines = [*data.splitlines(), b""]
    issues = Counter(
        (item["code"], lines[item["location"]["row"] - 1].strip())
        for item in json.loads(run("check", "--output-format=json").stdout)
    )
    return issues, run("format", "--check").returncode == 0


def check_python(path: Path, old: bytes, new: bytes, extra: bool) -> list[str]:
    errors = []
    if added := exemptions(new) - exemptions(old):
        errors.append(f"検査抑制コメントの追加 {added.total()} 件")
    if extra:
        issues, formatted = ruff_result(path, new)
        prior, was_formatted = ruff_result(path, old) if old else (Counter(), True)
        for code, _ in issues - prior:
            errors.append(f"新規 Ruff 違反 {code}")
        if not formatted and was_formatted:
            errors.append("ruff format が必要")
    return [f"{path}: {error}" for error in errors]


INDEPENDENT = ("rag/services/", "rag/packages/", "platform/scripts/")


def has_full_lint(path: Path) -> bool:
    """CI で既に Ruff を実行する範囲。新規のパッケージは差分検査に含める。"""
    return str(path).startswith(
        INDEPENDENT
        + (
            "agent/backend/",
            "rag/backend/",
            "nl2sql/backend/",
            "platform/packages/backend_core/",
            "platform/packages/system_settings_backend/",
            "platform/packages/anthropic_messages/",
            "platform/packages/enterprise_ai/",
            "platform/packages/evaluation_scoring/",
        )
    )


def config_removed_from_kept_code(path: Path, tracked: set[Path]) -> bool:
    """検査設定だけを消したか。プロジェクトごと消して下にファイルが残らなければ違反にしない。"""
    return any(item.is_relative_to(path.parent) for item in tracked)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args()
    base = args.base
    if not base or not base.strip("0"):
        # 手動実行や新規ブランチでは直前の commit と比較する。
        base = git("rev-parse", "HEAD^1").decode().strip()
    tracked = paths("ls-files", "-z")
    previous = paths("ls-tree", "-rz", "--name-only", base)
    changed = set(args.files) or paths("diff", "--no-renames", "--name-only", "-z", base)
    errors = []
    independent = []
    inspected = 0
    configs = 0
    for path in sorted(tracked | previous):
        is_config = path.name in CONFIG
        if args.files and path not in changed:
            continue
        if not is_config and (path.suffix not in PYTHON or path not in changed):
            continue
        if path not in tracked:
            if is_config and config_removed_from_kept_code(path, tracked):
                errors.append(f"{path}: 検査設定の削除")
            continue
        if path.is_symlink():
            errors.append(f"{path}: 検査対象のリンク")
            continue
        new = path.read_bytes()
        old = git("show", f"{base}:{path}") if path in previous else b""
        if is_config:
            configs += 1
            try:
                errors.extend(check_config(path, old, new))
            except (ValueError, TypeError, AttributeError):
                errors.append(f"{path}: 不正な設定または別ファイルによる上書き")
        else:
            # 独立サービスの依存を導入せず、CI と同じ版でステージしたファイルを検査する。
            if args.files and str(path).startswith(INDEPENDENT):
                independent.append(str(path))
            full = has_full_lint(path)
            errors.extend(check_python(path, old, new, not full))
            inspected += 1
    if independent:
        for command in (["check"], ["format", "--check"]):
            if subprocess.run(["ruff", *command, "--", *independent]).returncode:
                errors.append(f"ruff {command[0]} の違反")
    print(f"設定 {configs} 件、Python の変更 {inspected} ファイル、違反 {len(errors)} 件")
    for error in errors:
        print(error)
    return int(bool(errors))


if __name__ == "__main__":
    raise SystemExit(main())
