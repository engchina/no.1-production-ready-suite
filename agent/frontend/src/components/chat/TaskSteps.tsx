import { Disclosure, RunProgressCard, RunStepSummary, TEXT_ICON_SIZE, type RunTimelineStepStatus } from "@production-ready/ui";
import { ListTodo } from "lucide-react";
import { useState } from "react";

import type { RunState } from "@/lib/api";
import { t } from "@/lib/i18n";
import { runTaskSteps, type TaskStepStatus } from "@/lib/task-steps";

/** 行のアイコンは処理の経過の段と同じもの。終わらなかった手順は、待機中の印と「未完了」の文字で出す。 */
const STEP_STATUS: Record<TaskStepStatus, RunTimelineStepStatus> = {
  pending: "pending",
  in_progress: "running",
  completed: "done",
  cancelled: "skipped",
  unfinished: "pending",
};

/**
 * 業務 Agent が依頼を分けた手順の一覧と進み具合（#7266）。チャットと実行の詳細の「処理の経過」の上に置く。手順を
 * 書いていない Run では何も出さない。開閉の既定は処理の経過（`ChatProgress`）と同じ（実行中と失敗は開く）。
 */
export function TaskSteps({ run, active }: { run: Pick<RunState, "status" | "steps">; active: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    setOpen(null);
  }
  const steps = runTaskSteps(run);
  if (steps.length === 0) return null;
  const completed = steps.filter((step) => step.status === "completed").length;
  return (
    <RunProgressCard data-testid="task-steps">
      <Disclosure
        variant="plain"
        size="md"
        summary={
          <span className="inline-flex min-w-0 items-start gap-1.5 leading-5">
            <span className="pr-icon-line">
              <ListTodo size={TEXT_ICON_SIZE.xs} className="shrink-0" aria-hidden="true" />
            </span>
            <span className="min-w-0 break-words">{t("chat.taskSteps.summary", { completed, total: steps.length })}</span>
          </span>
        }
        open={open ?? (active || run.status === "failed")}
        onOpenChange={setOpen}
        summaryProps={{ "data-testid": "task-steps-summary" }}
        summaryClassName="text-fg-muted"
      >
        <ol className="grid min-w-0 gap-1.5" aria-label={t("chat.taskSteps.label")}>
          {steps.map((step, index) => (
            // チャットの回答の枠（aria-live）の中で状態だけが変わっても、手順の名前と一緒に読み上げる。
            <li key={index} className="min-w-0" aria-atomic="true" aria-current={step.status === "in_progress" ? "step" : undefined} data-status={step.status}>
              {/* 回るスピナーは処理の経過の今の段だけ（messaging.md §3.7）。 */}
              <RunStepSummary
                step={{ id: String(index), label: step.title, status: STEP_STATUS[step.status] }}
                size="sm"
                statusLabel={t(`chat.taskSteps.status.${step.status}`)}
                bar={null}
                showBars={false}
                spin={false}
                surface="timeline"
              />
            </li>
          ))}
        </ol>
      </Disclosure>
    </RunProgressCard>
  );
}
