import { Button, SelectField, SideSheet, ToggleChip, useMediaQuery } from "@production-ready/ui";
import { ListFilter } from "lucide-react";
import { useState } from "react";
import { t } from "@/lib/i18n";
import type { Result } from "./graph";

export type SourceFilter = { kb: string; document: string; chunk: string; status: string };
export const allSources = { kb: "", document: "", chunk: "", status: "" };
type Evidence = Result["evidence"][number];
const docKey = (ref: Evidence) => JSON.stringify([ref.kb_id, ref.build_id, ref.document_id]);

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

type Props = {
  result: Result; value: SourceFilter; onChange: (value: SourceFilter) => void;
  kinds: { id: string; label: string }[]; hidden: ReadonlySet<string>;
  onHidden: (value: ReadonlySet<string>) => void;
};

export function GraphFilters({ result, value, onChange, kinds, hidden, onHidden }: Props) {
  const [open, setOpen] = useState(false);
  const narrow = useMediaQuery("(max-width: 64rem)");
  const names = new Map(result.nodes.map((n) => [n.kb_id, n.kb_name]));
  const available = result.evidence.filter((ref) => !value.kb || value.kb === ref.kb_id);
  const docs = new Map<string, string>();
  for (const ref of available) {
    const key = docKey(ref);
    if (!docs.has(key)) docs.set(key, [t("graph.documentIndex", { count: docs.size + 1 }),
      names.get(ref.kb_id), ref.document_id].join(" · "));
  }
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
      <div className="space-y-3 overflow-auto p-4">
        <p className="text-sm text-fg-muted">{t("graph.filterHint")}</p>
        <SelectField id="graph-source-kb" label={t("graph.sourceKB")} width="full" value={value.kb}
          options={[all, ...Array.from(names, ([value, label]) => ({ value, label }))]}
          onValueChange={(kb) => onChange({ ...allSources, kb, status: value.status })} />
        <SelectField id="graph-source-document" label={t("graph.sourceDoc")} width="full" value={value.document}
          options={[all, ...Array.from(docs, ([value, label]) => ({ value, label }))]}
          onValueChange={(document) => onChange({ ...value, document, chunk: "" })} />
        {value.document && <p className="break-all text-xs text-fg-muted">{docs.get(value.document) ?? t("graph.sourceMissing")}</p>}
        <SelectField id="graph-source-chunk" label={t("graph.sourceChunk")} width="full" value={value.chunk}
          options={[all, ...chunks.map((ref, i) => ({ value: ref.id,
            label: [t("graph.chunkIndex", { count: i + 1 }), Array.from(ref.text).slice(0, 28).join(""),
              ref.chunk_id, docs.get(docKey(ref))].join(" · ") }))]}
          onValueChange={(chunk) => onChange({ ...value, chunk })} />
        {value.chunk && <p className="break-all text-xs text-fg-muted">{current
          ? t("graph.source", { document: current.document_id, chunk: current.chunk_id }) : t("graph.sourceMissing")}</p>}
        <SelectField id="graph-review-status" label={t("graph.review.filter")} width="full" value={value.status}
          options={[all, ...(["verified", "unverified", "unknown"] as const).map((status) =>
            ({ value: status, label: t(`graph.review.${status}`) }))]}
          onValueChange={(status) => onChange({ ...value, status })} />
        <p className="text-sm font-semibold">{t("graph.visibleRelations")}</p>
        <div className="flex flex-wrap gap-2">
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
