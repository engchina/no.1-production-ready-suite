import { Banner, Button, FormSkeleton, TimedLoadingState } from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, RefreshCw } from "lucide-react";
import { useState } from "react";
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
  config_revision: number;
  generation: number;
  manifest_digest: string;
  relation_mapping_max_calls?: 0 | 1;
  relation_mapping_max_candidates?: number;
  policy_digest: string | null;
  extraction_model: string | null;
  embedding_model: string | null;
  can_start: boolean;
  blocking_reason: "BUSY" | "EMPTY" | "INCOMPLETE" | "NO_CONFIG" | "WORKER_UNAVAILABLE" | "RESOURCE_LIMIT" | null;
};

export function GraphBuildPanel({ id, settings, onStarted }: {
  id: string; settings: GraphSettings; onStarted: () => void;
}) {
  const access = useGraphPermissions(id);
  const cache = useQueryClient();
  const [mappingConsent, setMappingConsent] = useState<string | null>(null);
  const [consent, setConsent] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["kb-graph-estimate", id, settings.revision],
    queryFn: async ({ signal }) => ({
      ...await graphPost<Estimate>(id, "estimates", {}, signal),
      // 同じ確認内容の再送には同じキーを使う。再確認では同意も取り直す。
      request_key: requestKey(),
    }),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const start = useMutation({
    retry: false,
    mutationFn: ({ request_key, config_revision, generation, manifest_digest, policy_digest, relation_mapping_max_calls }: Estimate & { request_key: string }) =>
      graphPost<Build>(id, "builds", {
        request_key, config_revision, generation, manifest_digest, policy_digest, accept_unknown_cost: true,
        ...(relation_mapping_max_calls === 1 && { accept_relation_mapping: true }),
      }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["kb-graph-history", id] });
      toast.success(t("knowledgeBases.graph.accepted"));
      onStarted();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        setConsent(null);
        setMappingConsent(null);
      }
    },
  });
  const refresh = () => {
    start.reset();
    setMappingConsent(null);
    setConsent(null);
    void cache.invalidateQueries({ queryKey: ["kb-graph-settings", id] });
    void query.refetch();
  };
  if (query.isPending) return <TimedLoadingState operationKey={`graph-estimate-${id}`} label={t("knowledgeBases.graph.checking")}>
    <FormSkeleton fields={2} /></TimedLoadingState>;
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.checkError")} onRetry={refresh} />;
  const data = query.data;
  const stale = data.config_revision !== settings.revision || (start.error instanceof ApiError && start.error.status === 409);
  const reason = data.blocking_reason ?? (!data.can_start || !data.policy_digest ? "WORKER_UNAVAILABLE" : null);
  const needsMapping = data.relation_mapping_max_calls === 1;
  const mappingChecked = mappingConsent === data.request_key;
  const checked = consent === data.request_key;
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
      reason ? <Banner severity="warning" title={t(`knowledgeBases.graph.blocked.${reason}`)} /> : <>
        {config.mode === "strict" && !config.relation_types.length && <Banner severity="warning" title={t("knowledgeBases.graph.entitiesOnly")} />}
        {!access.publish && <Banner severity="info" title={t("knowledgeBases.graph.buildReview")} />}
        <Banner severity="warning" title={t("knowledgeBases.graph.costWarning")} />
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={checked} disabled={query.isFetching || start.isPending}
            onChange={(event) => setConsent(event.target.checked ? data.request_key : null)} />
          {t("knowledgeBases.graph.consent")}
        </label>
        {needsMapping && <div className="space-y-2">
          <Banner severity="warning" title={data.relation_mapping_max_candidates == null
            ? t("knowledgeBases.graph.mappingLegacy")
            : t("knowledgeBases.graph.mappingNotice", { count: data.relation_mapping_max_candidates })} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={mappingChecked} disabled={query.isFetching || start.isPending}
              onChange={(event) => setMappingConsent(event.target.checked ? data.request_key : null)} />
            {t("knowledgeBases.graph.mappingConsent")}
          </label>
        </div>}
        {start.isError && <Banner severity="danger" title={t("knowledgeBases.graph.startError")} />}
      </>}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" icon={Play} disabled={!checked || (needsMapping && !mappingChecked) || stale || !!reason || query.isFetching} loading={start.isPending}
        onClick={() => start.mutate(data)}>{t("knowledgeBases.graph.start")}</Button>
      <Button type="button" icon={RefreshCw} variant="secondary" disabled={start.isPending} loading={query.isFetching}
        onClick={refresh}>{t("knowledgeBases.graph.recheck")}</Button>
    </div>
  </div>;
}
