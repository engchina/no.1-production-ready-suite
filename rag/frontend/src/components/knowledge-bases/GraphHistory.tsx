import { deletedUserLabel } from "@production-ready/system-settings";
import {
  Banner, Button, DataTable, DEFAULT_PAGE_SIZE, INFORMATION_TABLE_ROW_CLASS, INFORMATION_TABLE_VISIBLE_ROWS,
  ListSkeleton, OffsetPagination, StatusBadge, TimedLoadingState, type StatusVariant,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { request } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { paginationLabels } from "@/lib/pagination-labels";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { graphCost, GraphUsage } from "./GraphUsage";
import { graphPath, graphPost, type Build } from "./kb-graph";

const status: Record<Build["state"], StatusVariant> = {
  QUEUED: "neutral", RUNNING: "info", CANCELLING: "warning", REVIEW: "warning",
  PUBLISHED: "success", FAILED: "danger", CANCELLED: "neutral", STALE: "warning",
};

type PublishReview = {
  state: "REVIEW";
  build_id: string;
  restore_confirmation: string;
  all_hidden: boolean;
  incomplete: boolean;
};

type Action = "publish" | "cancel";

export function GraphHistory({ id, archived, denied, onPublished }: { id: string; archived: boolean; denied: boolean; onPublished: (build: string) => void }) {
  const confirm = useConfirm();
  const access = useGraphPermissions(id);
  const canPublish = (row: Build) => !denied && !archived && access.publish && row.state === "REVIEW";
  const canCancel = (row: Build) => !denied && access.build && ["QUEUED", "RUNNING", "REVIEW"].includes(row.state);
  const cache = useQueryClient();
  const usageTrigger = useRef<HTMLButtonElement>(null);
  const [usageId, setUsageId] = useState<string>();
  const action = useMutation({
    retry: false,
    mutationFn: async ({ buildId, operation }: { buildId: string; operation: Action }) => {
      const path = `builds/${encodeURIComponent(buildId)}/${operation}`;
      const result = await graphPost<Build | PublishReview>(id, path);
      if (operation !== "publish") return;
      if (result.state !== "REVIEW" || !("restore_confirmation" in result)) return result;
      if (result.build_id !== buildId) throw new Error(t("knowledgeBases.graph.actionError"));
      const accepted = await confirm({
        title: t("knowledgeBases.graph.restoreTitle"),
        description: result.incomplete ? t("knowledgeBases.graph.restoreIncomplete")
          : result.all_hidden ? t("knowledgeBases.graph.restoreAll") : t("knowledgeBases.graph.restoreHint"),
        confirmLabel: t("knowledgeBases.graph.restoreApprove"),
        tone: "danger", dismissOnOverlay: false,
      });
      if (accepted) return graphPost<Build>(id, path, { restore_unmatched: result.restore_confirmation });
    },
    onSuccess: (build) => {
      if (build?.state === "PUBLISHED") onPublished(build.build_id);
    },
    onSettled: () => cache.invalidateQueries({ queryKey: ["kb-graph-history", id] }),
  });
  async function execute(row: Build, operation: Action) {
    const accepted = await confirm({
      title: t(`knowledgeBases.graph.${operation}Title`),
      description: t(archived && operation === "cancel" ? "knowledgeBases.graph.cancelArchivedHint" : `knowledgeBases.graph.${operation}Hint`, { date: formatDateTime(row.created_at), revision: row.config_revision }),
      confirmLabel: t(`knowledgeBases.graph.${operation}`),
      tone: operation === "cancel" ? "danger" : "warning", dismissOnOverlay: false,
    });
    if (accepted) action.mutate({ buildId: row.build_id, operation });
  }
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState<number>(DEFAULT_PAGE_SIZE);
  const query = useQuery({
    queryKey: ["kb-graph-history", id, offset, limit],
    queryFn: ({ signal }) => request<{ items: Build[]; total: number }>(
      `${graphPath(id)}/builds?offset=${offset}&limit=${limit}`, { signal }),
    refetchInterval: ({ state }) => state.data?.items.some((b) =>
      ["RUNNING", "QUEUED", "CANCELLING"].includes(b.state)) ? 5000 : false,
  });
  // 自動公開も履歴で遷移を確認した時点で反映する。過去の公開行を開いただけでは図を消さない。
  const previous = useRef<Build[]>([]);
  useEffect(() => {
    if (!query.data) return;
    const published = query.data.items.find((build) => build.state === "PUBLISHED" &&
      previous.current.some((row) => row.build_id === build.build_id && row.state !== "PUBLISHED"));
    previous.current = query.data.items;
    if (published) onPublished(published.build_id);
  }, [query.data, onPublished]);
  if (query.isPending) return <TimedLoadingState operationKey={`graph-history-${id}`} label={t("knowledgeBases.graph.historyLoading")}>
    <ListSkeleton rows={3} /></TimedLoadingState>;
  if (query.isError) return <ApiErrorState error={query.error} fallback={t("knowledgeBases.graph.historyError")} onRetry={() => void query.refetch()} />;
  const { items, total } = query.data;
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] justify-items-start gap-3">
    <Button type="button" variant="secondary" icon={RefreshCw} loading={query.isFetching} onClick={() => void query.refetch()}>
      {t("knowledgeBases.graph.refresh")}
    </Button>
    {action.isError && <Banner severity="danger" title={t("knowledgeBases.graph.actionError")} />}
    {total === 0 ? <EmptyState title={t("knowledgeBases.graph.noHistory")} /> :
      <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
        <DataTable<Build> stickyHeader visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} rows={items} getRowKey={(row) => row.build_id}
          ariaLabel={t("knowledgeBases.graph.history")} rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
          columns={[
            { key: "created", rowHeader: true, header: t("knowledgeBases.graph.requested"), className: "tnum whitespace-nowrap", render: (row) => formatDateTime(row.created_at) },
            { key: "state", header: t("knowledgeBases.graph.state"), render: (row) => <>
              <StatusBadge variant={status[row.state]} icon label={t(`knowledgeBases.graph.state.${row.state}`)} />
              {(canPublish(row) || canCancel(row)) && <div className="mt-2 flex flex-wrap gap-2">
                {canPublish(row) && <Button type="button" icon={Upload} disabled={action.isPending}
                  onClick={() => void execute(row, "publish")}>{t("knowledgeBases.graph.publish")}</Button>}
                {canCancel(row) && <Button type="button" variant="secondary" icon={X} disabled={action.isPending}
                  onClick={() => void execute(row, "cancel")}>{t("knowledgeBases.graph.cancel")}</Button>}
              </div>}
              {row.error_code && <p className="break-all font-mono text-xs text-fg-muted">{row.error_code}</p>}
            </> },
            { key: "revision", header: t("knowledgeBases.graph.revision"), render: (row) => row.config_revision },
            { key: "attempt", header: t("knowledgeBases.graph.attempt"), render: (row) => row.attempt },
            { key: "mapping", header: t("knowledgeBases.graph.mapping"), render: (row) =>
              row.relation_mapping_status ? <>
                <p>{t(`knowledgeBases.graph.mapping.${row.relation_mapping_status}`)}</p>
                {row.relation_mapping_status !== "REDACTED" && row.relation_mapping_status !== "NOT_REQUESTED" && <p className="text-xs text-fg-muted">
                  {row.relation_mapping_calls == null || row.relation_mapping_proposed == null
                    ? t("knowledgeBases.graph.usageUnavailable")
                    : t("knowledgeBases.graph.mappingCounts", {
                      calls: row.relation_mapping_calls, count: row.relation_mapping_proposed,
                    })}
                </p>}
              </> : t("knowledgeBases.graph.unknown") },
            { key: "started", header: t("knowledgeBases.graph.started"), className: "tnum whitespace-nowrap", render: (row) => formatDateTime(row.started_at) },
            { key: "finished", header: t("knowledgeBases.graph.finished"), className: "tnum whitespace-nowrap", render: (row) => formatDateTime(row.finished_at) },
            { key: "cost", header: t("knowledgeBases.graph.cost"), className: "tnum whitespace-nowrap", render: (row) =>
              <>
                <p>{graphCost(row)}</p>
                <Button type="button" size="sm" variant="secondary" className="mt-1" aria-haspopup="dialog"
                  aria-label={t("knowledgeBases.graph.usageOpen", { date: formatDateTime(row.created_at) })}
                  onClick={(e) => { usageTrigger.current = e.currentTarget; setUsageId(row.build_id); }}>{t("knowledgeBases.graph.usage")}</Button>
              </> },
            { key: "actor", header: t("knowledgeBases.graph.actor"), className: "break-all", render: (row) => row.actor_display_name?.trim() || deletedUserLabel() },
          ]} />
        <GraphUsage trigger={usageTrigger} row={items.find(row => row.build_id === usageId)} onClose={() => setUsageId(undefined)} />
        <OffsetPagination total={total} offset={offset} limit={limit} count={items.length}
          onPageChange={(_, nextOffset) => setOffset(nextOffset)} onPageSizeChange={(size) => { setLimit(size); setOffset(0); }}
          labels={paginationLabels()} ariaLabel={t("knowledgeBases.graph.pagination")} />
      </div>}
  </div>;
}
