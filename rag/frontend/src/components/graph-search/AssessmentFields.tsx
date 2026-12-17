import { Button, SelectField, TextareaField } from "@production-ready/ui";
import { useRef, useState } from "react";
import { t } from "@/lib/i18n";
import type { IdentityOptions } from "./IdentityFields";

type Sources = NonNullable<IdentityOptions["identifier_sources"]>;
type Quote = { source_id: string; start: number; value: string };
export type Assessment = { status: "verified" | "unverified"; condition: Quote | null };
export type Review = { decision: "" | "clear" | Assessment["status"]; condition: Quote | null };
export function initialReview(saved?: Assessment | null): Review {
  return { decision: "", condition: saved?.condition ?? null };
}
export function assessed(review: Review): Assessment | null {
  const { decision, condition } = review;
  return decision && decision !== "clear" ? { status: decision, condition } : null;
}
export function validQuote(sources: Sources, quote?: Quote | null) {
  if (!quote) return true;
  const text = sources.find((item) => item.source_id === quote.source_id)?.text;
  const length = Array.from(quote.value).length;
  return !!text && !!quote.value.trim() && length <= 2000 && Number.isSafeInteger(quote.start) && quote.start >= 0 &&
    Array.from(text).slice(quote.start, quote.start + length).join("") === quote.value;
}
export function assessmentText(sources: Sources, value?: Assessment | null) {
  if (!sources.length || !value || !validQuote(sources, value.condition)) return t("graph.review.unknown");
  const quote = value.condition;
  const number = sources.findIndex((item) => item.source_id === quote?.source_id) + 1;
  return [t(`graph.review.${value.status}`), quote && t("graph.review.quote", { number, quote: quote.value })].filter(Boolean).join("\n");
}

// textarea の位置は改行を LF にまとめた UTF-16 単位。サーバーでは元の文字列のコードポイント単位を使う。
export function selectedQuote(source: Sources[number], from: number, to: number): Quote | null {
  if (to <= from) return null;
  const chars = Array.from(source.text);
  let offset = 0, start = -1;
  for (let index = 0; index < chars.length; index++) {
    if (offset === from) start = index;
    if (chars[index] === "\r" && chars[index + 1] === "\n") index++;
    offset += chars[index].length;
    if (offset === to && start >= 0) {
      const value = chars.slice(start, index + 1).join("");
      return validQuote([source], { value, start, source_id: source.source_id })
        ? { value, start, source_id: source.source_id } : null;
    }
  }
  return null;
}

export function AssessmentFields({ sources, canAssess, saved, value, update, changed }: {
  sources: Sources; canAssess: boolean; saved?: Assessment | null; value: Review; update: (value: Review) => void; changed: boolean;
}) {
  const [sourceId, setSourceId] = useState(saved?.condition?.source_id ?? sources[0]?.source_id);
  const target = canAssess && sources.find((item) => item.source_id === sourceId);
  const area = useRef<HTMLTextAreaElement>(null);
  const [invalid, setInvalid] = useState(false);
  function useSelection() {
    const field = area.current;
    const condition = field && target && selectedQuote(target, field.selectionStart, field.selectionEnd);
    setInvalid(!condition);
    if (condition) update({ condition, decision: "" });
  }
  return <section className="space-y-2 border-t border-border pt-3">
    <h4 className="font-semibold">{t("graph.review.title")}</h4>
    <p className="whitespace-pre-wrap break-all text-sm text-fg-muted">{t("graph.review.saved")} · {assessmentText(sources, saved)}</p>
    {target && <>
      <SelectField id="review-source" width="full" label={t("graph.review.source")} value={sourceId}
        options={sources.map((ref, i) => ({ value: ref.source_id, label: t("graph.chunkIndex", { count: i + 1 }) }))}
        onValueChange={(id) => { setInvalid(false); setSourceId(id); }} />
      <TextareaField id="review-original" key={sourceId} ref={area} readOnly rows={4} width="full"
        label={t("graph.review.original")} value={target.text} helper={t("graph.review.help")} error={invalid ? t("graph.review.invalid") : undefined} />
      <Button size="sm" variant="secondary" onClick={useSelection}>{t("graph.review.take")}</Button>
    </>}
    {value.condition && validQuote(sources, value.condition) &&
      <p className="whitespace-pre-wrap break-all">{t("graph.review.quote", {
        number: sources.findIndex((item) => item.source_id === value.condition?.source_id) + 1, quote: value.condition.value,
      })}</p>}
    {value.condition && <Button size="sm" variant="secondary" onClick={() => {
      setInvalid(false); update({ decision: "", condition: null });
    }}>{t("graph.review.remove")}</Button>}
    <SelectField id="review-decision" width="full" label={t("graph.review.decision")} value={value.decision}
      options={[{ value: "", label: t("graph.review.choose") },
        ...(target ? ["verified", "unverified"] as const : []).map((status) => ({ value: status, label: t(`graph.review.${status}`) })),
        { value: "clear", label: t("graph.review.clear") }]}
      onValueChange={(decision) => update({ condition: decision === "clear" ? null : value.condition, decision: decision as Review["decision"] })} />
    {changed && !value.decision && <p role="status" className="text-sm text-fg-muted">{t("graph.review.required")}</p>}
  </section>;
}
