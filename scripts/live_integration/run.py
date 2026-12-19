"""開発環境用の実サービス検査。通常の CI では外部サービスを呼び出さない。"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TARGETS = {"database": "agent", "agent": "agent", "rag": "rag", "nl2sql": "nl2sql"}


def main(args: list[str]) -> int:
    targets = args or list(TARGETS)
    if (
        os.getenv("SUITE_LIVE_SYNTHETIC") != "1"
        or len(set(targets)) != len(targets)
        or not set(targets).issubset(TARGETS)
        or not __debug__
    ):
        print("開発環境で SUITE_LIVE_SYNTHETIC=1 と検査名を指定してください")
        return 2
    failed = False
    for name in targets:
        cwd = HERE.parents[1] / TARGETS[name] / "backend"
        script = HERE / "nl2sql.py" if name == "nl2sql" else cwd / "tests" / f"live_{name}.py"
        try:
            # 認証情報やモデル応答を集約ログに残さない。
            result = subprocess.run(
                [str(cwd / ".venv/bin/python"), str(script)],
                cwd=cwd,
                env={**os.environ, "PYTHONPATH": ".", "PYTHONOPTIMIZE": ""},
                stdout=None if name == "rag" else subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            ).returncode
        except OSError:
            result = 2
        print(name, {0: "成功", 2: "未実行"}.get(result, "失敗"), flush=True)
        failed |= result != 0
        if name == "database" and result:
            return 1
    return int(failed)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
