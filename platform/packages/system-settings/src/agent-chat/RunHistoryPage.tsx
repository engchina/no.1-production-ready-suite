import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ClearActionButton,
  DEFAULT_PAGE_SIZE,
  DEFAULT_RUN_PERIOD,
  EmptyState,
  formatPaginationNumber,
  isDataTableSort,
  notifyRefreshSuccess,
  OffsetPagination,
  offsetForPage,
  PAGE_SIZE_OPTIONS,
  PageBody,
  PageHeader,
  PageLoadingState,
  RUN_EXECUTOR_FILTERS,
  RUN_PERIODS,
  RUN_STATUSES,
  RunHistoryPeriodEmptyState,
  RunHistoryTable,
  RunHistoryToolbar,
  runListUsage,
  runPeriodSince,
  SearchField,
  TableSkeleton,
  useActionPending,
  type DataTableSort,
  type PageHeaderAction,
  type ProductId,
  type RunExecutorFilter,
  type RunHistoryItem,
  type RunPeriod,
  type RunStatus,
  type RunStatusFilter,
  type RunUsageMeasurement,
} from "@production-ready/ui";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { request, type Page, type RunState } from "./api";
import { chatHost, hostPath, isChatHost } from "./base-path";
import { ChatRunPage } from "./ChatRunPage";
import { t } from "./messages";
import { QueryView } from "./QueryView";
import { deletedUserLabel } from "../users-roles/userDisplayName";
import { agentRunHistoryLabels } from "./run-history";
import { useViewSwitchFocus } from "./view-switch-focus";
import { isNullableString, isOneOf, isString, useWorkspaceState } from "./workspace-state";

/** 一覧の種類（backend の `RunKind`。#7353）。並びは絞り込みの選択肢の順。 */
export const RUN_HISTORY_KINDS = [
  "chat",
  "rag_search",
  "wiki_search",
  "graph_search",
  "sql_generation",
  "automation",
  "mcp",
  "evaluation",
] as const;
export type RunHistoryKind = (typeof RUN_HISTORY_KINDS)[number];

/** 品質評価の実行は利用者の実行を埋もれさせるので、既定では隠す（#1983）。 */
const DEFAULT_KIND = "not_evaluation";
type KindFilter = "all" | typeof DEFAULT_KIND | RunHistoryKind;

/** `GET /api/run-history` の 1 行（3 製品で同じ記録）。 */
export interface RunHistoryRow {
  product: ProductId;
  run_id: string;
  kind: RunHistoryKind;
  status: RunStatus;
  question: string | null;
  target_name: string;
  models: string[];
  total_tokens: number | null;
  usage_measurement: RunUsageMeasurement | null;
  executed_by_me: boolean;
  executor_display_name: string;
  started_at: string;
  elapsed_ms: number | null;
}

type RunHistoryData = Page<RunHistoryRow> & {
  unfiltered_total: number;
  evaluation_total: number;
  others_visible: boolean;
};

const isStatusFilter = isOneOf<RunStatusFilter>(["all", ...RUN_STATUSES]);
const isKindFilter = isOneOf<KindFilter>([DEFAULT_KIND, "all", ...RUN_HISTORY_KINDS]);
const isPeriod = isOneOf<RunPeriod>(RUN_PERIODS);
const isExecutorFilter = isOneOf<RunExecutorFilter>(RUN_EXECUTOR_FILTERS);
/** 並べ替えられる列と、API の `sort` の値（#7461）。 */
const SORT_COLUMNS: Record<string, string> = { startedAt: "started_at", duration: "elapsed_ms" };
const DEFAULT_SORT: DataTableSort = { key: "startedAt", direction: "desc" };
const isRunSort = (value: unknown): value is DataTableSort => isDataTableSort(value, Object.keys(SORT_COLUMNS));
const isPageNumber = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 1;
const isPageSize = (value: unknown): value is number => (PAGE_SIZE_OPTIONS as readonly unknown[]).includes(value);

/** 共通の文言（応答待ち）では、何を待っているか分からない状態。 */
const STATUS_LABELS = { waiting: t("run.status.waiting") };

const kindLabel = (kind: RunHistoryKind) => t(`run.kind.${kind}`);

