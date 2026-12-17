import { Banner, Button, Disclosure, ListScrollRegion, OffsetPagination, Switch, ToggleChip } from "@production-ready/ui";
import { useIsMutating, useMutation, useQuery } from "@tanstack/react-query";
import { FlaskConical, ListChecks, Play } from "lucide-react";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { paginationLabels } from "@/lib/pagination-labels";
import { request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { trialDuplicates } from "./trial-duplicates";
import { graphPath, newEntity, type GraphSettings } from "./kb-graph";

type Props = { id: string; current: GraphSettings; dirty: boolean; onApply: (value: GraphSettings) => void };
type Operation = "suggestions" | "previews";
type Document = { document_id: string; title: string };
type Estimate = {
  operation: Operation; document_ids: string[]; digest: string; config_revision: number; sampled: boolean;
  chunk_count: number; characters: number; embedding_model: string | null; extraction_model: string;
};
type Item = { id: number; type_name: string | null; allowed: boolean; refs: number[] };
type Result = {
  estimate: Estimate; entities: (Item & { title: string })[]; relations: (Item & { source: number; target: number })[];
  sources: { id: number; document_id: string; text: string }[]; truncated: boolean; cleanup_pending: boolean;
};

function post<T>(path: string, data: object, timeoutMs?: number) {
  return request<T>(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  }, { timeoutMs });
}

export function GraphTrials(props: Props) {
  const access = useGraphPermissions(props.id);
  const [visited, setVisited] = useState(false);
  return <Disclosure summaryProps={{ "data-surface-tint-hover": "neutral" }} icon={FlaskConical} summary={t("knowledgeBases.graph.trial.title")} description={t("knowledgeBases.graph.trial.hint")}
    onOpenChange={(open) => { if (open) setVisited(true); }} data-testid="graph-trials">
    {visited && (props.dirty ? <Banner severity="warning" title={t("knowledgeBases.graph.trial.dirty")} /> : <TrialForm key={JSON.stringify([access.preview, access.suggest])} {...props} />)}
  </Disclosure>;
}

