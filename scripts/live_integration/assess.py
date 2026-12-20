"""開発環境だけで使う有料の週次回帰検査。既定では実行しない。

開発者が接続先と費用を確認してから、ローカルの crontab に登録する例
（作業場所は実際のパスに変更し、スケジューラーの時刻を使用）。

0 9 * * 1 cd /path/to/repo && SUITE_LIVE_SYNTHETIC=1 python3 scripts/live_integration/assess.py

同じ作業場所で UTC の週ごとに 1 回だけ起動する。途中停止で空の記録が
残っても自動再試行しない。検査を止めるには登録を解除する。
合格率は固定の合成シナリオの結果であり、通信失敗とモデルの誤答を分離しない。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPORTS = HERE.parents[1] / "tmp" / "live-assessment"
CASES = (
    "agent",
    "rag.embedding",
    "rag.rerank",
    "rag.vision_ocr",
    "rag.wiki",
    "rag.graph_search",
    "rag.citations",
    "nl2sql",
)
STATUS = {
    "成功": "pass",
    "失敗": "fail",
    "未実行": "skip",
    "pass": "pass",
    "fail": "fail",
    "skip": "skip",
}


def _read_cases(output: str) -> dict[str, str]:
    # 応答や例外を取り込まず、既知の検査名と判定だけを保存する。
    results = dict.fromkeys((*CASES, "database", "rag"), "skip")
    seen: set[str] = set()
    for line in output.splitlines():
        match line.split():
            case [key, status] if key in results:
                results[key] = "fail" if key in seen else STATUS.get(status, "fail")
                seen.add(key)
    return results


def _previous(reports: Path, current: Path) -> tuple[str, set[str]] | None:
    for path in sorted(reports.glob("????-W??.json"), reverse=True):
        if path >= current:
            continue
        try:
            report = json.loads(path.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            continue
        if isinstance(report, dict) and report.get("evaluated") == len(CASES):
            results = report.get("results")
            if isinstance(results, dict) and all(results.get(k) in ("pass", "fail") for k in CASES):
                return path.stem, {key for key in CASES if results[key] == "pass"}
    return None


def assess(reports: Path, now: datetime) -> int:
    if not __debug__ or os.getenv("SUITE_LIVE_SYNTHETIC") != "1":
        print("週次検査は無効です")
        return 2
    week = now.astimezone(UTC).strftime("%G-W%V")
    reports.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = reports / f"{week}.json"
    try:
        handle = path.open("x", encoding="utf-8")
    except FileExistsError:
        print("今週の実行記録があるため再実行しません")
        return 2
    with handle:
        try:
            # DB の後片付けを中断しないよう、既存の検査コマンド自体は強制終了しない。
            response = subprocess.run(
                [sys.executable, str(HERE / "run.py")],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                encoding="utf-8",
                errors="replace",
                check=False,
            )
            results = _read_cases(response.stdout)
            ok = response.returncode == 0 and all(value == "pass" for value in results.values())
        except OSError:
            results, ok = _read_cases(""), False
        passed = {key for key in CASES if results[key] == "pass"}
        evaluated = sum(results[key] != "skip" for key in CASES)
        previous = _previous(reports, path) if evaluated == len(CASES) else None
        rate = round(100 * len(passed) / evaluated, 2) if evaluated else None
        report = {
            "week": week,
            "success": ok,
            "results": results,
            "evaluated": evaluated,
            "passed": len(passed),
            "pass_percent": rate,
            "comparison_week": None if previous is None else previous[0],
            "delta_points": None
            if previous is None
            else 100 * (len(passed) - len(previous[1])) / len(CASES),
            "regressed": None if previous is None else sorted(previous[1] - passed),
        }
        encoded = json.dumps(report, ensure_ascii=False)
        handle.write(encoded + "\n")
        print(encoded)
        return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(assess(REPORTS, datetime.now(UTC)))
