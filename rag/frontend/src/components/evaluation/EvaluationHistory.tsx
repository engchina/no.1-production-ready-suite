import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  type DataTableSort,
  DEFAULT_PAGE_SIZE,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  isDataTableSort,
  ListToolbar,
  OffsetPagination,
  PAGE_SIZE_OPTIONS,
  RowActionMenu,
  RowTitleButton,
  StatusBadge,
  TableSkeleton,
  TimedLoadingState,
  DISPLAY_DATE_TIME,
  formatDisplayDateTime,
} from "@production-ready/ui";
import { History, Trash2 } from "lucide-react";

import { ApiErrorState, EmptyState } from "@production-ready/system-settings/rag-screens/StateViews";
import type { EvaluationJobSummary } from "@/lib/api";
import { t } from "@/lib/i18n";
import { listSortParams } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { listCountLabels, paginationLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { useEvaluationJobs } from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";
import { useWorkspaceState } from "@production-ready/system-settings/rag-screens/lib/workspace-state";

import {
  EVALUATION_JOB_STATUS_VARIANT,
  evaluationJobStatusLabel,
  evaluationHistoryProfileLabel,
} from "./evaluation-job";

interface HistoryPaging {
  offset: number;
  size: number;
  /** 見出しで選んだ並べ替え（選んでいなければ無い。#7461）。 */
  sort?: DataTableSort;
}

/** 並べ替えられる列（API の `sort` の値）と、既定の並び（新しい順）。 */
const SORT_KEYS = ["created_at", "profile", "status", "case_count", "passed"];
const DEFAULT_SORT: DataTableSort = { key: "created_at", direction: "desc" };

function isHistoryPaging(value: unknown): value is HistoryPaging {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.offset === "number" &&
    Number.isInteger(candidate.offset) &&
    candidate.offset >= 0 &&
    typeof candidate.size === "number" &&
    (PAGE_SIZE_OPTIONS as readonly number[]).includes(candidate.size)
  );
}

/** 評価を直接開く URL（#4811。共有・新しいタブで開ける）。 */
export function evaluationJobHref(jobId: string): string {
  return `${APP_ROUTES.evaluation}?${new URLSearchParams({ job: jobId })}`;
}

/**
 * 過去の評価の一覧（#4811）。見られる評価（使った検索・回答プロファイルを今使える評価と、自分が実行した
 * 評価）を新しい順に出し、行を選ぶと保存済みの結果を下に出す（モデルは呼び直さない）。
 */
