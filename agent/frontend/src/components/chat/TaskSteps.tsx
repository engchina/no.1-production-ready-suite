import { Disclosure, RunProgressCard, TEXT_ICON_SIZE } from "@production-ready/ui";
import { ListOrdered } from "lucide-react";
import { useState } from "react";

import type { RunState } from "@/lib/api";
import { t } from "@/lib/i18n";
import { runTaskSteps } from "@/lib/task-steps";

/**
 * 業務 Agent が依頼を分けた手順の一覧（#7266）。チャットと実行の詳細の「処理の経過」の上に置く。手順を書いていない Run では
 * 何も出さない。何に分けたかだけを見せ、進みは処理の経過が示す（D-7266。状態・件数を足さない）。開閉の既定は処理の経過
 * （`ChatProgress`）と同じ（実行中と失敗は開く）。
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
  return (
    <RunProgressCard data-testid="task-steps">
      <Disclosure
        variant="plain"
        size="md"
        summary={
          <span className="inline-flex min-w-0 items-start gap-1.5 leading-5">
            <span className="pr-icon-line">
              <ListOrdered size={TEXT_ICON_SIZE.xs} className="shrink-0" aria-hidden="true" />
            </span>
            <span className="min-w-0 break-words">{t("chat.taskSteps.label")}</span>
          </span>
        }
        open={open ?? (active || run.status === "failed")}
        onOpenChange={setOpen}
        summaryProps={{ "data-testid": "task-steps-summary" }}
        summaryClassName="text-fg-muted"
      >
        <ol className="min-w-0 list-decimal space-y-1.5 pl-5 text-xs leading-5 text-fg" aria-label={t("chat.taskSteps.label")}>
          {steps.map((step, index) => (
            <li key={index} className="pr-break-anywhere">{step}</li>
          ))}
        </ol>
      </Disclosure>
    </RunProgressCard>
  );
}
