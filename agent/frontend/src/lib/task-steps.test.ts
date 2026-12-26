import { describe, expect, it } from "vitest";

import type { RunState, RunStep } from "./api";
import { runTaskSteps } from "./task-steps";

// #7266: 手順の一覧は、最後に成功した `task_steps_update` の引数から作る。

const STEPS = [
  { title: "調べる", status: "completed" },
  { title: "比べる", status: "in_progress" },
  { title: "まとめる", status: "pending" },
  { title: "ファイルを作る", status: "cancelled" },
];

function call(steps: unknown, success = true, name = "task_steps_update"): RunStep {
  return {
    id: `step-${JSON.stringify(steps).length}`,
    run_id: "run-1",
    kind: "tool",
    status: success ? "completed" : "failed",
    tool_call: { name, arguments: { steps } },
    tool_result: { name, success, output: { remaining: 0 } },
  } as unknown as RunStep;
}

const statuses = (status: RunState["status"], steps: RunStep[]) => runTaskSteps({ status, steps }).map((step) => step.status);

describe("runTaskSteps", () => {
  it("実行中は、書かれた状態のまま出す", () => {
    expect(runTaskSteps({ status: "running", steps: [call(STEPS)] })).toEqual(STEPS);
    expect(statuses("waiting_approval", [call(STEPS)])).toEqual(["completed", "in_progress", "pending", "cancelled"]);
  });

  it.each(["completed", "failed", "cancelled"] as const)("終わった Run（%s）に残った手順は「未完了」にする", (status) => {
    expect(statuses(status, [call(STEPS)])).toEqual(["completed", "unfinished", "unfinished", "cancelled"]);
  });

  it("最後に成功した呼び出しを使う（受け付けなかった一覧は出さない）", () => {
    const done = STEPS.map((step) => ({ ...step, status: "completed" }));
    expect(statuses("running", [call(STEPS), call(done), call(STEPS, false)])).toEqual(done.map((step) => step.status));
  });

  it("書いていない Run・ほかのツールだけの Run・形の違う記録では出さない", () => {
    expect(runTaskSteps({ status: "running", steps: [] })).toEqual([]);
    expect(runTaskSteps({ status: "running", steps: [call(STEPS, true, "rag_ask")] })).toEqual([]);
    expect(runTaskSteps({ status: "running", steps: [call("壊れた値")] })).toEqual([]);
    expect(runTaskSteps({ status: "running", steps: [call([null, { title: "調べる", status: "done" }])] })).toEqual([]);
  });
});
