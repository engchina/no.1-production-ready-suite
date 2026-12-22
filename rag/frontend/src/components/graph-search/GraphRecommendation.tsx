import { Banner, Button, ListScrollRegion, SideSheet, TextareaField, TimedLoadingState } from "@production-ready/ui";
import { Compass } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { GraphSource } from "./GraphSource";
import type { Result } from "./graph";

type Props = {
  profileId: string;
  kbIds: string[];
  question?: string;
  evidence: Result["evidence"];
  headings: ReadonlyMap<string, string>;
  narrow: boolean;
  onCite: (ref: { id: string; kb_id: string }, manualQuestion: string) => void;
  onStale: () => void;
};

const endpoint = "/api/graph/citations/recommend";
const limit = 20;

export function GraphRecommendation(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="sm" variant="ghost" icon={Compass} disabled={!props.evidence.length}
      onClick={() => setOpen(true)}>{t("graph.rec.open")}</Button>
    <SideSheet inGraphScreen side={props.narrow ? "bottom" : "right"} size="md" open={open}
      title={t("graph.rec.title")} closeLabel={t("graph.rec.close")} onClose={() => setOpen(false)} initialFocus="dialog">
      {open && <RecommendationSteps {...props} />}
    </SideSheet>
  </>;
}

function RecommendationSteps({ profileId, kbIds, question, evidence, headings, onCite, onStale }: Props) {
  const [input, setInput] = useState(question ?? "");
  const [ids, setIds] = useState<string[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const body = { profile_id: profileId, kb_ids: kbIds, question: input.trim(), source_ids: ids };
  function edit() {
    setError("");
    setSuggestions(undefined);
  }

  async function send() {
    if (active.current || !ids.length || ids.length > limit || !body.question) return;
    setError("");
    if (!navigator.onLine) {
      setError(t("graph.searchOffline"));
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const data = await request<{ source_ids: string[] }>(endpoint, {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }, { timeoutMs: 180_000 });
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.source_ids) || new Set(data.source_ids).size !== data.source_ids.length ||
        data.source_ids.some((id) => !ids.includes(id))) throw new Error();
      setSuggestions(data.source_ids);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && [401, 403, 404, 409].includes(cause.status)) {
        onStale();
        return;
      }
      // 利用上限は、原文の変更と違って選択を残し、待てば送り直せることを伝える。
      setError(cause instanceof ApiError && cause.status === 429 ? cause.message : t(cause instanceof ApiError && cause.status === 422 ? "graph.rec.unavailable" : "graph.rec.failed"));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="grid min-w-0 gap-4 text-sm [overflow-wrap:anywhere]">
    {!suggestions ? <>
      <TextareaField id="graph-rec-question" width="full" label={t("graph.question")} rows={2} maxLength={4096}
        value={input} disabled={busy} onChange={(e) => { setInput(e.target.value); edit(); }} />
      <fieldset className="grid min-w-0 gap-2">
        <legend className="font-semibold">{t("graph.rec.sources", { count: ids.length, limit })}</legend>
        <ListScrollRegion label={t("graph.evidence")} size="card" className="divide-y divide-border rounded-control border border-border">
          {evidence.map((ref) => {
            const checked = ids.includes(ref.id);
            return <div key={ref.id} className="space-y-1 p-3">
              <GraphSource heading={headings.get(ref.id)} source={ref} />
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={checked} disabled={busy || (!checked && ids.length >= limit)}
                  onChange={() => { setIds(checked ? ids.filter((id) => id !== ref.id) : [...ids, ref.id]); edit(); }} />
                <span className="sr-only">{headings.get(ref.id)}</span>
                <span className="whitespace-pre-wrap">{ref.text}</span>
              </label>
            </div>;
          })}
        </ListScrollRegion>
      </fieldset>
      <p>{t("graph.rec.hint")}</p>
      <Button disabled={busy || !ids.length || !body.question} onClick={() => void send()}>{t("graph.rec.confirm")}</Button>
    </> : <>
      <p className="whitespace-pre-wrap font-semibold">{body.question}</p>
      <Banner severity="info" title={t(suggestions.length === 0 ? "graph.rec.none" :
        suggestions.length === 1 ? "graph.rec.single" : "graph.rec.multiple")} />
      <ListScrollRegion label={t("graph.evidence")} size="card" className="divide-y divide-border rounded-control border border-border">
        {evidence.filter((ref) => ids.includes(ref.id)).map((ref) => <article key={ref.id} className="space-y-2 p-3">
          <h3 className="font-semibold">{headings.get(ref.id)}</h3>
          <p className="whitespace-pre-wrap">{ref.text}</p>
          {suggestions.includes(ref.id) && <strong className="block text-accent">{t("graph.rec.suggested")}</strong>}
          <Button variant="secondary" size="sm" wrap onClick={() => onCite({ id: ref.id, kb_id: ref.kb_id }, body.question)}>
            {t("graph.cite.open")}
          </Button>
        </article>)}
      </ListScrollRegion>
      <Button variant="secondary" disabled={busy} onClick={edit}>{t("graph.rec.edit")}</Button>
    </>}
    {busy && <TimedLoadingState operationKey="graph-recommend" label={t("graph.rec.loading")} />}
    {error && <Banner severity="warning" title={error} />}
  </div>;
}
