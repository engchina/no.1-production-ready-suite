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
import { ApiError, request } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { paginationLabels } from "@/lib/pagination-labels";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { GraphReviewNotice, isOutdatedReview } from "./GraphReviewNotice";
import { GraphInspection } from "./GraphInspection";
import { GraphUsage } from "./GraphUsage";
import { graphPath, graphPost, type Build } from "./kb-graph";

const status: Record<Build["state"], StatusVariant> = {
  QUEUED: "neutral", RUNNING: "info", CANCELLING: "warning", REVIEW: "warning",
  PUBLISHED: "success", FAILED: "danger", CANCELLED: "neutral", STALE: "warning", DELETED: "neutral",
};

type PublishReview = {
  state: "REVIEW";
  build_id: string;
  restore_confirmation?: string | null;
  draft_confirmation?: string | null;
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
      const invalid = () => new Error(t("knowledgeBases.graph.actionError"));
      if (result.build_id !== buildId) throw invalid();
      if (result.state === "PUBLISHED") return result;
      if (result.state !== "REVIEW" || !("restore_confirmation" in result || "draft_confirmation" in result)) throw invalid();

      const { draft_confirmation: drafts, restore_confirmation: hidden } = result;
      const valid = (token?: string | null) => token == null || (typeof token === "string" && /^[a-f0-9]{64}$/.test(token));
      if ((!drafts && !hidden) || !valid(drafts) || !valid(hidden) ||
        typeof result.incomplete !== "boolean" || typeof result.all_hidden !== "boolean" ||
        (!hidden && (result.incomplete || result.all_hidden))) throw invalid();
      const restore = result.incomplete ? t("knowledgeBases.graph.restoreIncomplete")
        : result.all_hidden ? t("knowledgeBases.graph.restoreAll") : t("knowledgeBases.graph.restoreHint");
      const accepted = await confirm({
        title: drafts ? (hidden ? t("knowledgeBases.graph.bothTitle") : t("knowledgeBases.graph.draftsTitle"))
          : t("knowledgeBases.graph.restoreTitle"),
        description: drafts && hidden ? t("knowledgeBases.graph.bothHint", { drafts: t("knowledgeBases.graph.draftsHint"), restore })
          : drafts ? t("knowledgeBases.graph.draftsHint") : restore,
        confirmLabel: drafts ? t("knowledgeBases.graph.risksApprove") : t("knowledgeBases.graph.restoreApprove"),
        tone: "danger", dismissOnOverlay: false,
      });
      if (!accepted) return;
      const published = await graphPost<Build>(id, path, {
        ...(drafts && { acknowledge_drafts: drafts }),
        ...(hidden && { restore_unmatched: hidden }),
      });
      if (published.build_id !== buildId || published.state !== "PUBLISHED") throw invalid();
      return published;
    },
    onSuccess: (build) => {
      if (build?.state === "PUBLISHED") onPublished(build.build_id);
    },
    onSettled: () => cache.invalidateQueries({ queryKey: ["kb-graph-history", id] }),
  });
  // 押したボタンは処理中の表示にする（押せなくすると、確認を閉じた後のフォーカスが戻らない。#7139）。
  const running = (row: Build, operation: Action) =>
    action.isPending && action.variables.buildId === row.build_id && action.variables.operation === operation;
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
    // 自動公開では、公開が終わるまでの間だけ確認待ちになる。そこで更新を止めない（#7170）。
    refetchInterval: ({ state }) => state.data?.items.some((b) =>
      ["RUNNING", "QUEUED", "CANCELLING", "REVIEW"].includes(b.state)) ? 5000 : false,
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
  const outdated = action.variables?.operation === "publish" && isOutdatedReview(action.error);
  const candidate = outdated && items.find((row) => row.build_id === action.variables?.buildId && canPublish(row));
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] justify-items-start gap-3">
    <Button type="button" variant="secondary" icon={RefreshCw} loading={query.isFetching} onClick={() => {
      if (action.isError) action.reset();
      void query.refetch();
    }}>
      {t("knowledgeBases.graph.refresh")}
    </Button>
    {candidate && <GraphReviewNotice canCancel={canCancel(candidate)} />}
    {action.isError && !outdated && <Banner severity="danger" title={action.variables?.operation === "publish" &&
      action.error instanceof ApiError && action.error.status === 409
      ? t("knowledgeBases.graph.publishConflict") : t("knowledgeBases.graph.actionError")} />}
    {total === 0 ? <EmptyState title={t("knowledgeBases.graph.noHistory")} /> :
      <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
        <DataTable<Build> stickyHeader visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} rows={items} getRowKey={(row) => row.build_id}
          ariaLabel={t("knowledgeBases.graph.history")} rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
          columns={[
            { key: "created", rowHeader: true, header: t("knowledgeBases.graph.requested"), className: "tnum whitespace-nowrap", render: (row) => formatDateTime(row.created_at) },
            { key: "state", header: t("knowledgeBases.graph.state"), render: (row) => <>
              <StatusBadge variant={status[row.state]} icon label={t(`knowledgeBases.graph.state.${row.state}`)} />
              {(canPublish(row) || canCancel(row)) && <div className="mt-2 flex flex-wrap gap-2">
                {canPublish(row) && <GraphInspection key={row.build_id} id={id} build={row.build_id} canCancel={canCancel(row)} disabled={action.isPending} />}
                {canPublish(row) && <Button type="button" icon={Upload} loading={running(row, "publish")}
                  disabled={action.isPending && !running(row, "publish")}
                  onClick={() => void execute(row, "publish")}>{t("knowledgeBases.graph.publish")}</Button>}
                {canCancel(row) && <Button type="button" variant="secondary" icon={X} loading={running(row, "cancel")}
                  disabled={action.isPending && !running(row, "cancel")}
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