export function EvaluationHistory({
  selectedJobId,
  onSelect,
  onDelete,
  deletingJobId,
  noSelection,
}: {
  selectedJobId: string | null;
  onSelect: (jobId: string) => void;
  onDelete: (job: EvaluationJobSummary) => void;
  deletingJobId: string | null;
  /** 表示する評価が無い。評価があるときだけ「選んでください」を出す（空の案内は 1 つだけ。D-7494）。 */
  noSelection: boolean;
}) {
  // ページと表示件数は作業状態に残す（ui.md「ページング」）。
  const [paging, setPaging] = useWorkspaceState<HistoryPaging>(
    "evaluation.historyPaging",
    { offset: 0, size: Number(DEFAULT_PAGE_SIZE) },
    isHistoryPaging
  );
  const sort = isDataTableSort(paging.sort, SORT_KEYS) ? paging.sort : DEFAULT_SORT;
  const query = useEvaluationJobs(paging.offset, paging.size, listSortParams(sort, DEFAULT_SORT));
  const page = query.data;
  return (
    <>
      <Card className="min-w-0" data-testid="evaluation-history">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <History size={16} className="text-accent-fg" aria-hidden />
            {t("evaluation.history.title")}
          </CardTitle>
          <CardDescription>{t("evaluation.history.description")}</CardDescription>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-3">
          {query.isPending ? (
            <TimedLoadingState
              label={t("evaluation.history.loading")}
              operationKey="evaluation-history-load"
              testId="evaluation-history-loading"
            >
              <TableSkeleton columns={4} />
            </TimedLoadingState>
          ) : query.isError ? (
            <ApiErrorState
              error={query.error}
              fallback={t("evaluation.history.loadError")}
              onRetry={() => void query.refetch()}
            />
          ) : page && page.total === 0 ? (
            <EmptyState
              title={t("evaluation.history.empty")}
              hint={t("evaluation.history.emptyHint")}
            />
          ) : page ? (
            <>
              <ListToolbar
                count={{ total: page.total, labels: listCountLabels() }}
                testId="evaluation-history-toolbar"
              />
              <DataTable<EvaluationJobSummary>
                ariaLabel={t("evaluation.history.title")}
                sort={sort}
                onSortChange={(next) => setPaging((current) => ({ ...current, sort: next, offset: 0 }))}
                rows={page.items}
                getRowKey={(job) => job.job_id}
                onRowClick={(job) => onSelect(job.job_id)}
                selectedRowKey={selectedJobId}
                rowProps={(job) => ({
                  className: INFORMATION_TABLE_ROW_CLASS,
                  "data-testid": `evaluation-history-row-${job.job_id}`,
                })}
                stickyHeader
                visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
                scrollAriaLabel={t("evaluation.history.scrollLabel")}
                scrollTestId="evaluation-history-scroll-region"
                tableClassName="w-full"
                columns={[
                  {
                    key: "created_at",
                    header: t("evaluation.history.column.createdAt"),
                    sortable: true,
                    rowHeader: true,
                    render: (job) => (
                      <RowTitleButton
                        title={formatDisplayDateTime(job.created_at, DISPLAY_DATE_TIME)}
                        // 375px では列を畳み、プロファイル・モデル・状態・判定を日時の下にまとめる。
                        subtitle={
                          <span className="lg:hidden">
                            {evaluationHistoryProfileLabel(job)}
                            {job.expanded ? ` · ${t("search.expanded.label")}` : ""}
                            {job.generate_answer ? "" : ` · ${t("evaluation.history.noAnswer")}`}
                            {job.answer_model_name ? ` · ${job.answer_model_name}` : ""} · {evaluationJobStatusLabel(job.status)}
                            {job.passed === null ? "" : ` · ${passedLabel(job.passed)}`}
                          </span>
                        }
                        href={evaluationJobHref(job.job_id)}
                        current={job.job_id === selectedJobId}
                        aria-label={t("evaluation.history.open", {
                          time: formatDisplayDateTime(job.created_at, DISPLAY_DATE_TIME),
                        })}
                        onClick={() => onSelect(job.job_id)}
                      />
                    ),
                  },
                  {
                    key: "profile",
                    header: t("evaluation.history.column.profile"),
                    sortable: true,
                    narrow: "hidden",
                    wideFrom: "lg",
                    className: "break-words",
                    render: (job) => evaluationHistoryProfileLabel(job),
                  },
                  {
                    key: "expanded",
                    header: t("search.expanded.label"),
                    narrow: "hidden",
                    wideFrom: "lg",
                    className: "whitespace-nowrap",
                    render: (job) => t(job.expanded ? "search.expanded.on" : "search.expanded.off"),
                  },
                  {
                    key: "generateAnswer",
                    header: t("evaluation.history.column.generateAnswer"),
                    narrow: "hidden",
                    wideFrom: "lg",
                    className: "whitespace-nowrap",
                    render: (job) => t(job.generate_answer ? "search.expanded.on" : "search.expanded.off"),
                  },
                  {
                    key: "answerModel",
                    header: t("evaluation.history.column.answerModel"),
                    narrow: "hidden",
                    wideFrom: "lg",
                    className: "break-words",
                    render: (job) => job.answer_model_name ?? "—",
                  },
                  {
                    key: "status",
                    header: t("evaluation.history.column.status"),
                    sortable: true,
                    narrow: "hidden",
                    className: "whitespace-nowrap",
                    render: (job) => (
                      <StatusBadge
                        variant={EVALUATION_JOB_STATUS_VARIANT[job.status]}
                        label={evaluationJobStatusLabel(job.status)}
                      />
                    ),
                  },
                  {
                    key: "case_count",
                    header: t("evaluation.history.column.cases"),
                    sortable: true,
                    align: "right",
                    narrow: "hidden",
                    className: "tnum whitespace-nowrap",
                    render: (job) => t("evaluation.history.cases", { count: job.total_cases }),
                  },
                  {
                    key: "passed",
                    header: t("evaluation.history.column.passed"),
                    sortable: true,
                    narrow: "hidden",
                    className: "whitespace-nowrap",
                    render: (job) =>
                      job.passed === null ? (
                        "—"
                      ) : (
                        <StatusBadge
                          variant={job.passed ? "success" : "danger"}
                          label={passedLabel(job.passed)}
                        />
                      ),
                  },
                  {
                    key: "actor",
                    header: t("evaluation.history.column.actor"),
                    narrow: "hidden",
                    wideFrom: "lg",
                    className: "break-words",
                    render: (job) => job.actor_display_name ?? "—",
                  },
                  {
                    key: "actions",
                    header: t("evaluation.history.column.actions"),
                    align: "right",
                    // 削除は実行した本人と system_admin だけ（D-7494）。
                    render: (job) =>
                      job.can_manage ? (
                        <RowActionMenu
                          ariaLabel={t("common.objectActions.aria", { name: formatDisplayDateTime(job.created_at, DISPLAY_DATE_TIME) })}
                          testId={`evaluation-history-actions-${job.job_id}`}
                          loading={deletingJobId === job.job_id}
                          actions={[
                            {
                              id: "delete",
                              label: t("evaluation.history.delete"),
                              icon: Trash2,
                              tone: "danger",
                              disabledReason: job.status === "RUNNING" ? t("evaluation.history.deleteRunning") : undefined,
                              onSelect: () => onDelete(job),
                            },
                          ]}
                        />
                      ) : null,
                  },
                ]}
              />
              <OffsetPagination
                offset={paging.offset}
                limit={paging.size}
                total={page.total}
                count={page.items.length}
                onPageChange={(next) =>
                  setPaging((current) => ({ ...current, offset: (next - 1) * current.size }))
                }
                pageSizeOptions={[...PAGE_SIZE_OPTIONS]}
                onPageSizeChange={(size) => setPaging((current) => ({ ...current, size, offset: 0 }))}
                disabled={query.isPlaceholderData}
                labels={paginationLabels()}
                ariaLabel={t("evaluation.history.paginationLabel")}
                testId="evaluation-history-pagination"
              />
            </>
          ) : null}
        </CardContent>
      </Card>
      {noSelection && page && page.total > 0 ? (
        <Card>
          <CardContent className="pt-5">
            <EmptyState title={t("evaluation.result.empty")} hint={t("evaluation.result.emptyHint")} />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}

function passedLabel(passed: boolean): string {
  return passed ? t("evaluation.status.passed") : t("evaluation.status.failed");
}
