import { Banner, CombinedBanner, Button, FormSkeleton, TimedLoadingState, notifyRefreshSuccess, useActionPending } from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GitCompareArrows, Play, RefreshCw, RotateCcw } from "lucide-react";
import { useId } from "react";
import { GraphRequirementsNotice, type GraphRequirement } from "@/components/graph/GraphRequirementsNotice";
import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { ApiError } from "@/lib/api";
import { formatNumber } from "@production-ready/system-settings/rag-screens/lib/format";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { useGraphOverview } from "./GraphOverview";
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

/** 名前を並べるファイルの数。残りは数だけを出す。 */
const FAILED_SHOWN = 10;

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
  const overview = useGraphOverview(id, settings.revision);
  const start = useMutation({
    retry: false,
    mutationFn: async ({ kind, request_key, config_revision, generation, manifest_digest, policy_digest }: Estimate & Pick<Build, "kind"> & { request_key: string }) => {
      try {
        return await graphPost<Build>(id, "builds", {
          kind, request_key, config_revision, generation, manifest_digest, policy_digest,
        });
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        // ほかの人が先に始めた・上限に達したときは、読み直した状態の案内を出す。対象や設定が変わったと
        // みなすのは、ほかに理由が無いときだけ（#7614）。
        void cache.invalidateQueries({ queryKey: ["kb-graph-history", id] });
        const [{ data: latest }] = await Promise.all([query.refetch(), overview.refetch()]);
        if (latest?.blocking_reason) return null;
        throw error;
      }
    },
    onSuccess: (build, { kind }) => {
      if (!build) return;
      void cache.invalidateQueries({ queryKey: ["kb-graph-history", id] });
      void cache.invalidateQueries({ queryKey: ["kb-graph-overview", id] });
      toast.success(t(kind === "diff" ? "knowledgeBases.graph.diffAccepted" : "knowledgeBases.graph.accepted"));
      onStarted();
    },
  });
  const manualRefresh = useActionPending();
  const recheck = async () => {
    start.reset();
    // 見積もりは設定の版ごと。設定を待ってから今の版で取り、両方の成功で成功とする（#7185）。
    const { isSuccess, data: latest } = await onRefreshSettings();
    if (!isSuccess || !latest) return { isSuccess: false };
    void cache.invalidateQueries({ queryKey: ["kb-graph-overview", id] });
    return cache.fetchQuery(estimateQuery(id, latest.revision))
      .then(() => ({ isSuccess: true }), () => ({ isSuccess: false }));
  };
  // 回すのは押したボタンだけ（buttons.md §8）。案内の「再試行」は別に持つ。
  const noticeRetry = useActionPending();
  const refresh = (pressed: typeof manualRefresh) => () => void pressed.track(() => notifyRefreshSuccess(t("common.action.refreshed"), recheck()));
  const reasonId = useId();
  const unchangedId = useId();
  if (query.isPending) return <TimedLoadingState operationKey={`graph-estimate-${id}`} label={t("knowledgeBases.graph.checking")}>
    <FormSkeleton fields={2} /></TimedLoadingState>;
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.checkError")} 
    retrying={manualRefresh.pending} onRetry={() => void manualRefresh.track(recheck)} />;
  const data = query.data;
  const stale = data.config_revision !== settings.revision || (start.error instanceof ApiError && start.error.status === 409);
  const reason = data.blocking_reason ?? (!data.can_start || !data.policy_digest ? "WORKER_UNAVAILABLE" : null);
  const { config } = settings;
  const { published, active_build: active, diff_blocked: why, failed_files: failed = [], diff_unfinished: unfinished } = overview.data ?? {};
  // 差分を使えないときは、理由を示して再構築だけを出す。変更が無いときは、押せない理由だけを変える。
  const diff = !!published && (!why || why === "NO_CHANGE");
  const rebuildReason = published && why && why !== "NO_CHANGE" && why !== "NOT_BUILT" ? why : null;
  const retry = diff && (failed.length > 0 || unfinished);
  const disabled = stale || !!reason || query.isFetching || overview.isPending || manualRefresh.pending || noticeRetry.pending;
  const pending = (kind: Build["kind"]) => start.isPending && start.variables.kind === kind;
  const summary = [
    [t("knowledgeBases.graph.prepared"), t("knowledgeBases.graph.ratio", { ready: data.ready_count, total: data.document_count })],
    [t("knowledgeBases.graph.volume"), t("knowledgeBases.graph.characters", { count: formatNumber(data.input_characters) })],
    [t("knowledgeBases.graph.settings"), t("knowledgeBases.graph.version", { version: settings.revision })],
    [t("knowledgeBases.graph.extractModel"), data.extraction_model ?? t("knowledgeBases.graph.unset")],
    [t("knowledgeBases.graph.embedModel"), data.embedding_model ?? t("knowledgeBases.graph.unset")],
    [t("knowledgeBases.graph.mode"), t(`knowledgeBases.graph.${config.mode}`)],
  ];
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-block">
    <section aria-label={t("knowledgeBases.graph.target")} className="space-y-block rounded-lg border border-border p-frame">
      <div className="flex flex-wrap items-center gap-action">
        <h3 className="text-sm font-semibold">{t("knowledgeBases.graph.target")}</h3>
        <Button type="button" variant="secondary" size="sm" className="sm:ml-auto" icon={RefreshCw} disabled={start.isPending || noticeRetry.pending}
          loading={manualRefresh.pending}
          onClick={refresh(manualRefresh)}>{t("knowledgeBases.graph.recheck")}</Button>
      </div>
      <dl className="grid grid-cols-1 gap-block sm:grid-cols-2 lg:grid-cols-3">
        {summary.map(([label, value]) => <div key={label} className="space-y-text min-w-0">
          <dt className="text-xs text-fg-muted">{label}</dt>
          <dd className="break-all text-sm font-medium">{value}</dd>
        </div>)}
      </dl>
    </section>
    {stale ? <Banner severity="warning" title={t("knowledgeBases.graph.stale")} /> :
      reason ? <div id={reasonId}>
        {reason === "WORKER_UNAVAILABLE" && data.missing.length ? <GraphRequirementsNotice title={t("knowledgeBases.graph.blocked.requirements")}
          reasons={data.missing} extractionModel={data.extraction_model} embeddingModel={data.embedding_model}
          retrying={noticeRetry.pending} retryDisabled={manualRefresh.pending} onRetry={refresh(noticeRetry)} />
          : <Banner severity="warning" title={t(reason === "BUSY" && active?.kind === "diff" ? "knowledgeBases.graph.blocked.REFLECTING" : `knowledgeBases.graph.blocked.${reason}`, {
            count: formatNumber(data.document_count), limit: formatNumber(data.max_documents ?? 0),
          })} />}
      </div> : <CombinedBanner items={[
        !!rebuildReason && { id: "rebuild", severity: "info", title: t(`knowledgeBases.graph.rebuildOnly.${rebuildReason}`) },
        diff && failed.length > 0 && { id: "failed", severity: "warning", title: t("knowledgeBases.graph.failedFiles", { count: failed.length }),
          children: <ul className="list-disc break-all pl-5">{failed.slice(0, FAILED_SHOWN).map((name, index) => <li key={index}>{name}</li>)}
            {failed.length > FAILED_SHOWN && <li>{t("knowledgeBases.graph.failedMore", { count: failed.length - FAILED_SHOWN })}</li>}</ul> },
        diff && !!unfinished && { id: "unfinished", severity: "warning", title: t("knowledgeBases.graph.unfinished") },
        { id: "cost", severity: "warning", title: t(diff ? "knowledgeBases.graph.diffCost" : "knowledgeBases.graph.costWarning") },
        start.isError && { id: "error", severity: "danger", title: t("knowledgeBases.graph.startError") },
      ]} />}
    <div className="flex flex-wrap items-center gap-action">
      {diff && <Button type="button" icon={retry ? RotateCcw : GitCompareArrows} disabled={disabled || why === "NO_CHANGE" || pending("full")} loading={pending("diff")}
        aria-describedby={reason ? (stale ? undefined : reasonId) : why ? unchangedId : undefined}
        onClick={() => start.mutate({ ...data, kind: "diff" })}>{t(retry ? "knowledgeBases.graph.retryDiff" : "knowledgeBases.graph.applyDiff")}</Button>}
      <Button type="button" variant={diff ? "secondary" : "primary"} icon={Play} disabled={disabled || pending("diff")} loading={pending("full")}
        aria-describedby={!stale && reason ? reasonId : undefined}
        onClick={() => start.mutate({ ...data, kind: "full" })}>{t(data.generation ? "knowledgeBases.graph.rebuild" : "knowledgeBases.graph.start")}</Button>
      {diff && why === "NO_CHANGE" && !reason && <p id={unchangedId} className="text-sm text-fg-muted">{t("knowledgeBases.graph.unchanged")}</p>}
    </div>
  </div>;
}
