import {
  Banner, Disclosure, FormActionBar, FormSkeleton, FormStatus, SaveErrorBanner, SelectField,
  Switch, TabPanel, Tabs, TimedLoadingState,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Network, Play, RotateCcw, Save, Settings2 } from "lucide-react";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { GraphBuildPanel } from "./GraphBuildPanel";
import { GraphHistory } from "./GraphHistory";
import { GraphOverview } from "./GraphOverview";
import { GraphTransfer } from "./GraphTransfer";
import { GraphTrials } from "./GraphTrials";
import { GraphTypes } from "./GraphTypes";
import { graphPath, saveGraphSettings, validationError, type GraphSettings } from "./kb-graph";

function unavailable(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

const modes = (["automatic", "guided", "strict"] as const).map((value) => ({
  value, label: t(`knowledgeBases.graph.${value}`),
}));
const publications = [
  { value: "automatic" as const, label: t("knowledgeBases.graph.autoPublish") },
  { value: "manual" as const, label: t("knowledgeBases.graph.manualPublish") },
];

type WorkspaceProps = { id: string; editable: boolean; onPublished: (build: string) => void };

export function KnowledgeBaseGraph({ id, editable, count, onPublished }: WorkspaceProps & { count: number }) {
  const [visited, setVisited] = useState(false);
  const access = useGraphPermissions(id);
  if (!access.any) return null;
  return <Disclosure summaryProps={{ "data-surface-tint-hover": "neutral" }} icon={Network} summary={t("knowledgeBases.graph.title")} data-testid="knowledge-base-graph-settings"
    description={t("knowledgeBases.graph.scope", { count })} onOpenChange={(open) => { if (open) setVisited(true); }}>
    {visited && <GraphWorkspace id={id} editable={editable} onPublished={onPublished} />}
  </Disclosure>;
}

function GraphWorkspace({ id, editable, onPublished }: WorkspaceProps) {
  const access = useGraphPermissions(id);
  const [tab, setTab] = useState("settings");
  const cache = useQueryClient();
  const key = ["kb-graph-settings", id];
  const query = useQuery({
    queryKey: key,
    retry: false,
    queryFn: ({ signal }) => request<GraphSettings>(`${graphPath(id)}/config`, { signal }),
  });
  // 編集開始時点の版を保持する。再取得で編集中の設定や送信する版を上書きしない。
  const [draft, setDraft] = useState<GraphSettings | null>(null);
  const save = useMutation({
    mutationFn: (data: GraphSettings) => saveGraphSettings(id, data),
    onError: (error) => { if (unavailable(error)) setDraft(null); },
    onSuccess: async (saved) => {
      await cache.cancelQueries({ queryKey: key });
      cache.setQueryData(key, saved);
      setDraft(null);
    },
  });
  const data = draft ?? query.data;
  const dirty = draft !== null && JSON.stringify(query.data) !== JSON.stringify(draft);
  useLeaveGuard(dirty, save.isPending);
  const canSave = editable && (access.edit || (access.display && !!data?.revision));
  const disabled = !editable || !access.edit || save.isPending;
  const change = (value: GraphSettings) => {
    if (canSave && !save.isPending) {
      setDraft(JSON.stringify(query.data) === JSON.stringify(value) ? null : value);
      save.reset();
    }
  };
  const error = data && validationError(data.config);
  const conflict = save.error instanceof ApiError && save.error.status === 409;
  const denied = unavailable(query.error) || unavailable(save.error);
  const title = t("knowledgeBases.graph.settings");
  return <>
    <Tabs idPrefix="kb-graph" ariaLabel={t("knowledgeBases.graph.title")} value={tab} onChange={setTab} items={[
      { id: "settings", label: title, icon: Settings2 },
      ...(access.build ? [{ id: "build", label: t("knowledgeBases.graph.build"), icon: Play }] : []),
      ...(access.history ? [{ id: "history", label: t("knowledgeBases.graph.history"), icon: History }] : []),
    ]} />
    <TabPanel idPrefix="kb-graph" id="settings" value={tab}>
      {query.isPending ? (
        <TimedLoadingState operationKey={`graph-settings-${id}`} label={t("knowledgeBases.graph.loading")}><FormSkeleton fields={2} /></TimedLoadingState>
      ) : !data || denied ? (
        <ApiErrorState error={query.error ?? save.error} fallback={t("knowledgeBases.graph.loadError")}
          retrying={query.isFetching} onRetry={() => {
            setDraft(null);
            void query.refetch().then((result) => { if (result.isSuccess) save.reset(); });
          }} />
      ) : <div className="min-w-0 space-y-4">
        <GraphOverview id={id} revision={query.data?.revision ?? data.revision} />
        {editable && (access.preview || access.suggest) && <GraphTrials key={`trial-${id}-${data.revision}-${data.display_revision}`}
          id={id} current={data} dirty={dirty || save.isPending || conflict} onApply={change} />}
        {editable && access.edit && <GraphTransfer key={JSON.stringify([id, data.revision, data.display_revision])}
          id={id} current={data} dirty={dirty || save.isPending || conflict} onApply={change} />}
        <div className="flex flex-wrap items-end gap-3">
          <SelectField id="graph-mode" label={t("knowledgeBases.graph.mode")} width="md" options={modes}
            disabled={disabled} value={data.config.mode} onValueChange={(mode) => change({ ...data, config: { ...data.config, mode } })} />
          <SelectField id="graph-publication" label={t("knowledgeBases.graph.publication")} width="md" options={publications}
            disabled={disabled || !access.publish} value={data.config.publication} onValueChange={(publication) => change({ ...data, config: { ...data.config, publication } })} />
          <p className="text-xs text-fg-muted">{data.revision ? t("knowledgeBases.graph.version", { version: data.revision }) : t("knowledgeBases.graph.initial")}</p>
        </div>
        <p className="text-sm text-fg-muted">{t(`knowledgeBases.graph.hint.${data.config.mode}`)}</p>
        <GraphTypes data={data} change={change} relation={false} disabled={disabled} colorDisabled={!canSave || !access.display || save.isPending} />
        <GraphTypes data={data} change={change} relation disabled={disabled} />
        {data.config.mode === "strict" && !data.config.relation_types.length &&
          <Banner severity="warning" title={t("knowledgeBases.graph.entitiesOnly")} />}
        <div className="flex flex-wrap gap-4 border-t border-border pt-4">
          {(["map_relations", "normalize_entities"] as const).map((field) => (
            <label key={field} className="flex items-center gap-2 text-sm">
              <Switch disabled={disabled} checked={data.config[field]}
                onCheckedChange={(value) => change({ ...data, config: { ...data.config, [field]: value } })} />
              {t(`knowledgeBases.graph.${field}`)}
            </label>
          ))}
        </div>
        {data.config.map_relations && <p className="text-xs text-fg-muted">{t("knowledgeBases.graph.charge")}</p>}
        {canSave && <>
          {error && <FormStatus tone="danger" message={error} />}
          <SaveErrorBanner message={conflict ? t("knowledgeBases.graph.conflict") : save.error instanceof ApiError
            ? save.error.message : save.error ? t("knowledgeBases.graph.saveError") : null} attemptKey={save.submittedAt} />
          <FormActionBar ariaLabel={title}
            primaryActions={[{ id: "save", icon: Save, label: t(data.revision ? "knowledgeBases.actions.save" : "knowledgeBases.graph.create"), loading: save.isPending,
              disabled: (!dirty && (data.revision !== 0 || !access.edit)) || !!error || conflict, onClick: () => save.mutate(data) }]}
            secondaryActions={[{ id: "discard", icon: RotateCcw, label: t(conflict ? "knowledgeBases.graph.reload" : "editor.actions.discard"), disabled: (!dirty && !conflict) || save.isPending,
              onClick: () => { setDraft(null); save.reset(); void query.refetch(); } }]}
            status={dirty ? <FormStatus tone="warning" message={t("knowledgeBases.graph.dirty")} />
              : save.isSuccess ? <FormStatus tone="success" message={t("knowledgeBases.graph.saved")} /> : null} />
        </>}
      </div>}
    </TabPanel>
    {access.build && <TabPanel idPrefix="kb-graph" id="build" value={tab}>
      {!editable ? <Banner severity="warning" title={t("knowledgeBases.graph.archived")} /> :
        dirty || save.isPending ? <Banner severity="warning" title={t("knowledgeBases.graph.saveFirst")} /> :
        !query.data || query.isError || denied ? <Banner severity="warning" title={t("knowledgeBases.graph.checkSettings")} /> :
          <GraphBuildPanel id={id} settings={query.data} onStarted={() => setTab("history")} />}
    </TabPanel>}
    {access.history && <TabPanel idPrefix="kb-graph" id="history" value={tab}><GraphHistory id={id} archived={!editable} denied={denied} onPublished={onPublished} /></TabPanel>}
  </>;
}