/** RAG 検索・Wiki 検索・Graph 検索の詳細と、SQL 生成の詳細。開いたときだけ読み込む。 */
const RagRunDetail = lazy(() =>
  import("../rag-screens/history/RunHistoryClient").then((module) => ({ default: module.RunHistoryDetailClient }))
);
const SqlRunDetail = lazy(() =>
  import("../sql-screens/history/HistoryRunDetail").then((module) => ({ default: module.HistoryRunDetail }))
);

/** 詳細の検索パラメータ。開いている製品が持つ実行は `id`、ほかの製品が持つ実行は製品ごとの名前。 */
const RUN_PARAMS: Record<ProductId, string> = { agent: "run", rag: "rag", nl2sql: "sql" };
const runParam = (product: ProductId) => (isChatHost(product) ? "id" : RUN_PARAMS[product]);

/** 詳細の画面の path。どの製品が持つ実行も、開いている製品の実行履歴の中で開く（D-7516）。 */
function detailPath(run: Pick<RunHistoryRow, "product" | "run_id">, historyPath: string): string {
  return `${historyPath}?${runParam(run.product)}=${encodeURIComponent(run.run_id)}`;
}

/** URL が指す実行。 */
function openedRun(params: URLSearchParams): Pick<RunHistoryRow, "product" | "run_id"> | null {
  for (const product of ["agent", "rag", "nl2sql"] as const) {
    const run_id = params.get(runParam(product))?.trim();
    if (run_id) return { product, run_id };
  }
  return null;
}

/**
 * 実行履歴（3 製品で同じ画面。#7353・D-7348。UX 契約 run-history.md）。一覧は 3 製品で共有する記録を、開いている製品の
 * API から読む。詳細はどの種類もこの画面の中で開き、持ち主の製品の API を呼ぶ（D-7516。#7520）。
 */
export function RunHistoryPage({
  actions = [],
  notice,
  detail,
  reviewExtra,
}: {
  /** 一覧の見出しに足す操作（Agent の「実行を作成」）。 */
  actions?: PageHeaderAction[];
  /** 本文の先頭に出す案内（Agent の保存先の案内）。 */
  notice?: ReactNode;
  /** 一覧の代わりに出す、製品の画面（Agent の実行の作成）。 */
  detail?: ReactNode;
  /** チャットの詳細の、管理者の評価の下に足す操作（Agent だけ）。 */
  reviewExtra?: (run: RunState) => ReactNode;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedRunId, setSelectedRunId] = useWorkspaceState("runs", "selectedRunId", null as string | null, isNullableString);
  const opened = detail ? null : openedRun(searchParams);
  const runId = opened?.run_id ?? null;
  const view = detail ? "detail" : (runId ?? "list");
  useViewSwitchFocus(view, view === "list" && selectedRunId ? `a[data-run-id="${CSS.escape(selectedRunId)}"]` : null);
  useEffect(() => {
    if (runId) setSelectedRunId(runId);
    // 本文（<main>）が scroll container。詳細は先頭から見せる。
    if (runId) document.querySelector("main")?.scrollTo({ top: 0 });
  }, [runId, setSelectedRunId]);

  if (detail) return <>{detail}</>;
  if (opened) {
    const { product, run_id } = opened;
    const onBack = () =>
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.delete(runParam(product));
        return next;
      });
    if (product === "agent") {
      return <ChatRunPage key={run_id} runId={run_id} notice={notice} reviewExtra={reviewExtra} onBack={onBack} />;
    }
    return (
      <Suspense fallback={<PageLoadingState label={t("loading.runs")} operationKey="run-detail-screen" />}>
        {product === "rag" ? (
          <RagRunDetail key={run_id} runId={run_id} onBack={onBack} />
        ) : (
          <SqlRunDetail key={run_id} historyId={run_id} onBack={onBack} />
        )}
      </Suspense>
    );
  }
  return <RunHistoryList actions={actions} notice={notice} selectedRunId={selectedRunId} onSelect={setSelectedRunId} />;
}

