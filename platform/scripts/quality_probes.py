"""実際の変更ファイル検査と型検査で、合成した正例・違反例を検証する。

リポジトリのルートで python3 platform/scripts/quality_probes.py rag/frontend
のように実行する。依存は CI と同じものを事前に用意する。
ローカルでは --pre-commit を付けてフックの対象パスの判定も含めて測れる。
"""

import argparse
import json
import os
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
PRODUCTS = ("rag", "nl2sql", "agent")
FRONTENDS = [f"{product}/frontend" for product in PRODUCTS] + [
    "platform/packages/ui",
    "platform/packages/system-settings",
]
BACKENDS = [f"{product}/backend" for product in PRODUCTS]


def check(
    name: str,
    directory: Path,
    command: list[str],
    expected: str = "",
    *,
    failure_code: int = 1,
) -> None:
    """設定不備や実行環境の失敗を、違反の検出として数えない。"""
    start = time.monotonic()
    result = subprocess.run(
        command,
        cwd=directory,
        env={**os.environ, "NO_COLOR": "1"},
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=120,
        check=False,
    )
    elapsed = time.monotonic() - start
    if result.returncode != (failure_code if expected else 0) or expected not in result.stdout:
        raise RuntimeError(
            f"{name}: exit={result.returncode}, expected={expected!r}\n{result.stdout}"
        )
    print(f"{name}: {expected or 'OK'} ({elapsed:.3f}s)", flush=True)


def lint_command(source: Path, *, pre_commit: bool) -> list[str]:
    path = str(source.relative_to(ROOT))
    python = source.suffix == ".py"
    if pre_commit:
        hook = "ruff-check" if python else "frontend-lint"
        return ["pre-commit", "run", hook, "--files", path]
    script = "ruff" if python else "frontend"
    return ["bash", f".github/scripts/pre-commit-{script}.sh", path]


def frontend(project: Path, *, pre_commit: bool) -> None:
    with TemporaryDirectory(dir=project / "src", prefix="quality_probe_") as temp:
        folder = Path(temp)
        ts = folder / "example.ts"
        css = folder / "example.css"
        ts_hook = lint_command(ts, pre_commit=pre_commit)
        css_hook = lint_command(css, pre_commit=pre_commit)
        ts.write_text("export const count: number = 1;\n")
        css.write_text(".sample { display: block; }\n")
        check("ESLint 正例", ROOT, ts_hook)
        check("Stylelint 正例", ROOT, css_hook)
        # TypeScript の未定義名は型検査の対象なので、lint 固有の違反を使う。
        ts.write_text("debugger;\n")
        check("ESLint 違反例", ROOT, ts_hook, "no-debugger")
        css.write_text(".sample {}\n")
        check("Stylelint 違反例", ROOT, css_hook, "block-no-empty")
        config = folder / "tsconfig.json"
        config.write_text(json.dumps({"extends": "../../tsconfig.json", "include": [ts.name]}))
        base = ROOT / "platform" if project.parent == ROOT / "platform" / "packages" else project
        compiler = base / "node_modules/@typescript/native/bin/tsc"
        tsc = ["node", str(compiler), "--noEmit", "-p", str(config)]
        ts.write_text("export const count: number = 1;\n")
        check("TypeScript 正例", project, tsc)
        ts.write_text('export const count: number = "one";\n')
        check("TypeScript 違反例", project, tsc, "TS2322", failure_code=2)


def backend(project: Path, *, pre_commit: bool) -> None:
    with TemporaryDirectory(dir=project, prefix="quality_probe_") as temp:
        source = Path(temp) / "example.py"
        hook = lint_command(source, pre_commit=pre_commit)
        mypy = ["uv", "run", "--frozen", "mypy", str(source.relative_to(project))]
        source.write_text("count: int = 1\n")
        check("Ruff 正例", ROOT, hook)
        check("mypy 正例", project, mypy)
        source.write_text("count=1\n")
        check("Ruff 整形違反", ROOT, hook, "would be reformatted")
        source.write_text("count = missing_name\n")
        check("Ruff 未定義名", ROOT, hook, "F821")
        source.write_text('count: int = "one"\n')
        check("mypy 違反例", project, mypy, "[assignment]")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("projects", nargs="+", choices=FRONTENDS + BACKENDS)
    parser.add_argument(
        "--pre-commit", action="store_true", help="pre-commit run --files で lint を実行する"
    )
    args = parser.parse_args()
    for path in args.projects:
        print(path, flush=True)
        (frontend if path in FRONTENDS else backend)(ROOT / path, pre_commit=args.pre_commit)
