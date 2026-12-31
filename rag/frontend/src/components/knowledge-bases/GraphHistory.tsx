import { deletedUserLabel } from "@production-ready/system-settings";
import {
  MessageText,
  Banner, Button, DataTable, DEFAULT_PAGE_SIZE, INFORMATION_TABLE_ROW_CLASS, INFORMATION_TABLE_VISIBLE_ROWS,
  ListSkeleton, OffsetPagination, StatusBadge, TimedLoadingState, notifyRefreshSuccess, type StatusVariant, useActionPending,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiErrorState, EmptyState } from "@production-ready/system-settings/rag-screens/StateViews";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { request } from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t } from "@/lib/i18n";
import { paginationLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { GraphUsage } from "./GraphUsage";
import { buildState, graphPath, graphPost, type Build } from "./kb-graph";

const status: Record<Build["state"], StatusVariant> = {
  QUEUED: "neutral", RUNNING: "info", CANCELLING: "warning",
  PUBLISHED: "success", FAILED: "danger", CANCELLED: "neutral", STALE: "warning", DELETED: "neutral",
};

export function GraphHistory({ id, denied }: { id: string; denied: boolean }) {
  const confirm = useConfirm();
  const access = useGraphPermissions(id);
  const canCancel = (row: Build) => !denied && access.build && row.kind !== "diff" && ["QUEUED", "RUNNING"].includes(row.state);
  const cache = useQueryClient();
  const usageTrigger = useRef<HTMLButtonElement>(null);
  const [usageId, setUsageId] = useState<string>();
  const cancel = useMutation({
    retry: false,
    mutationFn: (buildId: string) => graphPost<Build>(id, `builds/${encodeURIComponent(buildId)}/cancel`),
    onSettled: () => cache.invalidateQueries({ queryKey: ["kb-graph-history", id] }),
  });
  // 押したボタンは処理中の表示にする（押せなくすると、確認を閉じた後のフォーカスが戻らない。#7139）。
  const cancelling = (row: Build) => cancel.isPending && cancel.variables === row.build_id;
  async function askCancel(row: Build) {
    const accepted = await confirm({
      title: t("knowledgeBases.graph.cancelTitle"),
      description: t("knowledgeBases.graph.cancelHint", { date: formatDateTime(row.created_at), revision: row.config_revision }),
      confirmLabel: t("knowledgeBases.graph.cancel"), tone: "danger", dismissOnOverlay: false,
    });
    if (accepted) cancel.mutate(row.build_id);
  }
  const manualRefresh = useActionPending();
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState<number>(DEFAULT_PAGE_SIZE);
  const query = useQuery({
    queryKey: ["kb-graph-history", id, offset, limit],
    queryFn: ({ signal }) => request<{ items: Build[]; total: number }>(
      `${graphPath(id)}/builds?offset=${offset}&limit=${limit}`, { signal }),
    refetchInterval: ({ state }) => state.data?.items.some((b) =>
      ["RUNNING", "QUEUED", "CANCELLING"].includes(b.state)) ? 5000 : false,
  });
  // 履歴で公開を確認した時点で、公開中の版（下の図）も読み直す。
  const previous = useRef<Build[]>([]);
  useEffect(() => {
    if (!query.data) return;
    const published = query.data.items.find((build) => build.state === "PUBLISHED" &&
      previous.current.some((row) => row.build_id === build.build_id && row.state !== "PUBLISHED"));
    previous.current = query.data.items;
    if (published) void cache.invalidateQueries({ queryKey: ["kb-graph-overview", id] });
  }, [query.data, cache, id]);
  if (query.isPending) return <TimedLoadingState operationKey={`graph-history-${id}`} label={t("knowledgeBases.graph.historyLoading")}>
    <ListSkeleton rows={3} /></TimedLoadingState>;
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.historyError")} onRetry={() => void query.refetch()} />;
  const { items, total } = query.data;
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
    <Button type="button" variant="secondary" size="sm" className="justify-self-end" icon={RefreshCw} loading={manualRefresh.pending} onClick={() => {
      if (cancel.isError) cancel.reset();
      void manualRefresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), query.refetch()));
    }}>
      {t("knowledgeBases.graph.refresh")}
    </Button>
    {cancel.isError && <Banner severity="danger" title={t("knowledgeBases.graph.actionError")} />}
    {total === 0 ? <EmptyState title={t("knowledgeBases.graph.noHistory")} /> :
      <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
        <DataTable<Build> stickyHeader visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} rows={items} getRowKey={(row) => row.build_id}
          ariaLabel={t("knowledgeBases.graph.history")} rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
          columns={[
            { key: "created", rowHeader: true, header: t("knowledgeBases.graph.requested"), className: "tnum whitespace-nowrap", render: (row) => formatDateTime(row.created_at) },
            { key: "kind", header: t("knowledgeBases.graph.kind"), className: "whitespace-nowrap", render: (row) => <>
              {t(`knowledgeBases.graph.kind.${row.kind}`)}
              {row.diff && <p className="tnum text-xs text-fg-muted">{t("knowledgeBases.graph.kind.counts", row.diff)}</p>}
            </> },
            { key: "state", header: t("knowledgeBases.graph.state"), render: (row) => <>
              <StatusBadge variant={status[row.state]} icon label={buildState(row)} />
              {canCancel(row) && <div className="mt-2">
                <Button type="button" variant="secondary" icon={X} loading={cancelling(row)}
                  disabled={cancel.isPending && !cancelling(row)} onClick={() => void askCancel(row)}>{t("knowledgeBases.graph.cancel")}</Button>
              </div>}
              {(row.error_code === "PUBLISH_FAILED" || row.error_code === "DIFF_PARTIAL" || row.error_code === "DIFF_UNFINISHED") &&
                <p className="min-w-48"><MessageText text={t(`knowledgeBases.graph.error.${row.error_code}`)} /></p>}
              {row.error_code && <p className="break-all font-mono text-xs text-fg-muted">{row.error_code}</p>}
            </> },
            { key: "revision", header: t("knowledgeBases.graph.revision"), render: (row) => row.config_revision },
            { key: "attempt", header: t("knowledgeBases.graph.attempt"), render: (row) => row.attempt },
            { key: "started", header: t("knowledgeBases.graph.started"), className: "tnum whitespace-nowrap", render: (row) => formatDateTime(row.started_at) },
            { key: "finished", header: t("knowledgeBases.graph.finished"), className: "tnum whitespace-nowrap", render: (row) => formatDateTime(row.finished_at) },
            { key: "usage", header: t("knowledgeBases.graph.usage"), className: "tnum whitespace-nowrap", render: (row) =>
              <Button type="button" size="sm" variant="secondary" aria-haspopup="dialog"
                aria-label={t("knowledgeBases.graph.usageOpen", { date: formatDateTime(row.created_at) })}
                onClick={(e) => { usageTrigger.current = e.currentTarget; setUsageId(row.build_id); }}>{t("knowledgeBases.graph.usageShow")}</Button> },
            { key: "actor", header: t("knowledgeBases.graph.actor"), className: "break-all", render: (row) => row.actor_display_name?.trim() || deletedUserLabel() },
          ]} />
        <GraphUsage trigger={usageTrigger} row={items.find(row => row.build_id === usageId)} onClose={() => setUsageId(undefined)} />
        <OffsetPagination total={total} offset={offset} limit={limit} count={items.length}
          onPageChange={(_, nextOffset) => setOffset(nextOffset)} onPageSizeChange={(size) => { setLimit(size); setOffset(0); }}
          labels={paginationLabels()} ariaLabel={t("knowledgeBases.graph.pagination")} />
      </div>}
  </div>;
}
