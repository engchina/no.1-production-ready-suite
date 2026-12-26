import type { RunState } from "./api";

/** backend の `task_steps.TASK_STEPS_TOOL`。 */
const TASK_STEPS_TOOL = "task_steps_write";

/**
 * 業務 Agent が依頼を分けた手順の一覧（#7266）。書いていない Run は空。記録は Control Plane のツールの呼び出しの引数だけで、
 * 呼び直すと全体を置き換えるので、最後に成功した呼び出しを使う。会話を開き直しても、実行の詳細でも同じ関数で出す。
 */
export function runTaskSteps(run: Pick<RunState, "steps">): string[] {
  const written = run.steps
    .filter((step) => step.tool_call?.name === TASK_STEPS_TOOL && step.status === "completed" && step.tool_result?.success)
    .at(-1)?.tool_call?.arguments.steps;
  if (!Array.isArray(written)) return [];
  return written.filter((step): step is string => typeof step === "string" && step.trim() !== "");
}
