import {
  Banner, Disclosure, FormActionBar, FormSkeleton, FormStatus, SaveErrorBanner, SelectField,
  Switch, TabPanel, Tabs, TimedLoadingState,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Network, Play, RotateCcw, Save, Settings2 } from "lucide-react";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { GraphFigure } from "@/components/graph-search/GraphSearchClient";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { GraphBuildPanel } from "./GraphBuildPanel";
import { GraphHistory } from "./GraphHistory";
import { GraphOverview, useGraphOverview } from "./GraphOverview";
import { GraphTypes } from "./GraphTypes";
import { graphPath, saveGraphSettings, validationError, type GraphSettings } from "./kb-graph";

function unavailable(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

const modes = (["automatic", "guided", "strict"] as const).map((value) => ({
  value, label: t(`knowledgeBases.graph.${value}`),
}));

/** 公開中の Graph の図。Wiki の図と同じ形でカードの一番下に置き、開いている間だけ読む（D-7176）。 */
function Figure({ id, name, build }: { id: string; name: string; build: string }) {
  const [open, setOpen] = useState(false);
  return <Disclosure surface="sunken" icon={Network} summary={t("graph.figure")} description={t("graph.figureHint")}
    open={open} onOpenChange={setOpen} data-testid="kb-graph-figure">
    {/* 版が替わったら、開いたまま新しい図を読む。 */}
    {open && <GraphFigure key={build} id={id} name={name} />}
  </Disclosure>;
}

type WorkspaceProps = { id: string; name: string; editable: boolean };

export function KnowledgeBaseGraph({ id, name, editable, count }: WorkspaceProps & { count: number }) {
  const [visited, setVisited] = useState(false);
  const access = useGraphPermissions(id);
  if (!access.any) return null;
  return <Disclosure icon={Network} summary={t("knowledgeBases.graph.title")} data-testid="knowledge-base-graph-settings"
    description={t("knowledgeBases.graph.scope", { count })} onOpenChange={(open) => { if (open) setVisited(true); }}>
    {visited && <GraphWorkspace id={id} name={name} editable={editable} />}
  </Disclosure>;
}

function GraphWorkspace({ id, name, editable }: WorkspaceProps) {
  const access = useGraphPermissions(id);
  const [tab, setTab] = useState("build");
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
  // どのタブにいても、構築が終わったら図を新しい版に替える。
  const overview = useGraphOverview(id, query.data?.revision ?? 0, !denied);
  const published = editable && !denied && overview.data?.published?.build_id;
  return <>
    <Tabs idPrefix="kb-graph" ariaLabel={t("knowledgeBases.graph.title")} value={tab} onChange={setTab} items={[
      { id: "build", label: t("knowledgeBases.graph.build"), icon: Play },
      { id: "settings", label: title, icon: Settings2 },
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
        <div className="flex flex-wrap items-end gap-3">
          <SelectField id="graph-mode" label={t("knowledgeBases.graph.mode")} width="md" options={modes}
            disabled={disabled} value={data.config.mode} onValueChange={(mode) => change({ ...data, config: { ...data.config, mode } })} />
          <p className="text-xs text-fg-muted">{data.revision ? t("knowledgeBases.graph.version", { version: data.revision }) : t("knowledgeBases.graph.initial")}</p>
        </div>
        <p className="text-sm text-fg-muted">{t(`knowledgeBases.graph.hint.${data.config.mode}`)}</p>
        <label className="flex w-fit items-center gap-2 text-sm">
          <Switch disabled={disabled} checked={data.config.normalize_entities}
            onCheckedChange={(normalize_entities) => change({ ...data, config: { ...data.config, normalize_entities } })} />
          {t("knowledgeBases.graph.normalize_entities")}
        </label>
        <GraphTypes data={data} change={change} relation={false} disabled={disabled} colorDisabled={!canSave || !access.display || save.isPending} />
        <GraphTypes data={data} change={change} relation disabled={disabled} />
        {data.config.mode === "strict" && !data.config.relation_types.length &&
          <Banner severity="warning" title={t("knowledgeBases.graph.entitiesOnly")} />}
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
    <TabPanel idPrefix="kb-graph" id="build" value={tab}>
      <div className="min-w-0 space-y-4">
        {!denied && <GraphOverview id={id} revision={query.data?.revision ?? 0} />}
        {access.build && (!editable ? <Banner severity="warning" title={t("knowledgeBases.graph.archived")} /> :
          dirty || save.isPending ? <Banner severity="warning" title={t("knowledgeBases.graph.saveFirst")} /> :
          query.isPending ? null :
          !query.data || query.isError || denied ? <Banner severity="warning" title={t("knowledgeBases.graph.checkSettings")} /> :
            <GraphBuildPanel id={id} settings={query.data} onStarted={() => setTab("history")} />)}
      </div>
    </TabPanel>
    {access.history && <TabPanel idPrefix="kb-graph" id="history" value={tab}><GraphHistory id={id} denied={denied} /></TabPanel>}
    {published && <Figure id={id} name={name} build={published} />}
  </>;
}
