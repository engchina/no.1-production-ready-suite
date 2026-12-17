import { Banner, Button, ListScrollRegion, SideSheet, TextareaField, TimedLoadingState } from "@production-ready/ui";
import { useMutation } from "@tanstack/react-query";
import { MessageSquareText } from "lucide-react";
import { useState } from "react";

import { ApiErrorState } from "@/components/StateViews";
import { AnswerText } from "@/components/search/AnswerText";
import { ANSWER_GENERATION_TIMEOUT_MS, request, type SearchResponse } from "@/lib/api";
import { t } from "@/lib/i18n";
import { GraphSource } from "./GraphSource";
import type { Result } from "./graph";

type Props = {
  profileId: string;
  question?: string;
  limit: number;
  evidence: (Result["evidence"][number] | { id: string; text: string })[];
  headings: ReadonlyMap<string, string>;
  narrow: boolean;
  disabled: boolean;
};

export function GraphAnswerPanel({ profileId, question, limit, evidence, headings, narrow, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState(question ?? "");
  const [selected, setSelected] = useState<string[]>([]);
  const answer = useMutation({
    mutationFn: () => request<SearchResponse>("/api/graph/answer", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile_id: profileId, question: input.trim(), source_ids: selected }),
    }, { timeoutMs: ANSWER_GENERATION_TIMEOUT_MS }),
    retry: false,
  });
  const busy = disabled || answer.isPending;
  return <>
    <Button variant="ghost" size="sm" icon={MessageSquareText} disabled={disabled || !evidence.length}
      onClick={() => setOpen(true)}>{t("graph.answer.open")}</Button>
    <SideSheet inGraphScreen side={narrow ? "bottom" : "right"} size="md" open={open}
      title={t("graph.answer.title")} closeLabel={t("graph.answer.close")} onClose={() => setOpen(false)} initialFocus="dialog">
      {open && <div className="grid min-w-0 gap-4 p-4">
        <TextareaField id="graph-answer-question" width="full" label={t("graph.question")} rows={2} maxLength={4096}
          value={input} disabled={busy} onChange={(e) => { setInput(e.target.value); answer.reset(); }} />
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-semibold">{t("graph.answer.sources", { count: selected.length, limit })}</legend>
          <ListScrollRegion label={t("graph.evidence")} size="card" className="divide-y divide-border rounded-control border border-border">
            {evidence.map((ref) => {
              const checked = selected.includes(ref.id);
              const heading = headings.get(ref.id);
              return <div key={ref.id} data-surface-tint-hover="neutral" className="grid min-w-0 gap-1 p-3 text-sm hover:bg-surface-hover">
                {"document_id" in ref ? <GraphSource heading={heading} source={ref} /> :
                  <span className="break-all text-xs text-fg-muted">{heading}</span>}
                <label className="flex min-w-0 items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={checked}
                    disabled={busy || (!checked && selected.length >= limit)}
                    onChange={() => { setSelected(checked ? selected.filter((id) => id !== ref.id) : [...selected, ref.id]); answer.reset(); }} />
                  <span className="sr-only">{heading}</span>
                  <span className="min-w-0 whitespace-pre-wrap break-words">{ref.text}</span>
                </label>
              </div>;
            })}
          </ListScrollRegion>
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-fg-muted">{t("graph.answer.cost")}</span>
          <Button icon={MessageSquareText} loading={answer.isPending} disabled={busy || !input.trim() || !selected.length}
            onClick={() => answer.mutate()}>{t("graph.answer.generate")}</Button>
        </div>
        {answer.isPending && <TimedLoadingState operationKey="graph-answer" label={t("graph.answer.loading")} />}
        {answer.isError && <ApiErrorState error={answer.error} fallback={t("graph.answer.error")} />}
        {answer.data && <section className="grid min-w-0 gap-2 border-t border-border pt-3" aria-live="polite">
          <h3 className="font-semibold">{t("graph.answer.result")}</h3>
          {answer.data.guardrail_warnings.map((message) => <Banner key={message} severity="warning" title={message} />)}
          <AnswerText text={answer.data.answer} citations={answer.data.citations} />
          {answer.data.notice && <p className="text-xs text-fg-muted">{answer.data.notice}</p>}
        </section>}
      </div>}
    </SideSheet>
  </>;
}
