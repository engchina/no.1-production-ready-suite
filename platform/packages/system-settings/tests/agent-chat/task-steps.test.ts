import { describe, expect, it } from "vitest";

import type { RunStep } from "../../src/agent-chat/api";
import { runTaskSteps } from "../../src/agent-chat/task-steps";

// #7266: 手順の一覧は、最後に成功した `task_steps_write` の引数から作る。

const STEPS = ["調べる", "比べる", "まとめる"];

function call(steps: unknown, success = true, name = "task_steps_write"): RunStep {
  return {
    id: "step-1",
    run_id: "run-1",
    kind: "tool",
    status: success ? "completed" : "failed",
    tool_call: { name, arguments: { steps } },
    tool_result: { name, success, output: {} },
  } as unknown as RunStep;
}

describe("runTaskSteps", () => {
  it("最後に成功した呼び出しを使う（受け付けなかった一覧は出さない）", () => {
    expect(runTaskSteps({ steps: [call(STEPS)] })).toEqual(STEPS);
    expect(runTaskSteps({ steps: [call(["前の手順", "消えた手順"]), call(STEPS), call(["拒否"], false)] })).toEqual(STEPS);
  });

  it("書いていない Run・ほかのツールだけの Run・形の違う記録では出さない", () => {
    expect(runTaskSteps({ steps: [] })).toEqual([]);
    expect(runTaskSteps({ steps: [call(STEPS, true, "rag_ask")] })).toEqual([]);
    expect(runTaskSteps({ steps: [call("壊れた値")] })).toEqual([]);
    expect(runTaskSteps({ steps: [call([null, " ", { title: "調べる" }])] })).toEqual([]);
  });
});
