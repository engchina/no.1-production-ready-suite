import { Button, CombinedBanner, Skeleton, StatusBadge, notifyRefreshSuccess, useActionPending } from "@production-ready/ui";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2 } from "lucide-react";
import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { ApiError, request } from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { buildState, graphPath, type Build } from "./kb-graph";

type Overview = {
  published: {
    build_id: string; generation: number; config_revision: number; published_at: string;
    document_count: number | null; node_count: number | null; edge_count: number | null;
  } | null;
  added_count: number | null; removed_count: number | null; changed_count: number | null;
  change_reasons: ("CONTENT" | "MEMBERSHIP" | "CONFIG" | "MANIFEST")[];
  active_build: Build | null;
  /** 差分を反映できない理由。 */
  diff_blocked: "NOT_BUILT" | "REBUILD_ONCE" | "SETTINGS_CHANGED" | "MODEL_CHANGED" | "NO_CHANGE" | null;
  /** 前の反映で、一部の内容を取り込めなかったファイル。 */
  failed_files: string[];
  diff_unfinished: boolean;
};

/** 版ごとに DB の物を順に消してから応答するので、既定の 30 秒では打ち切られる。 */
const DELETE_TIMEOUT_MS = 120_000;

function count(value: number | null) {
  return value == null ? t("knowledgeBases.graph.unknown") : t("knowledgeBases.graph.overview.count", { value });
}

/** 公開中の版。構築の途中は読み直し、終わりを知る。 */
export function useGraphOverview(id: string, revision: number, enabled = true) {
  return useQuery({
    queryKey: ["kb-graph-overview", id, revision], enabled,
    queryFn: ({ signal }) => request<Overview>(`${graphPath(id)}/overview`, { signal }),
    retry: false,
    refetchOnMount: "always",
    refetchInterval: ({ state }) => state.data?.active_build ? 5000 : false,
    // 設定を保存しても、読み直すまで下の図を消さない。
    placeholderData: keepPreviousData,
  });
}

export function GraphOverview({ id, revision }: { id: string; revision: number }) {
  const access = useGraphPermissions(id);
  const cache = useQueryClient();
  const confirm = useConfirm();
  const remove = useMutation({
    retry: false,
    mutationFn: () => request<{ remaining: number }>(graphPath(id), { method: "DELETE" }, { timeoutMs: DELETE_TIMEOUT_MS }),
    onSuccess: ({ remaining }) => {
      if (!remaining) toast.success(t("knowledgeBases.graph.deleted"));
    },
    onSettled: () => Promise.all(["overview", "estimate", "history"].map((name) =>
      cache.invalidateQueries({ queryKey: [`kb-graph-${name}`, id] }))),
  });
  const query = useGraphOverview(id, revision);
  const manualRefresh = useActionPending();
  if (query.isPending) return <Skeleton className="h-24 w-full" />;
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.overview.error")} onRetry={() => void query.refetch()} />;
  const { published, change_reasons: changes, active_build: active } = query.data;
  const stats = published && [
    [t("knowledgeBases.graph.overview.release"), formatDateTime(published.published_at)],
    [t("knowledgeBases.graph.overview.revision"), String(published.config_revision)],
    [t("knowledgeBases.graph.overview.documents"), count(published.document_count)],
    [t("knowledgeBases.graph.overview.entities"), count(published.node_count)],
    [t("knowledgeBases.graph.overview.relations"), count(published.edge_count)],
  ];
  const askDelete = async () => {
    if (await confirm({
      title: t("knowledgeBases.graph.deleteTitle"), description: t("knowledgeBases.graph.deleteHint"),
      confirmLabel: t("knowledgeBases.graph.delete"), tone: "danger", dismissOnOverlay: false,
    })) remove.mutate();
  };
  return <section aria-label={t("knowledgeBases.graph.overview.title")} className="space-y-block rounded-lg border border-border p-frame">
    <div className="flex flex-wrap items-center gap-action">
      <h3 className="text-sm font-semibold">{t("knowledgeBases.graph.overview.title")}</h3>
      {published ? <StatusBadge icon variant="success" label={t("knowledgeBases.graph.overview.live", { version: published.generation })} />
        : <StatusBadge icon variant="neutral" label={t("knowledgeBases.graph.overview.empty")} />}
      {active && <StatusBadge icon variant="info" label={buildState(active)} />}
      <div className="ml-auto flex flex-wrap gap-action">
        {published && access.publish && <Button size="sm" variant="danger" icon={Trash2} loading={remove.isPending}
          onClick={() => void askDelete()}>{t("knowledgeBases.graph.delete")}</Button>}
        <Button size="sm" variant="secondary" icon={RefreshCw} loading={manualRefresh.pending}
          onClick={() => { remove.reset(); void manualRefresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), query.refetch())); }}>{t("knowledgeBases.graph.overview.refresh")}</Button>
      </div>
    </div>
    {stats && <dl className="grid grid-cols-2 gap-block md:grid-cols-3 xl:grid-cols-5">
      {stats.map(([label, value]) => <div className="space-y-text" key={label}>
        <dt className="text-xs text-fg-muted">{label}</dt>
        <dd className="tnum text-sm font-medium">{value}</dd>
      </div>)}
    </dl>}
    <CombinedBanner items={[
      remove.isError && { id: "error", severity: "danger", title: t(remove.error instanceof ApiError && remove.error.status === 409
        ? "knowledgeBases.graph.deleteBusy" : "knowledgeBases.graph.deleteError") },
      !!remove.data?.remaining && { id: "remaining", severity: "info",
        title: t("knowledgeBases.graph.deleteRemaining", { count: remove.data.remaining }) },
      !!published && changes.length > 0 && { id: "changed", severity: "warning", title: t("knowledgeBases.graph.overview.changed", {
        changes: changes.map((reason) => t(`knowledgeBases.graph.overview.${reason}`)).join("・"),
      }), children: t("knowledgeBases.graph.overview.hint", {
        added: count(query.data.added_count), removed: count(query.data.removed_count), changed: count(query.data.changed_count),
      }) },
    ]} />
  </section>;
}