function RunHistoryList({
  actions,
  notice,
  selectedRunId,
  onSelect,
}: {
  actions: PageHeaderAction[];
  notice?: ReactNode;
  selectedRunId: string | null;
  onSelect: (runId: string) => void;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const manualRefresh = useActionPending();
  // 検索語・絞り込み・ページは作業状態に残す（workspace-state.md）。変えたら 1 ページ目へ戻す。
  const [keyword, setKeyword] = useWorkspaceState("listSearch", "runs", "", isString);
  const [status, setStatus] = useWorkspaceState("listFilter", "runs", "all" as RunStatusFilter, isStatusFilter);
  const [kind, setKind] = useWorkspaceState("listFilter", "runsKind", DEFAULT_KIND as KindFilter, isKindFilter);
  const [period, setPeriod] = useWorkspaceState("listFilter", "runsPeriod", DEFAULT_RUN_PERIOD, isPeriod);
  const [executor, setExecutor] = useWorkspaceState("listFilter", "runsExecutor", "all" as RunExecutorFilter, isExecutorFilter);
  const [sort, setSort] = useWorkspaceState("listSort", "runs", DEFAULT_SORT, isRunSort);
  const [page, setPage] = useWorkspaceState("lists", "runs", 1, isPageNumber);
  const [pageSize, setPageSize] = useWorkspaceState("listPageSize", "runs", DEFAULT_PAGE_SIZE, isPageSize);

  function change<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      setPage(1);
    };
  }
  const clearFilters = () => {
    setKeyword("");
    setStatus("all");
    setKind(DEFAULT_KIND);
    setPeriod(DEFAULT_RUN_PERIOD);
    setExecutor("all");
    setPage(1);
  };

  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offsetForPage(page, pageSize)) });
  if (sort !== DEFAULT_SORT) {
    params.set("sort", SORT_COLUMNS[sort.key]);
    params.set("order", sort.direction);
  }
  if (keyword.trim()) params.set("keyword", keyword.trim());
  if (status !== "all") params.set("status", status);
  if (kind !== "all") params.set("kind", kind);
  if (executor !== "all") params.set("executor", executor === "self" ? "mine" : "others");
  const query = params.toString();
  const runs = useQuery({
    queryKey: ["run-history", "list", query, period],
    queryFn: ({ signal }) => {
      // 期間の始まりは取得のたびに求める（key に入れると、戻るたびに別の一覧になる）。
      const since = runPeriodSince(period);
      const path = `/api/run-history?${query}${since ? `&since=${encodeURIComponent(since)}` : ""}`;
      return request<RunHistoryData>(path, { signal }, chatHost());
    },
    // 終わっていない実行が見えている間だけ、状態を取り直す。
    refetchInterval: (query) =>
      // 変わるのは Agent の実行だけ。RAG・NL2SQL は終わった実行だけを書く。
      query.state.data?.items.some((run) => run.product === "agent" && ["queued", "running", "waiting"].includes(run.status)) ? 5000 : false,
    // ページ・絞り込みを変えている間は今のページを出したまま取り直す（表を Skeleton に戻さない）。
    placeholderData: keepPreviousData,
  });

  const otherFiltersActive =
    Boolean(keyword.trim()) || status !== "all" || kind !== DEFAULT_KIND || executor !== "all";
  // 既定の過去 24 時間も期間で絞っているので、件数の「N 件（全 M 件）」に数える（#3386）。
  const narrowed = otherFiltersActive || period !== "all";
  const data = runs.data;

  // 詳細から戻ったときに一覧がまだ無ければ、見出しに置いたフォーカスを、読み込みの後に選んでいた行へ移す（#875）。
  const loaded = Boolean(data);
  useEffect(() => {
    if (!loaded || !selectedRunId || !document.activeElement?.matches("main h1")) return;
    document.querySelector<HTMLElement>(`a[data-run-id="${CSS.escape(selectedRunId)}"]`)?.focus({ preventScroll: true });
  }, [loaded, selectedRunId]);

  const toItem = (run: RunHistoryRow): RunHistoryItem => ({
    id: run.run_id,
    title: run.question || t("run.questionMissing"),
    target: run.target_name || null,
    href: hostPath(detailPath(run, pathname)),
    status: run.status,
    kind: kindLabel(run.kind),
    models: run.models,
    executor: { name: run.executor_display_name || deletedUserLabel(), isSelf: run.executed_by_me },
    startedAt: run.started_at,
    durationMs: run.elapsed_ms,
    usage: runListUsage(run.total_tokens, run.usage_measurement),
  });
  const open = (run: RunHistoryRow) => {
    onSelect(run.run_id);
    navigate(detailPath(run, pathname));
  };

  const empty =
    data?.unfiltered_total && !otherFiltersActive && period !== "all" ? (
      <RunHistoryPeriodEmptyState period={period} onShowAll={() => change(setPeriod)("all")} testId="runs-period-empty" />
    ) : data?.unfiltered_total ? (
      <EmptyState
        title={t("run.noMatch")}
        hint={t("run.noMatchHint")}
        action={<ClearActionButton label={t("run.clearFilters")} onClick={clearFilters} />}
      />
    ) : (
      <EmptyState
        title={t("run.empty.title")}
        hint={
          kind === DEFAULT_KIND && data?.evaluation_total
            ? t("run.empty.evaluationHidden", { count: formatPaginationNumber(data.evaluation_total) })
            : t("run.empty.hint")
        }
      />
    );

  return (
    <>
      <PageHeader
        title={t("run.history")}
        subtitle={t("run.history.subtitle")}
        actions={[
          {
            id: "refresh",
            kind: "utility",
            label: t("common.action.refresh"),
            icon: RefreshCw,
            loading: manualRefresh.pending,
            onClick: () =>
              void manualRefresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), runs.refetch())),
          },
          ...actions,
        ]}
      />
      <PageBody>
        {notice}
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>{t("run.history")}</CardTitle>
          </CardHeader>
          <CardContent>
            <RunHistoryToolbar
              idPrefix="run-history"
              testId="run-list-toolbar"
              search={
                <SearchField
                  id="run-search"
                  label={t("run.search")}
                  placeholder={t("run.search")}
                  value={keyword}
                  onSearch={(value) => {
                    if (value !== keyword) change(setKeyword)(value);
                  }}
                  clearLabel={t("run.clearSearch")}
                  maxLength={200}
                />
              }
              searchActive={Boolean(keyword.trim())}
              status={{ value: status, options: RUN_STATUSES, onChange: change(setStatus) }}
              kind={{
                value: kind,
                defaultValue: DEFAULT_KIND,
                options: [
                  { value: DEFAULT_KIND, label: t("run.filter.kind.notEvaluation") },
                  { value: "all", label: t("run.filter.all") },
                  ...RUN_HISTORY_KINDS.map((value) => ({ value, label: kindLabel(value) })),
                ],
                onChange: (value) => change(setKind)(isKindFilter(value) ? value : DEFAULT_KIND),
              }}
              period={{ value: period, onChange: change(setPeriod) }}
              // 実行者は、他の人の実行が見える利用者だけ（#1954）。絞り込み中は戻せるように出したままにする。
              executor={
                data?.others_visible || executor !== "all" ? { value: executor, onChange: change(setExecutor) } : undefined
              }
              onClearFilters={clearFilters}
              labels={{ status: STATUS_LABELS }}
              count={data ? { total: data.unfiltered_total, matched: narrowed ? data.total : undefined } : undefined}
            />
            <QueryView query={runs} loadingLabel={t("loading.runs")} skeleton={<TableSkeleton columns={4} />}>
              {(current) => (
                <div className="grid min-w-0 gap-action">
                  <RunHistoryTable
                    growToViewport
                    rows={current.items}
                    toItem={toItem}
                    onOpen={open}
                    sort={sort}
                    onSortChange={change(setSort)}
                    showExecutor={current.others_visible}
                    showModels
                    showUsage
                    selectedRunId={selectedRunId}
                    labels={{ ...agentRunHistoryLabels(), status: STATUS_LABELS }}
                    empty={empty}
                    testId="run"
                  />
                  <OffsetPagination
                    offset={current.offset}
                    limit={current.limit}
                    total={current.total}
                    count={current.items.length}
                    onPageChange={setPage}
                    onPageSizeChange={change(setPageSize)}
                    pageSizeOptions={PAGE_SIZE_OPTIONS}
                    testId="run-history-pagination"
                  />
                </div>
              )}
            </QueryView>
          </CardContent>
        </Card>
      </PageBody>
    </>
  );
}
