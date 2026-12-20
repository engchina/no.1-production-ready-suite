"""main の結合検査の実績。認証済みの gh で python3 -m scripts.integration_trend --limit 10。"""

import argparse
import json
import subprocess
from datetime import datetime
from statistics import median
from typing import TypedDict


class Job(TypedDict):
    name: str
    run_attempt: int
    conclusion: str
    started_at: str
    completed_at: str


# ci.yml と oracle-integration.yml の分割単位。片方の成功で両方を実行済みにしない。
CHECKS = (
    "Suite / MCP HTTP",
    *(
        f"{product} / {layer} / Oracle integration (0)"
        for product in ("Agent", "RAG", "NL2SQL")
        for layer in ("Oracle", "Browser")
    ),
    "RAG / Oracle / Oracle integration (1)",
)


def fetch(limit: int) -> dict[int, list[Job]]:
    base = "repos/{owner}/{repo}/actions"
    path = f"{base}/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page={limit}"
    runs = json.loads(subprocess.check_output(["gh", "api", path]))["workflow_runs"]
    if not runs:
        raise ValueError("完了した検査が見つかりません。")
    results: dict[int, list[Job]] = {}
    for run in runs:
        run_id = int(run["id"])
        url = f"{base}/runs/{run_id}/jobs?filter=all&per_page=100"
        pages = json.loads(subprocess.check_output(["gh", "api", url, "--paginate", "--slurp"]))
        results[run_id] = [job for page in pages for job in page["jobs"]]
    return results


def report(runs: dict[int, list[Job]]) -> str:
    rows = [
        "main の完了済み CI（新しい順） " + ", ".join(map(str, runs)),
        "変更範囲で選ばれるジョブの実績。未実行には条件外と記録なしを含みます。",
        "再成功は失敗・時間切れ後の再実行での成功（成功の内数）。原因は個別に確認してください。",
        "秒数は最終試行で成功したジョブの実行時間です。",
        "",
        "| ジョブ | 成功 | 再成功 | 失敗・時間切れ | 中止等 | 未実行 | 中央値（秒） | 最大（秒） |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    failures = {"failure", "timed_out"}
    for name in CHECKS:
        durations = []
        recovered = failed = other = missing = 0
        for jobs in runs.values():
            attempts = sorted(
                (job for job in jobs if job["name"] == name),
                key=lambda job: job["run_attempt"],
            )
            if not attempts or attempts[-1]["conclusion"] == "skipped":
                missing += 1
                continue
            last = attempts[-1]
            if last["conclusion"] == "success":
                start = datetime.fromisoformat(last["started_at"])
                elapsed = datetime.fromisoformat(last["completed_at"]) - start
                if elapsed.total_seconds() < 0:
                    raise ValueError("ジョブの終了が開始より前です。")
                durations.append(elapsed.total_seconds())
                recovered += any(job["conclusion"] in failures for job in attempts[:-1])
            elif last["conclusion"] in failures:
                failed += 1
            else:
                other += 1
        times = f"{median(durations):g} | {max(durations):g}" if durations else "— | —"
        rows.append(
            f"| {name} | {len(durations)} | {recovered} | {failed} | {other} |"
            f" {missing} | {times} |"
        )
    return "\n".join(rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=10)
    args = parser.parse_args()
    if not 1 <= args.limit <= 100:
        parser.error("対象件数は 1 から 100 までです。")
    print(report(fetch(args.limit)))