function TrialForm({ id, current, onApply }: Props) {
  const access = useGraphPermissions(id);
  const path = graphPath(id);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Document[]>([]);
  const [accepted, setAccepted] = useState(false);
  const docs = useQuery({
    queryKey: ["graph-trial-documents", id, offset], retry: false, gcTime: 0,
    queryFn: ({ signal }) => request<{ items: Document[]; total: number }>(
      `${path}/trial-documents?limit=50&offset=${offset}`, { signal }),
  });
  const estimate = useMutation({
    retry: false,
    mutationFn: (operation: Operation) => post<Estimate>(`${path}/trial-estimates`, {
      operation, document_ids: selected.map((doc) => doc.document_id),
    }),
  });
  const trial = useMutation({
    mutationKey: ["graph-trial", id], retry: false, gcTime: 0,
    mutationFn: (plan: Estimate) => post<Result>(`${path}/${plan.operation}`, {
      digest: plan.digest, document_ids: plan.document_ids, accept_unknown_cost: true, request_key: crypto.randomUUID?.() ?? newEntity().id,
    }, 600_000),
    onSettled: () => { estimate.reset(); setAccepted(false); },
  });
  const running = useIsMutating({ mutationKey: ["graph-trial", id] }) > 0;
  const pending = estimate.isPending || trial.isPending || running;
  const plan = (estimate.data?.operation === "suggestions" ? access.suggest : access.preview) ? estimate.data : undefined;
  function reset() {
    estimate.reset();
    trial.reset();
    setAccepted(false);
  }
  const chosen = new Map(selected.map((doc) => [doc.document_id, doc.title]));
  function toggle(doc: Document) {
    reset();
    setSelected(chosen.has(doc.document_id) ? selected.filter((d) => d.document_id !== doc.document_id) : [...selected, doc]);
  }
  if (docs.isError) return <ApiErrorState error={docs.error} fallback={t("knowledgeBases.graph.trial.loadError")}
    onRetry={() => { reset(); setSelected([]); void docs.refetch(); }} retrying={docs.isFetching} />;
  return <div className="min-w-0 space-y-3 text-sm">
    <p>{t("knowledgeBases.graph.trial.sample", { count: selected.length })}</p>
    <div role="group" aria-label={t("knowledgeBases.graph.trial.documents")} className="flex max-h-48 flex-wrap gap-2 overflow-y-auto p-1">
      {docs.data?.items.map((doc) => <ToggleChip key={doc.document_id} selected={chosen.has(doc.document_id)}
        disabled={pending || (selected.length >= 3 && !chosen.has(doc.document_id))} onClick={() => toggle(doc)}>
        <span className="break-all">{doc.title}</span>
      </ToggleChip>)}
      {docs.isPending && t("knowledgeBases.graph.loading")}
      {docs.data && !docs.data.items.length && t("knowledgeBases.graph.trial.empty")}
    </div>
    {docs.data && docs.data.total > 50 && <OffsetPagination offset={offset} limit={50} total={docs.data.total}
      count={docs.data.items.length} onPageChange={(_, next) => setOffset(next)} disabled={pending}
      labels={paginationLabels()} ariaLabel={t("knowledgeBases.graph.trial.documents")} />}
    <div className="flex flex-wrap gap-2">
      {(["suggestions", "previews"] as const).filter((op) => op === "suggestions" ? access.suggest : access.preview).map((operation) => <Button key={operation} variant="secondary" icon={ListChecks}
        loading={estimate.isPending && estimate.variables === operation} disabled={pending || !selected.length}
        onClick={() => { reset(); estimate.mutate(operation); }}>{t(`knowledgeBases.graph.trial.${operation}`)}</Button>)}
    </div>
    {estimate.isError && <Banner severity="danger" title={t("knowledgeBases.graph.trial.estimateError")} />}
    {plan && (plan.config_revision !== current.revision ? <Banner severity="warning" title={t("knowledgeBases.graph.trial.stale")} /> :
      <div className="space-y-2 rounded-md border border-border bg-surface-sunken p-3" data-testid="graph-trial-cost">
        <h4 className="font-semibold">{t("knowledgeBases.graph.trial.confirm", { operation: t(`knowledgeBases.graph.trial.${plan.operation}`) })}</h4>
        <p className="break-all">{plan.document_ids.map((doc) => chosen.get(doc)).join("、")}</p>
        <p>{t("knowledgeBases.graph.trial.size", { chunks: plan.chunk_count, characters: plan.characters })} {plan.sampled && t("knowledgeBases.graph.trial.sampled")}</p>
        <p className="break-all">{plan.embedding_model ? t("knowledgeBases.graph.trial.models", { extraction: plan.extraction_model, embedding: plan.embedding_model }) : t("knowledgeBases.graph.trial.model", { extraction: plan.extraction_model })}</p>
        <label className="flex items-center gap-2"><Switch checked={accepted} disabled={pending} onCheckedChange={setAccepted} />
          {t("knowledgeBases.graph.trial.cost")}</label>
        <div className="flex flex-wrap gap-2">
          <Button icon={Play} disabled={!accepted || pending} loading={trial.isPending} onClick={() => trial.mutate(plan)}>{t("knowledgeBases.graph.trial.run")}</Button>
          <Button variant="secondary" disabled={pending} onClick={reset}>{t("common.cancel")}</Button>
        </div>
      </div>)}
    {running && <p role="status">{t("knowledgeBases.graph.trial.running")}</p>}
    {trial.isError && <Banner severity="danger" title={t("knowledgeBases.graph.trial.failed")} />}
    {trial.data && <Results data={trial.data} titles={chosen} current={current} onApply={onApply} />}
  </div>;
}

