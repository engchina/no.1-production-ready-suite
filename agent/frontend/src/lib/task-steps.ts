import type { RunState } from "./api";

/**
 * 業務 Agent が書いた手順の一覧（#7266）。記録は Control Plane のツール `task_steps_update` の呼び出しの引数だけで、毎回
 * 全体を置き換えるので、最後に成功した呼び出しが今の一覧になる。会話を開き直しても、実行の詳細でも同じ関数で出す。
 */

/** backend の `task_steps.TASK_STEPS_TOOL`。 */
const TASK_STEPS_TOOL = "task_steps_update";

/** `unfinished` は、Run が終わった（完了・失敗・停止）のに終わっていない手順（モデルの代わりに「完了」にしない）。 */
export type TaskStepStatus = "pending" | "in_progress" | "completed" | "cancelled" | "unfinished";

export interface TaskStep {
  title: string;
  status: TaskStepStatus;
}

const WRITTEN_STATUSES: ReadonlySet<unknown> = new Set(["pending", "in_progress", "completed", "cancelled"]);
const FINISHED_RUN_STATUSES: ReadonlySet<RunState["status"]> = new Set(["completed", "failed", "cancelled"]);

function isWrittenStep(value: unknown): value is TaskStep {
  if (typeof value !== "object" || value === null) return false;
  const { title, status } = value as Record<string, unknown>;
  return typeof title === "string" && WRITTEN_STATUSES.has(status);
}

/** Run の今の手順の一覧。書いていない Run は空。 */
export function runTaskSteps(run: Pick<RunState, "status" | "steps">): TaskStep[] {
  const written = run.steps
    .filter((step) => step.tool_call?.name === TASK_STEPS_TOOL && step.status === "completed" && step.tool_result?.success)
    .at(-1)?.tool_call?.arguments.steps;
  if (!Array.isArray(written)) return [];
  const finished = FINISHED_RUN_STATUSES.has(run.status);
  return written.filter(isWrittenStep).map(({ title, status }) => ({
    title,
    status: finished && (status === "pending" || status === "in_progress") ? "unfinished" : status,
  }));
}
