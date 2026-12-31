import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import { ListSkeleton, Section, TimedLoadingState } from "@production-ready/ui";

import { DataLoadFailure } from "@/components/DataLoadStates";
import { agentApi, type AgentTemplate } from "@/lib/api";
import { t } from "@/lib/i18n";

/**
 * 業務 Agent の新規作成の「テンプレートから始める」（#780）。業種テンプレートを選ぶと、親がフォームに入れる。
 * テンプレートは選ぶボタン（`aria-pressed`）で、選んだテンプレートの質問の例を下に出す。
 *
 * `evaluationSet` を渡すと（品質評価の権限を持つ利用者）、選んだテンプレートの評価ケースで評価セットを
 * 作るかを選ぶチェックボックス（既定はオン）を出す（#810）。
 */
export function AgentTemplatePicker({
  selectedId,
  onApply,
  evaluationSet,
}: {
  selectedId: string | null;
  onApply: (template: AgentTemplate) => void;
  evaluationSet?: { checked: boolean; onChange: (checked: boolean) => void };
}) {
  const templates = useQuery({ queryKey: ["agent-templates"], queryFn: agentApi.listAgentTemplates });
  const selected = templates.data?.templates.find((template) => template.id === selectedId) ?? null;
  const idPrefix = useId();
  return (
    <Section title={t("agent.template.title")} description={t("agent.template.description")}>
      {templates.isLoading ? (
        <TimedLoadingState label={t("agent.template.loading")} testId="agent-templates-loading">
          <ListSkeleton rows={4} className="sm:grid-cols-2 xl:grid-cols-4" />
        </TimedLoadingState>
      ) : templates.error ? (
        // 選べるテンプレートを読み取れなかった。選ぶ欄の位置に、失敗と再試行を出す（#4817）。
        <DataLoadFailure
          error={templates.error}
          fallback={t("agent.template.loadError")}
          onRetry={() => void templates.refetch()}
          layout="field"
          testId="agent-templates-load-failed"
        />
      ) : (
        <div className="space-y-block" data-testid="agent-templates">
          <div className="grid gap-action sm:grid-cols-2 xl:grid-cols-4">
            {(templates.data?.templates ?? []).map((template) => {
              const current = template.id === selectedId;
              return (
                <button
                  key={template.id}
                  data-surface-tint={current ? "accent" : undefined}
                  type="button"
                  aria-pressed={current}
                  // 名前は見える名前のまま（WCAG 2.5.3。#4801）、分類と説明は補足として読む。
                  aria-labelledby={`${idPrefix}-${template.id}-name`}
                  aria-describedby={`${idPrefix}-${template.id}-category ${idPrefix}-${template.id}-description`}
                  onClick={() => onApply(template)}
                  data-testid={`agent-template-${template.id}`}
                  className={
                    current
                      ? "flex min-w-0 flex-col gap-text rounded-md border border-accent-emphasis bg-accent-subtle px-frame py-action text-left"
                      : "flex min-w-0 flex-col gap-text rounded-md border border-border bg-surface px-frame py-action text-left hover:bg-surface-hover"
                  }
                >
                  <span className="flex min-w-0 items-center justify-between gap-action">
                    <span id={`${idPrefix}-${template.id}-category`} className="truncate text-xs text-fg-muted">{template.category}</span>
                    {current ? (
                      <span className="inline-flex shrink-0 items-center gap-text text-xs font-medium text-accent-fg">
                        <CheckCircle2 size={14} aria-hidden="true" />
                        {t("agent.template.selected")}
                      </span>
                    ) : null}
                  </span>
                  <span id={`${idPrefix}-${template.id}-name`} className="min-w-0 text-sm font-medium text-fg [overflow-wrap:anywhere]">
                    {template.name}
                  </span>
                  <span id={`${idPrefix}-${template.id}-description`} className="line-clamp-2 min-w-0 text-xs leading-5 text-fg-muted [overflow-wrap:anywhere]">
                    {template.description}
                  </span>
                </button>
              );
            })}
          </div>
          {selected ? (
            <div className="rounded-md border border-border bg-surface-sunken space-y-text px-frame py-action" data-testid="agent-template-samples">
              <p className="text-xs font-semibold text-fg-muted">{t("agent.template.samples")}</p>
              <ul className="list-disc space-y-text pl-5 text-sm text-fg">
                {selected.sample_questions.map((question) => (
                  <li key={question} className="break-words">
                    {question}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {selected && evaluationSet && selected.evaluation_cases.length ? (
            <label
              className="flex min-h-11 items-start gap-action rounded-md border border-border px-frame py-action text-sm text-fg"
              data-testid="agent-template-evaluation-set"
            >
              <span className="pr-icon-line">
                <input
                  type="checkbox"
                  checked={evaluationSet.checked}
                  onChange={(event) => evaluationSet.onChange(event.target.checked)}
                  className="h-4 w-4 shrink-0 accent-accent-emphasis"
                />
              </span>
              <span className="min-w-0 font-medium">
                {t("agent.template.evaluationSet", { count: selected.evaluation_cases.length })}
              </span>
            </label>
          ) : null}
        </div>
      )}
    </Section>
  );
}