function Results({ data, titles, current, onApply }: Pick<Props, "current" | "onApply"> & {
  data: Result; titles: Map<string, string>;
}) {
  const access = useGraphPermissions();
  const { config } = current;
  const [entities, setEntities] = useState<string[]>([]);
  const [relations, setRelations] = useState<string[]>([]);
  const names = new Map(data.entities.map((entity) => [entity.id, entity.title]));
  const sources = new Map(data.sources.map((source) => [source.id, source]));
  const duplicates = data.estimate.operation === "previews" && access.preview
    ? trialDuplicates(data.entities, sources, titles) : null;
  const rows = [
    ...data.entities.map((item) => ({ ...item, key: "n" + item.id })),
    ...data.relations.map((item) => ({
      ...item, key: "e" + item.id, title: `${names.get(item.source) ?? "…"} → ${names.get(item.target) ?? "…"}`,
    })),
  ];
  function apply() {
    const entity_types = [...config.entity_types, ...entities.map((name) => ({ ...newEntity(), name }))];
    const relation_types = [...config.relation_types, ...relations.map((name) => ({
      ...newEntity(), name, directed: true, source_types: [], target_types: [],
    }))];
    const mode = entities.length && config.mode === "automatic" ? "guided" : config.mode;
    onApply({ ...current, config: { ...config, entity_types, relation_types, mode } });
  }
  return <div className="space-y-3" data-testid="graph-trial-results">
    <h4 className="font-semibold">{t("knowledgeBases.graph.trial.counts", { entities: data.entities.length, relations: data.relations.length })}</h4>
    {data.cleanup_pending && <Banner severity="warning" title={t("knowledgeBases.graph.trial.cleanup")} />}
    {data.truncated && <Banner severity="warning" title={t("knowledgeBases.graph.trial.truncated")} />}
    {duplicates && <div className="min-w-0 space-y-2" data-testid="graph-trial-duplicates">
      <h5 className="font-semibold">{t("knowledgeBases.graph.trial.duplicates", { count: duplicates.length })}</h5>
      <p className="text-xs text-fg-muted">{t(duplicates.length ? "knowledgeBases.graph.trial.compare" : "knowledgeBases.graph.trial.noDuplicates")}</p>
      {!!duplicates.length && <ListScrollRegion label={t("knowledgeBases.graph.trial.compareLabel")} size="card" className="space-y-2">
        {duplicates.map((group) => <Disclosure key={group[0].id} summaryProps={{ "data-surface-tint-hover": "neutral" }}
          summary={<span className="break-all">{group[0].title}</span>}
          description={t("knowledgeBases.graph.trial.group", { type: group[0].type_name || t("knowledgeBases.graph.trial.untyped"), count: group.length })}>
          {group.map((item, index) => <div key={item.id} className="min-w-0 space-y-1 break-all">
            <p className="font-semibold">{t("knowledgeBases.graph.trial.member", { index: index + 1, name: item.title })}</p>
            {item.sources.map((source) => <div key={source.id}>
              <p className="text-xs text-fg-muted">{t("knowledgeBases.graph.trial.source", {
                document: titles.get(source.document_id)!, index: source.id,
              })}</p>
              <p className="whitespace-pre-wrap">{source.text}</p>
            </div>)}
          </div>)}
        </Disclosure>)}
      </ListScrollRegion>}
    </div>}
    {access.edit && data.estimate.operation === "suggestions" && <>
      <p>{t("knowledgeBases.graph.trial.choose")}</p>
      {(["entities", "relations"] as const).map((kind) => {
        const [selected, update] = kind === "entities" ? [entities, setEntities] : [relations, setRelations];
        const existing = new Set((kind === "entities" ? config.entity_types : config.relation_types).map((type) => type.name));
        const options = new Set(data[kind].map((item) => item.type_name?.trim()).filter((name): name is string => !!name && !existing.has(name)));
        return <fieldset key={kind} className="min-w-0"><legend className="mb-1 font-medium">{t(`knowledgeBases.graph.${kind}`)}</legend>
          <div className="flex flex-wrap gap-2">{!options.size && t("knowledgeBases.graph.trial.noNew")}
            {[...options].map((name) => <ToggleChip key={name} selected={selected.includes(name)}
              onClick={() => update(selected.includes(name) ? selected.filter((s) => s !== name) : [...selected, name])}>
              <span className="break-all">{name}</span>
            </ToggleChip>)}
          </div>
        </fieldset>;
      })}
      <Button disabled={!entities.length && !relations.length} onClick={apply}>{t("knowledgeBases.graph.trial.apply")}</Button>
    </>}
    <ListScrollRegion label={t("knowledgeBases.graph.trial.results")} size="card" className="divide-y divide-border">
      {rows.map((row) => <Disclosure summaryProps={{ "data-surface-tint-hover": "neutral" }} key={row.key} summary={row.title}
        description={`${row.type_name || t("knowledgeBases.graph.trial.untyped")} ・ ${t(row.allowed ? "knowledgeBases.graph.trial.allowed" : "knowledgeBases.graph.trial.excluded")}`}>
        {!row.refs.length && t("knowledgeBases.graph.trial.noSource")}
        {row.refs.map((ref) => {
          const source = sources.get(ref);
          return source ? <div key={ref} className="mb-2 break-all">
            <p className="font-medium">{titles.get(source.document_id)}</p><p className="whitespace-pre-wrap">{source.text}</p>
          </div> : <p key={ref}>{t("knowledgeBases.graph.trial.noSource")}</p>;
        })}
      </Disclosure>)}
    </ListScrollRegion>
  </div>;
}
