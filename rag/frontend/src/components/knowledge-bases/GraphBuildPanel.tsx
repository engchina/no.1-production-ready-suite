import { Banner, CombinedBanner, Button, FormSkeleton, TimedLoadingState } from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, RefreshCw } from "lucide-react";
import { ApiErrorState } from "@/components/StateViews";
import { ApiError } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { graphPost, requestKey, type Build, type GraphSettings } from "./kb-graph";

type Estimate = {
  document_count: number;
  ready_count: number;
  input_characters: number | null;
  max_documents: number | null;
  config_revision: number;
  generation: number;
  manifest_digest: string;
  relation_mapping_max_calls?: 0 | 1;
  relation_mapping_max_candidates?: number;
  policy_digest: string | null;
  extraction_model: string | null;
  embedding_model: string | null;
  can_start: boolean;
  blocking_reason: "BUSY" | "EMPTY" | "INCOMPLETE" | "NO_CONFIG" | "WORKER_UNAVAILABLE" | "DOCUMENT_LIMIT" | "CONCURRENCY_LIMIT" | null;
};

export function GraphBuildPanel({ id, settings, onStarted }: {
  id: string; settings: GraphSettings; onStarted: () => void;
}) {
  const access = useGraphPermissions(id);
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ["kb-graph-estimate", id, settings.revision],
    queryFn: async ({ signal }) => ({
      ...await graphPost<Estimate>(id, "estimates", {}, signal),
      // 同じ確認内容の再送には同じキーを使う。
      request_key: requestKey(),
    }),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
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
      toast.success(t("knowledgeBases.graph.accepted"));
      onStarted();
    },
  });
  const refresh = () => {
    start.reset();
    void cache.invalidateQueries({ queryKey: ["kb-graph-settings", id] });
    void query.refetch();
  };
  if (query.isPending) return <TimedLoadingState operationKey={`graph-estimate-${id}`} label={t("knowledgeBases.graph.checking")}>
    <FormSkeleton fields={2} /></TimedLoadingState>;
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.checkError")} onRetry={refresh} />;
  const data = query.data;
  const stale = data.config_revision !== settings.revision || (start.error instanceof ApiError && start.error.status === 409);
  const reason = data.blocking_reason ?? (!data.can_start || !data.policy_digest ? "WORKER_UNAVAILABLE" : null);
  const { config } = settings;
  const summary = [
    [t("knowledgeBases.graph.prepared"), t("knowledgeBases.graph.ratio", { ready: data.ready_count, total: data.document_count })],
    [t("knowledgeBases.graph.volume"), data.input_characters == null ? t("knowledgeBases.graph.unknown")
      : t("knowledgeBases.graph.characters", { count: formatNumber(data.input_characters) })],
    [t("knowledgeBases.graph.settings"), t("knowledgeBases.graph.version", { version: settings.revision })],
    [t("knowledgeBases.graph.publication"), t(access.publish && config.publication === "automatic" ? "knowledgeBases.graph.autoPublish" : "knowledgeBases.graph.manualPublish")],
    [t("knowledgeBases.graph.extractModel"), data.extraction_model ?? t("knowledgeBases.graph.unknown")],
    [t("knowledgeBases.graph.embedModel"), data.embedding_model ?? t("knowledgeBases.graph.unknown")],
    [t("knowledgeBases.graph.mode"), t(`knowledgeBases.graph.${config.mode}`)],
  ];
  return <div className="min-w-0 space-y-4">
    <dl className="grid grid-cols-1 gap-4 rounded-lg border border-border p-4 sm:grid-cols-2 lg:grid-cols-3">
      {summary.map(([label, value]) => <div key={label} className="min-w-0">
        <dt className="text-xs text-fg-muted">{label}</dt>
        <dd className="mt-1 break-all text-sm font-medium">{value}</dd>
      </div>)}
    </dl>
    {stale ? <Banner severity="warning" title={t("knowledgeBases.graph.stale")} /> :
      reason ? <Banner severity="warning" title={t(`knowledgeBases.graph.blocked.${reason}`, {
        count: formatNumber(data.document_count), limit: formatNumber(data.max_documents ?? 0),
      })} /> : <CombinedBanner items={[
        config.mode === "strict" && !config.relation_types.length && { id: "entities", severity: "warning", title: t("knowledgeBases.graph.entitiesOnly") },
        !access.publish && { id: "review", severity: "info", title: t("knowledgeBases.graph.buildReview") },
        { id: "cost", severity: "warning", title: t("knowledgeBases.graph.costWarning") },
        data.relation_mapping_max_calls === 1 && { id: "mapping", severity: "info", title: data.relation_mapping_max_candidates == null
          ? t("knowledgeBases.graph.mappingLegacy")
          : t("knowledgeBases.graph.mappingNotice", { count: data.relation_mapping_max_candidates }) },
        start.isError && { id: "error", severity: "danger", title: t("knowledgeBases.graph.startError") },
      ]} />}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" icon={Play} disabled={stale || !!reason || query.isFetching} loading={start.isPending}
        onClick={() => start.mutate(data)}>{t(data.generation ? "knowledgeBases.graph.rebuild" : "knowledgeBases.graph.start")}</Button>
      <Button type="button" icon={RefreshCw} variant="secondary" disabled={start.isPending} loading={query.isFetching}
        onClick={refresh}>{t("knowledgeBases.graph.recheck")}</Button>
    </div>
  </div>;
}
