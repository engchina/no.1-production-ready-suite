import { Search } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { Button, resolveContentLang, SelectField } from "@production-ready/ui";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { request } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { EdgeOptions } from "./GraphEdgeForm";
import { isDirected } from "./direction";

export type Candidate = {
  source: string; target: string; source_id: string; target_source_id: string;
  target_title: string; target_text: string; quote: string;
};
type Suggestions = { items: Candidate[]; unresolved: number; ambiguous: number; existing: number };

export function GraphReferencePicker({ source, url, choose, cancel }: {
  source: EdgeOptions; url: string; choose: (item: Candidate, kind: string) => void; cancel: () => void;
}) {
  const [proof, setProof] = useState("");
  const [kind, setKind] = useState("");
  const sources = source.identifier_sources ?? [];
  const targets = (source.relation_choices ?? []).filter((item) => item.item_id !== source.item_id);
  const types = (source.relation_types ?? []).filter((type) => isDirected(type) &&
    targets.some((item) => item.allowed_type_ids == null || item.allowed_type_ids.includes(type.id)));
  const lookup = useMutation({
    retry: false, networkMode: "always",
    mutationFn: () => request<Suggestions>(url + "/reference-suggestions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ build_id: source.build_id, source_id: proof, type_id: kind }),
    }),
  });
  const evidence = sources.find((item) => item.source_id === proof);
  const valid = !!evidence && types.some((type) => type.id === kind);
  const result = valid ? lookup.data : undefined;
  const items = result?.items.filter((item) => item.source === source.item_id && item.source_id === proof &&
    targets.some((target) => target.item_id === item.target &&
      (target.allowed_type_ids == null || target.allowed_type_ids.includes(kind)))) ?? [];
  return <>
    <SelectField id="reference-proof" width="full" label={t("graph.edge.proof")} value={proof}
      onValueChange={(value) => { lookup.reset(); setProof(value); }}
      options={[{ value: "", label: t("graph.edge.pickSource") }, ...sources.map((s, i) => ({
        value: s.source_id, label: t("graph.edge.excerpt", { index: i + 1, text: Array.from(s.text).slice(0, 60).join("") }),
      }))]} />
    {evidence && <p lang={resolveContentLang(undefined, evidence.text)} className="whitespace-pre-wrap">{evidence.text}</p>}
    <SelectField id="reference-kind" width="full" label={t("graph.edge.type")} value={kind}
      onValueChange={(value) => { lookup.reset(); setKind(value); }}
      options={[{ value: "", label: t("graph.edge.pickType") }, ...types.map((type) => ({ value: type.id, label: type.name }))]} />
    <div className="flex flex-wrap gap-2">
      <Button icon={Search} disabled={!valid} loading={lookup.isPending} onClick={() => lookup.mutate()}>{t("graph.refs.lookup")}</Button>
      <Button variant="secondary" onClick={cancel}>{t("common.cancel")}</Button>
    </div>
    {lookup.isError && <ApiErrorState error={lookup.error} fallback={t("graph.editStale")} />}
    {result && <>
      <p role="status">{t("graph.refs.summary", { count: items.length, unresolved: result.unresolved,
        ambiguous: result.ambiguous, existing: result.existing })}</p>
      {items.map((item) => <div key={JSON.stringify([item.target, item.target_source_id, item.quote])} className="space-y-2">
        <h4 className="font-semibold">{item.target_title}</h4>
        <p>{t("graph.refs.quote", { text: item.quote })}</p>
        <p lang={resolveContentLang(undefined, item.target_text)} className="whitespace-pre-wrap">{item.target_text}</p>
        <Button variant="secondary" onClick={() => choose(item, kind)}>{t("graph.refs.choose")}</Button>
      </div>)}
    </>}
  </>;
}
