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

type Candidate = {
  source_id: string; kb_id: string; heading: string; text: string;
  entities: string[]; relations: [string, string][];
};
type Preview = { token: string; model: string; region: string; question: string; candidates: Candidate[] };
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
  const [preview, setPreview] = useState<Preview>();
  const [suggestions, setSuggestions] = useState<string[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const body = { profile_id: profileId, kb_ids: kbIds, question: input.trim(), source_ids: ids };
  function edit() {
    setError("");
    setPreview(undefined);
    setSuggestions(undefined);
  }

  async function send(confirmed?: Preview) {
    if (active.current || !ids.length || ids.length > limit || !body.question) return;
    setError("");
    if (!navigator.onLine) {
      setError(t("graph.searchOffline"));
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    const post = <T,>(url: string, payload: object) => request<T>(url, {
      method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }, { timeoutMs: 180_000 });
    try {
      if (!confirmed) {
        const data = await post<Preview>(endpoint + "/preview", body);
        if (controller.signal.aborted) return;
        // 送信前に、選択した原文の集合・所属・本文が画面と一致することを確認する。
        if (!data.token || !data.model || !data.region || data.question !== body.question ||
          data.candidates.length !== ids.length || new Set(data.candidates.map((item) => item.source_id)).size !== ids.length ||
          data.candidates.some((item) => !ids.includes(item.source_id) || !kbIds.includes(item.kb_id) ||
            !evidence.some((ref) => ref.id === item.source_id && ref.kb_id === item.kb_id && ref.text === item.text))) {
          onStale();
          return;
        }
        setPreview(data);
      } else {
        const data = await post<{ source_ids: string[] }>(endpoint, { ...body, token: confirmed.token, confirm_cost: true });
        if (controller.signal.aborted) return;
        if (!Array.isArray(data.source_ids) || new Set(data.source_ids).size !== data.source_ids.length ||
          data.source_ids.some((id) => !ids.includes(id))) throw new Error();
        setSuggestions(data.source_ids);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && [401, 403, 404, 409].includes(cause.status)) {
        onStale();
        return;
      }
      setPreview(undefined);
      setError(t(confirmed ? "graph.rec.failed" : "graph.rec.unavailable"));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="grid min-w-0 gap-4 text-sm [overflow-wrap:anywhere]">
    {!preview ? <>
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
      <Button disabled={busy || !ids.length || !body.question} onClick={() => void send()}>{t("graph.rec.preview")}</Button>
    </> : <>
      <p className="whitespace-pre-wrap font-semibold">{preview.question}</p>
      {suggestions ? <Banner severity="info" title={t(suggestions.length === 0 ? "graph.rec.none" :
        suggestions.length === 1 ? "graph.rec.single" : "graph.rec.multiple")} /> :
        <p>{t("graph.rec.destination", { model: preview.model, region: preview.region })}</p>}
      <ListScrollRegion label={t("graph.evidence")} size="card" className="divide-y divide-border rounded-control border border-border">
        {preview.candidates.map((item) => <article key={item.source_id} className="space-y-2 p-3">
          <p className="text-xs text-fg-muted">{headings.get(item.source_id)}</p>
          <h3 className="font-semibold">{item.heading}</h3>
          <p className="whitespace-pre-wrap">{item.text}</p>
          {!suggestions ? <>
            <p>{t("graph.rec.entities", { names: item.entities.join("、") || "—" })}</p>
            <p>{t("graph.rec.relations", { pairs: item.relations.map(([a, b]) => a + " → " + b).join("、") || "—" })}</p>
          </> : <>
            {suggestions.includes(item.source_id) && <strong className="block text-accent">{t("graph.rec.suggested")}</strong>}
            <Button variant="secondary" size="sm" wrap onClick={() => onCite({ id: item.source_id, kb_id: item.kb_id }, preview.question)}>
              {t("graph.cite.open")}
            </Button>
          </>}
        </article>)}
      </ListScrollRegion>
      {!suggestions && <Banner severity="warning" title={t("graph.rec.cost")} action={
        <Button wrap disabled={busy} onClick={() => void send(preview)}>{t("graph.rec.confirm")}</Button>
      } />}
      <Button variant="secondary" disabled={busy} onClick={edit}>{t("graph.rec.edit")}</Button>
    </>}
    {busy && <TimedLoadingState operationKey="graph-recommend" label={t(preview ? "graph.rec.loading" : "graph.cite.loading")} />}
    {error && <Banner severity="warning" title={error} />}
  </div>;
}
