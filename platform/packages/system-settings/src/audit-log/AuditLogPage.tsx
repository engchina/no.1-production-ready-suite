import { useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { ClipboardList, Download, LogIn, RefreshCw } from "lucide-react";
import {
  ApiErrorState,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  DateRangeFilter,
  displayDateTimeFormat,
  displayDateTimeParts,
  EmptyState,
  FilterSelect,
  IdentifierText,
  INFORMATION_TABLE_VISIBLE_ROWS,
  isFilterActive,
  ListToolbar,
  OffsetPagination,
  PAGE_SIZE_OPTIONS,
  PageBody,
  PageHeader,
  SearchField,
  StatusBadge,
  TableSkeleton,
  TabPanel,
  Tabs,
  TimedLoadingState,
  apiErrorMessage,
  toast,
  type DataTableColumn,
} from "@production-ready/ui";

import { usePersistedListPaging } from "../lists/listPaging";
import { AUDIT_LOG_MESSAGES as m } from "./messages";
import {
  AUDIT_LOG_ACCESS_ACTIONS,
  AUDIT_LOG_CATEGORIES,
  AUDIT_LOG_PRODUCTS,
  AUDIT_LOG_QUERY_KEY,
  auditLogPath,
  type AuditLogAction,
  type AuditLogApi,
  type AuditLogCategory,
  type AuditLogFilters,
  type AuditLogItem,
  type AuditLogProduct,
  type AuditLogResult,
} from "./types";

const TAB_ID_PREFIX = "audit-log";

const PERIODS = ["1", "7", "30", "90", "all", "custom"] as const;
type Period = (typeof PERIODS)[number];
const DEFAULT_PERIOD: Period = "30";
const PERIOD_LABELS: Record<Period, string> = {
  "1": m.periodToday,
  "7": m.period7,
  "30": m.period30,
  "90": m.period90,
  all: m.all,
  custom: m.periodCustom,
};

const PRODUCT_LABELS: Record<AuditLogProduct, string> = {
  agent: m.productAgent,
  rag: m.productRag,
  nl2sql: m.productNl2sql,
};
const ACTION_LABELS: Record<(typeof AUDIT_LOG_ACCESS_ACTIONS)[number], string> = {
  login: m.actionLogin,
  logout: m.actionLogout,
  page_view: m.actionPageView,
  denied: m.actionDenied,
  mcp: m.actionMcp,
};
const RESULT_LABELS: Record<AuditLogResult, string> = { success: m.resultSuccess, failure: m.resultFailure };

/** 画面の絞り込み。`all` は条件なし。 */
interface FilterState {
  keyword: string;
  period: Period;
  from: string;
  to: string;
  product: AuditLogProduct | "all";
  action: AuditLogAction | "all";
  result: AuditLogResult | "all";
}

const DEFAULT_FILTERS: FilterState = {
  keyword: "",
  period: DEFAULT_PERIOD,
  from: "",
  to: "",
  product: "all",
  action: "all",
  result: "all",
};

/** システムの時間帯の今日から `days` 日前の日付（`YYYY-MM-DD`）。 */
export function auditLogDate(daysAgo: number, now: Date = new Date()): string {
  const today = displayDateTimeParts(now);
  if (!today) return "";
  return new Date(Date.UTC(today.year, today.month - 1, today.day - daysAgo)).toISOString().slice(0, 10);
}

/** 期間の日付の範囲（「過去 7 日」は今日を含む 7 日）。 */
function periodRange({ period, from, to }: FilterState): { date_from?: string; date_to?: string } {
  if (period === "all") return {};
  if (period === "custom") return { date_from: from || undefined, date_to: to || undefined };
  return { date_from: auditLogDate(Number(period) - 1) };
}

function toApiFilters(category: AuditLogCategory, state: FilterState): AuditLogFilters {
  return {
    category,
    ...periodRange(state),
    product: state.product === "all" ? undefined : state.product,
    action: category === "operation" || state.action === "all" ? undefined : state.action,
    result: state.result === "all" ? undefined : state.result,
    keyword: state.keyword || undefined,
  };
}

const dateTimeFormat = displayDateTimeFormat({
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function options<T extends string>(labels: Record<T, string>, order: readonly T[]) {
  return [{ value: "all" as const, label: m.all }, ...order.map((value) => ({ value, label: labels[value] }))];
}

function TargetCell({ item }: { item: AuditLogItem }) {
  if (!item.target_name && !item.target_id) return <span className="text-fg-muted">{m.none}</span>;
  return (
    <>
      {item.target_name ? <span className="block break-words text-fg">{item.target_name}</span> : null}
      {item.target_id && item.target_id !== item.target_name ? (
        <span className="block break-all font-mono text-xs text-fg-muted">
          <IdentifierText value={item.target_id} />
        </span>
      ) : null}
    </>
  );
}

function UserCell({ item }: { item: AuditLogItem }) {
  return (
    <>
      <span className="block break-words text-fg">{item.user_name || item.login_user_id || m.unknownUser}</span>
      {item.user_name && item.login_user_id ? (
        <span className="block break-all text-xs text-fg-muted">{item.login_user_id}</span>
      ) : null}
      {item.api_key_name ? (
        <span className="block break-words text-xs text-fg-muted">{m.apiKey.replace("{name}", item.api_key_name)}</span>
      ) : null}
    </>
  );
}

/** 狭い画面の補足の「名前（ID）」。 */
const nameWithId = (name: string, id: string) => (name && id && name !== id ? `${name}（${id}）` : name || id);

function userSummary(item: AuditLogItem) {
  const user = nameWithId(item.user_name, item.login_user_id) || m.unknownUser;
  return item.api_key_name ? `${user}、${m.apiKey.replace("{name}", item.api_key_name)}` : user;
}

function columns(category: AuditLogCategory): DataTableColumn<AuditLogItem>[] {
  const all: (DataTableColumn<AuditLogItem> | null)[] = [
    {
      key: "occurred_at",
      header: m.columnOccurredAt,
      narrow: "summary",
      className: "whitespace-nowrap text-xs tabular-nums text-fg",
      render: (item) => dateTimeFormat.format(item.occurred_at),
    },
    {
      key: "operation",
      header: m.columnOperation,
      rowHeader: true,
      className: "md:min-w-36",
      render: (item) => <span className="break-words font-medium text-fg">{item.operation}</span>,
    },
    category === "operation"
      ? {
          key: "screen",
          header: m.columnScreen,
          narrow: "summary",
          className: "md:min-w-32 text-fg",
          render: (item) => item.screen || m.none,
          renderSummary: (item) => item.screen || null,
        }
      : null,
    {
      key: "target",
      header: m.columnTarget,
      narrow: "summary",
      className: "md:min-w-40",
      render: (item) => <TargetCell item={item} />,
      renderSummary: (item) => nameWithId(item.target_name, item.target_id) || null,
    },
    {
      key: "user",
      header: m.columnUser,
      narrow: "summary",
      className: "md:min-w-32",
      render: (item) => <UserCell item={item} />,
      renderSummary: userSummary,
    },
    {
      key: "product",
      header: m.columnProduct,
      narrow: "summary",
      className: "whitespace-nowrap text-fg",
      render: (item) => PRODUCT_LABELS[item.product],
    },
    {
      key: "result",
      header: m.columnResult,
      className: "whitespace-nowrap",
      render: (item) => (
        <StatusBadge variant={item.result === "success" ? "success" : "danger"} label={RESULT_LABELS[item.result]} />
      ),
    },
    {
      key: "client_ip",
      header: m.columnClientIp,
      narrow: "summary",
      summaryLabel: true,
      className: "whitespace-nowrap text-xs tabular-nums text-fg-muted",
      render: (item) => item.client_ip || m.none,
      renderSummary: (item) => item.client_ip || null,
    },
  ];
  return all.filter((column) => column !== null);
}

function saveCsv(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export interface AuditLogPageProps {
  api: AuditLogApi;
}

/**
 * 監査ログ（「運用設定」の下。3 製品共通。#7231）。どの製品から開いても 3 製品分の記録を見られる。
 * 「アクセス」と「操作」は同じ一覧で、種類の絞り込みと画面の列だけが違う。
 */
export function AuditLogPage({ api }: AuditLogPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("tab");
  const category = AUDIT_LOG_CATEGORIES.find((value) => value === requested) ?? "access";
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const { page, pageSize, setPage, setPageSize } = usePersistedListPaging("auditLogs");
  const offset = (page - 1) * pageSize;

  const apiFilters = toApiFilters(category, filters);
  const periodInvalid = Boolean(
    apiFilters.date_from && apiFilters.date_to && apiFilters.date_from > apiFilters.date_to
  );
  const listPath = auditLogPath("", { ...apiFilters, limit: pageSize, offset });
  const logs = useQuery({
    queryKey: [...AUDIT_LOG_QUERY_KEY, category, listPath],
    queryFn: ({ signal }) => api.list(listPath, { signal }),
    enabled: !periodInvalid,
    // タブを替えたときは前の種類の行を残さない（列が違う）。
    placeholderData: (previous, query) => (query?.queryKey[2] === category ? keepPreviousData(previous) : undefined),
  });

  const exportCsv = useMutation({
    mutationFn: () => api.exportCsv(auditLogPath("/export.csv", { ...apiFilters })),
    onSuccess: (blob) => {
      saveCsv(blob, `audit-log-${category}-${auditLogDate(0)}.csv`);
      toast.success(m.exported);
    },
    onError: (error) => toast.error(m.exportFailed, { description: apiErrorMessage(error, m.retryLater) }),
  });

  function change(next: Partial<FilterState>) {
    setFilters((current) => ({ ...current, ...next }));
    setPage(1);
  }

  function changePeriod(period: Period) {
    // 期間の指定は、今の期間を最初の値にする。
    const range = periodRange(filters);
    change(period === "custom" ? { period, from: range.date_from ?? "", to: auditLogDate(0) } : { period });
  }

  function changeTab(next: string) {
    setSearchParams(
      (params) => {
        params.set("tab", next);
        return params;
      },
      { replace: true }
    );
    change({ action: "all" });
  }

  async function refresh() {
    const result = await logs.refetch();
    if (result.isSuccess) toast.success(m.refreshed);
  }

  const activeFilterCount = [
    isFilterActive(filters.period, DEFAULT_PERIOD),
    isFilterActive(filters.product, "all"),
    isFilterActive(filters.action, "all"),
    isFilterActive(filters.result, "all"),
  ].filter(Boolean).length;
  const total = logs.data?.total ?? 0;
  const empty = periodInvalid ? (
    <EmptyState title={m.periodInvalid} hint={m.periodInvalidHint} />
  ) : (
    <EmptyState title={m.empty} hint={m.emptyHint} />
  );

  return (
    <>
      <PageHeader
        wide
        title={m.title}
        subtitle={m.subtitle}
        actions={[
          {
            id: "refresh",
            kind: "utility",
            label: m.refresh,
            icon: RefreshCw,
            loading: logs.isRefetching,
            disabled: periodInvalid,
            onClick: () => void refresh(),
          },
        ]}
        tabs={
          <Tabs
            idPrefix={TAB_ID_PREFIX}
            ariaLabel={m.tabsLabel}
            value={category}
            onChange={changeTab}
            items={[
              { id: "access", label: m.tabAccess, icon: LogIn },
              { id: "operation", label: m.tabOperation, icon: ClipboardList },
            ]}
          />
        }
      />
      <PageBody wide>
        <TabPanel idPrefix={TAB_ID_PREFIX} id={category} value={category}>
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>{category === "access" ? m.listAccess : m.listOperation}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <ListToolbar
                search={
                  <SearchField
                    id="audit-log-search"
                    label={m.search}
                    placeholder={m.search}
                    value={filters.keyword}
                    maxLength={200}
                    onSearch={(keyword) => change({ keyword })}
                    clearLabel={m.clearSearch}
                    resultCountLabel={m.count.replace("{count}", String(total))}
                  />
                }
                searchActive={Boolean(filters.keyword)}
                filters={
                  <>
                    <FilterSelect<Period>
                      id="audit-log-period"
                      label={m.filterPeriod}
                      value={filters.period}
                      defaultValue={DEFAULT_PERIOD}
                      options={PERIODS.map((value) => ({ value, label: PERIOD_LABELS[value] }))}
                      onValueChange={changePeriod}
                    />
                    {filters.period === "custom" ? (
                      <DateRangeFilter
                        idPrefix="audit-log-period"
                        fromLabel={m.dateFrom}
                        toLabel={m.dateTo}
                        from={filters.from}
                        to={filters.to}
                        onChange={(range) => change(range)}
                      />
                    ) : null}
                    <FilterSelect<AuditLogProduct | "all">
                      id="audit-log-product"
                      label={m.filterProduct}
                      value={filters.product}
                      options={options(PRODUCT_LABELS, AUDIT_LOG_PRODUCTS)}
                      onValueChange={(product) => change({ product })}
                    />
                    {category === "access" ? (
                      <FilterSelect<AuditLogAction | "all">
                        id="audit-log-action"
                        label={m.filterAction}
                        value={filters.action}
                        options={options(ACTION_LABELS, AUDIT_LOG_ACCESS_ACTIONS)}
                        onValueChange={(action) => change({ action })}
                      />
                    ) : null}
                    <FilterSelect<AuditLogResult | "all">
                      id="audit-log-result"
                      label={m.filterResult}
                      value={filters.result}
                      options={options(RESULT_LABELS, ["success", "failure"])}
                      onValueChange={(result) => change({ result })}
                    />
                  </>
                }
                filtersLayout="sheet"
                activeFilterCount={activeFilterCount}
                onClearFilters={() => change(DEFAULT_FILTERS)}
                count={logs.data && !periodInvalid ? { total } : undefined}
                actions={
                  <Button
                    variant="secondary"
                    icon={Download}
                    loading={exportCsv.isPending}
                    disabled={periodInvalid || total === 0}
                    onClick={() => exportCsv.mutate()}
                  >
                    {m.exportCsv}
                  </Button>
                }
                testId="audit-log-toolbar"
              />
              {logs.isLoading ? (
                <TimedLoadingState label={m.loading} testId="audit-log-loading">
                  <TableSkeleton columns={7} />
                </TimedLoadingState>
              ) : logs.error && !periodInvalid ? (
                <ApiErrorState
                  error={logs.error}
                  fallback={m.loadFailed}
                  retryLabel={m.retry}
                  onRetry={() => void logs.refetch()}
                />
              ) : (
                <>
                  <DataTable
                    columns={columns(category)}
                    rows={periodInvalid ? [] : (logs.data?.items ?? [])}
                    getRowKey={(item) => item.log_id}
                    empty={empty}
                    stickyHeader
                    visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
                    growToViewport
                    tableClassName="w-full md:min-w-[60rem]"
                    scrollAriaLabel={category === "access" ? m.listAccess : m.listOperation}
                    testId="audit-log-table"
                  />
                  {periodInvalid ? null : (
                    <OffsetPagination
                      offset={offset}
                      limit={pageSize}
                      total={total}
                      count={logs.data?.items.length ?? 0}
                      onPageChange={setPage}
                      onPageSizeChange={setPageSize}
                      pageSizeOptions={PAGE_SIZE_OPTIONS}
                      ariaLabel={m.pagerLabel}
                      testId="audit-log-pagination"
                    />
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </TabPanel>
      </PageBody>
    </>
  );
}
