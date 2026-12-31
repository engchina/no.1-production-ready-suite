import { MessageText, Button, SelectField, SideSheet, ToggleChip, useMediaQuery } from "@production-ready/ui";
import { ListFilter } from "lucide-react";
import { useState } from "react";
import { t } from "../lib/i18n";
import { docKey, GraphSource, type sourceHeadings } from "./GraphSource";
import type { Result } from "./graph";

export type SourceFilter = { kb: string; document: string; chunk: string };
export const allSources = { kb: "", document: "", chunk: "" };
export function filterSources(result: Result, { kb, document, chunk }: SourceFilter): Result {
  if (!kb && !document && !chunk) return result;
  const evidence = result.evidence.filter((ref) => (!kb || ref.kb_id === kb)
    && (!document || document === docKey(ref)) && (!chunk || ref.id === chunk));
  const refs = new Set(evidence.map((ref) => ref.id));
  function restrict<T extends { evidence_ids: string[] }>(items: T[]) {
    return items.flatMap((item) => {
      const evidence_ids = item.evidence_ids.filter((id) => refs.has(id));
      return evidence_ids.length ? [{ ...item, evidence_ids }] : [];
    });
  }
  return { ...result, nodes: restrict(result.nodes), edges: restrict(result.edges), evidence };
}

/** `id` を隠している出典の絞り込みだけを、狭いものから順に解く。 */
export function revealing(result: Result, value: SourceFilter, id: string): SourceFilter {
  return [value, { ...value, chunk: "" }, { ...value, document: "", chunk: "" }]
    .find((next) => filterSources(result, next).nodes.some((node) => node.id === id)) ?? allSources;
}

type Props = {
  labels: ReturnType<typeof sourceHeadings>; result: Result; value: SourceFilter; onChange: (value: SourceFilter) => void;
  kinds: { id: string; label: string }[]; hidden: ReadonlySet<string>;
  onHidden: (value: ReadonlySet<string>) => void;
  /** ファイルは結果の上の欄で絞る（Graph 検索。#7187）。 */
  withoutDocument?: boolean;
};

export function GraphFilters({ result, labels, value, onChange, kinds, hidden, onHidden, withoutDocument = false }: Props) {
  const [open, setOpen] = useState(false);
  const narrow = useMediaQuery("(max-width: 64rem)");
  const names = new Map(result.nodes.map((n) => [n.kb_id, n.kb_name]));
  const available = result.evidence.filter((ref) => !value.kb || value.kb === ref.kb_id);
  const { documents, headings } = labels;
  const docs = new Map(available.map(ref => [docKey(ref), ref]));
  const document = docs.get(value.document);
  const chunks = available.filter((ref) => !value.document || docKey(ref) === value.document);
  const current = chunks.find((ref) => ref.id === value.chunk);
  const all = { value: "", label: t("graph.anySource") };
  const count = Object.values(value).filter(Boolean).length + hidden.size;
  return <>
    <Button size="sm" variant="secondary" icon={ListFilter} onClick={() => setOpen(true)}>
      {count ? t("graph.filterActive", { count }) : t("graph.filter")}
    </Button>
    <SideSheet open={open} inGraphScreen side={narrow ? "bottom" : "right"} onClose={() => setOpen(false)}
      title={t("graph.filter")} closeLabel={t("wiki.search.closeDetail")}>
      <div className="space-y-block overflow-auto p-block">
        <p className="text-sm text-fg-muted"><MessageText text={t("graph.filterHint")} /></p>
        <SelectField wrapOptions id="graph-source-kb" label={t("graph.sourceKB")} width="full" value={value.kb}
          options={[all, ...Array.from(names, ([value, label]) => ({ value, label }))]}
          onValueChange={(kb) => onChange({ ...allSources, kb })} />
        {!withoutDocument && <SelectField wrapOptions id="graph-source-document" label={t("graph.sourceDoc")} width="full" value={value.document}
          options={[all, ...Array.from(docs.keys(), value => ({ value, label: documents.get(value)! }))]}
          onValueChange={(document) => onChange({ ...value, document, chunk: "" })} />}
        {value.document && (document ? <GraphSource heading={documents.get(value.document)} source={document} documentOnly /> :
          <p className="text-xs text-fg-muted"><MessageText text={t("graph.sourceMissing")} /></p>)}
        <SelectField wrapOptions id="graph-source-chunk" label={t("graph.sourceChunk")} width="full" value={value.chunk}
          options={[all, ...chunks.map((ref) => ({ value: ref.id,
            label: [headings.get(ref.id), Array.from(ref.text).slice(0, 28).join("")].join(" · ") }))]}
          onValueChange={(chunk) => onChange({ ...value, chunk })} />
        {value.chunk && (current ? <GraphSource heading={headings.get(current.id)} source={current} /> :
          <p className="text-xs text-fg-muted"><MessageText text={t("graph.sourceMissing")} /></p>)}
        <p className="text-sm font-semibold">{t("graph.visibleRelations")}</p>
        <div className="flex flex-wrap gap-action">
          {kinds.map(({ id, label }) => <ToggleChip key={id} selected={!hidden.has(id)}
            onClick={() => {
              const next = new Set(hidden);
              if (next.has(id)) next.delete(id); else next.add(id);
              onHidden(next);
            }}><span className="break-all">{label}</span></ToggleChip>)}
        </div>
        <Button size="sm" variant="secondary" disabled={!count} onClick={() => {
          onChange(allSources);
          onHidden(new Set());
        }}>{t("graph.resetSources")}</Button>
      </div>
    </SideSheet>
  </>;
}
