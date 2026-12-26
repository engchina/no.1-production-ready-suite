import { Banner, CombinedBanner, Button, FormSkeleton, TimedLoadingState, notifyRefreshSuccess, useActionPending } from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, RefreshCw } from "lucide-react";
import { useId } from "react";
import { GraphRequirementsNotice, type GraphRequirement } from "@/components/graph/GraphRequirementsNotice";
import { ApiErrorState } from "@/components/StateViews";
import { ApiError } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { graphPost, requestKey, type Build, type GraphSettings } from "./kb-graph";

type Estimate = {
  document_count: number;
  ready_count: number;
  input_characters: number;
  max_documents: number | null;
  config_revision: number;
  generation: number;
  manifest_digest: string;
  policy_digest: string | null;
  extraction_model: string | null;
  embedding_model: string | null;
  can_start: boolean;
  blocking_reason: "BUSY" | "EMPTY" | "INCOMPLETE" | "NO_CONFIG" | "WORKER_UNAVAILABLE" | "DOCUMENT_LIMIT" | "CONCURRENCY_LIMIT" | null;
  missing: GraphRequirement[];
};

const estimateQuery = (id: string, revision: number) => ({
  queryKey: ["kb-graph-estimate", id, revision],
  queryFn: async ({ signal }: { signal: AbortSignal }) => ({
    ...await graphPost<Estimate>(id, "estimates", {}, signal),
    // 同じ確認内容の再送には同じキーを使う。
    request_key: requestKey(),
  }),
  retry: false, gcTime: 0,
});

export function GraphBuildPanel({ id, settings, onRefreshSettings, onStarted }: {
  id: string; settings: GraphSettings;
  onRefreshSettings: () => Promise<{ isSuccess: boolean; data?: GraphSettings }>; onStarted: () => void;
}) {
  const cache = useQueryClient();
  const query = useQuery({
    ...estimateQuery(id, settings.revision),
    refetchOnWindowFocus: false,
    // 構築が終わったら、開いたままでも再構築できるようにする（#7170）。
    refetchInterval: ({ state }) => state.data?.blocking_reason === "BUSY" ? 5000 : false,
  });
  const start = useMutation({
    retry: false,
    mutationFn: ({ request_key, config_revision, generation, manifest_digest, policy_digest }: Estimate & { request_key: string }) =>
      graphPost<Build>(id, "builds", {
        request_key, config_revision, generation, manifest_digest, policy_digest,
      }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["kb-graph-history", id] });
      void cache.invalidateQueries({ queryKey: ["kb-graph-overview", id] });
      toast.success(t("knowledgeBases.graph.accepted"));
      onStarted();
    },
  });
  const manualRefresh = useActionPending();
  const recheck = async () => {
    start.reset();
    // 見積もりは設定の版ごと。設定を待ってから今の版で取り、両方の成功で成功とする（#7185）。
    const { isSuccess, data: latest } = await onRefreshSettings();
    if (!isSuccess || !latest) return { isSuccess: false };
    return cache.fetchQuery(estimateQuery(id, latest.revision))
      .then(() => ({ isSuccess: true }), () => ({ isSuccess: false }));
  };
  // 回すのは押したボタンだけ（buttons.md §8）。案内の「再試行」は別に持つ。
  const noticeRetry = useActionPending();
  const refresh = (pressed: typeof manualRefresh) => () => void pressed.track(() => notifyRefreshSuccess(t("common.action.refreshed"), recheck()));
  const reasonId = useId();
  if (query.isPending) return <TimedLoadingState operationKey={`graph-estimate-${id}`} label={t("knowledgeBases.graph.checking")}>
    <FormSkeleton fields={2} /></TimedLoadingState>;
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.checkError")} 
    retrying={manualRefresh.pending} onRetry={() => void manualRefresh.track(recheck)} />;
  const data = query.data;
  const stale = data.config_revision !== settings.revision || (start.error instanceof ApiError && start.error.status === 409);
  const reason = data.blocking_reason ?? (!data.can_start || !data.policy_digest ? "WORKER_UNAVAILABLE" : null);
  const { config } = settings;
  const summary = [
    [t("knowledgeBases.graph.prepared"), t("knowledgeBases.graph.ratio", { ready: data.ready_count, total: data.document_count })],
    [t("knowledgeBases.graph.volume"), t("knowledgeBases.graph.characters", { count: formatNumber(data.input_characters) })],
    [t("knowledgeBases.graph.settings"), t("knowledgeBases.graph.version", { version: settings.revision })],
    [t("knowledgeBases.graph.extractModel"), data.extraction_model ?? t("knowledgeBases.graph.unset")],
    [t("knowledgeBases.graph.embedModel"), data.embedding_model ?? t("knowledgeBases.graph.unset")],
    [t("knowledgeBases.graph.mode"), t(`knowledgeBases.graph.${config.mode}`)],
  ];
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
    <section aria-label={t("knowledgeBases.graph.target")} className="space-y-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{t("knowledgeBases.graph.target")}</h3>
        <Button type="button" variant="secondary" size="sm" className="sm:ml-auto" icon={RefreshCw} disabled={start.isPending || noticeRetry.pending}
          loading={manualRefresh.pending}
          onClick={refresh(manualRefresh)}>{t("knowledgeBases.graph.recheck")}</Button>
      </div>
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {summary.map(([label, value]) => <div key={label} className="min-w-0">
          <dt className="text-xs text-fg-muted">{label}</dt>
          <dd className="mt-1 break-all text-sm font-medium">{value}</dd>
        </div>)}
      </dl>
    </section>
    {stale ? <Banner severity="warning" title={t("knowledgeBases.graph.stale")} /> :
      reason ? <div id={reasonId}>
        {reason === "WORKER_UNAVAILABLE" && data.missing.length ? <GraphRequirementsNotice title={t("knowledgeBases.graph.blocked.requirements")}
          reasons={data.missing} extractionModel={data.extraction_model} embeddingModel={data.embedding_model}
          retrying={noticeRetry.pending} retryDisabled={manualRefresh.pending} onRetry={refresh(noticeRetry)} />
          : <Banner severity="warning" title={t(`knowledgeBases.graph.blocked.${reason}`, {
            count: formatNumber(data.document_count), limit: formatNumber(data.max_documents ?? 0),
          })} />}
      </div> : <CombinedBanner items={[
        { id: "cost", severity: "warning", title: t("knowledgeBases.graph.costWarning") },
        start.isError && { id: "error", severity: "danger", title: t("knowledgeBases.graph.startError") },
      ]} />}
    <Button type="button" className="justify-self-start" icon={Play} disabled={stale || !!reason || query.isFetching || manualRefresh.pending || noticeRetry.pending} loading={start.isPending}
      aria-describedby={!stale && reason ? reasonId : undefined} onClick={() => start.mutate(data)}>{t(data.generation ? "knowledgeBases.graph.rebuild" : "knowledgeBases.graph.start")}</Button>
  </div>;
}
