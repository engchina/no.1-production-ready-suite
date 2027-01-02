import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import {
  notifyRefreshSuccess,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  EmptyState,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  ListCount,
  ListDetailLayout,
  ListDetailPager,
  ListToolbar,
  OffsetPagination,
  PageBody,
  PageHeader,
  PAGE_SIZE_OPTIONS,
  RowTitleButton,
  FilterSelect,
  targetOptions,
  Skeleton,
  StatusBadge,
  TableSkeleton,
  TabPanel,
  Tabs,
  type DataTableColumn,
  type DataTableSort,
  adjacentListItems,
  useActionPending,
  useUrlSelection,
  MetricTile,
} from "@production-ready/ui";

import { deletedUserLabel } from "@production-ready/system-settings";
import { DataLoadFailure } from "@/components/DataLoadStates";
import {
  AnswerBody,
  AnswerFeedback,
  formatDateTime,
  formatNumber,
  isOneOf,
  isString,
  useWorkspaceState,
  type WorkspaceValidator,
} from "@production-ready/system-settings/agent-chat";
import { AGENT_LIST_DETAIL_STORAGE_PREFIX } from "@/components/EntityLayout";
import { listCount } from "@/components/ListFilters";
import { listScrollLabel, listToolbarLabels, QueryState, usePersistedServerPaging, usePersistedServerSort } from "@/components/ListViews";
import {
  agentApi,
  agentTarget,
  FEEDBACK_REASONS,
  REPORT_PERIOD_DAYS,
  SIGNAL_KINDS,
  type FeedbackItem,
  type FeedbackPeriodDays,
  type FeedbackRating,
  type FeedbackReason,
  type FeedbackReport,
  type FeedbackSummary,
  type RunFeedback,
  type RunState,
  type SignalKind,
} from "@/lib/api";
import { AddToEvaluationCase, useCanEditEvaluationSets } from "@/components/evaluation/AddToEvaluationCase";
import { ReportSourceNote } from "@/components/ReportSourceNote";
import { useCapabilities } from "@/lib/permissions";
import { t, type I18nKey } from "@/lib/i18n";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";
import { countDelta, formatRate, rateDelta } from "@/pages/feedbackMetrics";
import { signalLabel, SignalsContent, SignalsSkeleton } from "@/pages/FeedbackSignals";

// フィードバック（#774）。2 つの見方を `Tabs` で切り替える（#1822）。
// - 確かめるべき実行（既定）: 評価の付いていない実行も、回答の対応・ツール・承認・実行の状態の
//   暗黙のシグナルから集める（`FeedbackSignals.tsx`）。明示の評価は回答のごく一部にしか付かないため既定にする。
// - 利用者の評価: チャットの回答への利用者の評価を集計し、解決しなかった回答と理由を確かめる。
//   画面の形は RAG のフィードバック（集計 → 理由 → 一覧 → 詳細）にそろえる。
// 期間・業務 Agent は 2 つの見方で共通。期間は 365 日まで。Oracle の構成は保存した Run の履歴を集計し、
// 一覧はサーバー側でページングする（#794）。

const PERIODS: readonly FeedbackPeriodDays[] = REPORT_PERIOD_DAYS;
const DEFAULT_PERIOD: FeedbackPeriodDays = 30;
const RATINGS: readonly FeedbackRating[] = ["helpful", "not_helpful"];
// 並べ替えられる列（API の `sort` と同じ）と既定の並び（#7461）。
const RATING_SORT_COLUMNS = ["question", "ratings", "updated_at"];
const RATING_DEFAULT_SORT: DataTableSort = { key: "updated_at", direction: "desc" };
const SIGNAL_SORT_COLUMNS = ["question", "created_at"];
const SIGNAL_DEFAULT_SORT: DataTableSort = { key: "created_at", direction: "desc" };
const VIEWS = ["signals", "ratings"] as const;
type FeedbackView = (typeof VIEWS)[number];

const isPeriod: WorkspaceValidator<FeedbackPeriodDays> = (value): value is FeedbackPeriodDays =>
  PERIODS.includes(value as FeedbackPeriodDays);
const isRatingFilter: WorkspaceValidator<string> = (value): value is string =>
  value === "" || RATINGS.includes(value as FeedbackRating);
const isReasonFilter: WorkspaceValidator<string> = (value): value is string =>
  value === "" || FEEDBACK_REASONS.includes(value as FeedbackReason);
const isSignalFilter: WorkspaceValidator<string> = (value): value is string =>
  value === "" || SIGNAL_KINDS.includes(value as SignalKind);

export function reasonLabel(reason: FeedbackReason): string {
  return t(`feedback.reason.${reason}` as I18nKey);
}

function ratingLabel(rating: FeedbackRating): string {
  return t(`feedback.rating.${rating}` as I18nKey);
}

export function FeedbackPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [savedView, setView] = useWorkspaceState("feedback", "view", "signals" as FeedbackView, isOneOf(VIEWS));
  const selectedView: FeedbackView | null = searchParams.has("signal") ? "signals" : searchParams.has("feedback") ? "ratings" : null;
  const view = selectedView ?? savedView;
  // 詳細 URL を開いたときだけ見方を保存する。タブの操作で保存値を変えた途中に、
  // 遷移前の URL の見方を書き戻すと最初の切り替えが取り消される。
  useEffect(() => {
    if (selectedView) setView(selectedView);
  }, [selectedView, setView]);
  const [days, setDays] = useWorkspaceState("feedback", "days", DEFAULT_PERIOD, isPeriod);
  const [agentId, setAgentId] = useWorkspaceState("feedback", "agentId", "", isString);
  const [rating, setRating] = useWorkspaceState("feedback", "rating", "", isRatingFilter);
  const [reason, setReason] = useWorkspaceState("feedback", "reason", "", isReasonFilter);
  const [signalKind, setSignalKind] = useWorkspaceState("feedback", "signalKind", "", isSignalFilter);
  // 一覧のページ（作業状態。絞り込みを変えたら 1 ページ目へ戻す）。
  // 表示件数も作業状態に残す（#1891）。
  const ratingPaging = usePersistedServerPaging("feedback");
  const signalPaging = usePersistedServerPaging("feedbackSignals");
  const setPage = ratingPaging.setPage;
  const setSignalPage = signalPaging.setPage;
  const ratingSort = usePersistedServerSort("feedback", RATING_SORT_COLUMNS, RATING_DEFAULT_SORT, () => setPage(1));
  const signalSort = usePersistedServerSort("feedbackSignals", SIGNAL_SORT_COLUMNS, SIGNAL_DEFAULT_SORT, () =>
    setSignalPage(1)
  );
  // 一覧 + 詳細の選択は URL が唯一の情報源。利用者の評価は `?feedback=`、
  // 確かめるべき実行は `?signal=`（どちらも Run の ID）。先頭の行を自動で選ばない。どちらも全幅の一覧から
  // 全幅の詳細へ入るときは履歴に積み、「一覧へ戻る」とブラウザの「戻る」で一覧へ戻る（#5071）。
  const ratingSelection = useUrlSelection({ param: "feedback", searchParams, setSearchParams, singlePane: true });
  const signalSelection = useUrlSelection({ param: "signal", searchParams, setSearchParams, singlePane: true });
  const viewSelection = view === "signals" ? signalSelection : ratingSelection;
  const queryClient = useQueryClient();

  const agents = useQuery({ queryKey: ["agents"], queryFn: agentApi.listAgents });
  const filters = useMemo(
    () => ({
      days,
      agentId: agentId || undefined,
      rating: (rating || undefined) as FeedbackRating | undefined,
      reason: (reason || undefined) as FeedbackReason | undefined,
      sort: ratingSort.query,
      offset: ratingPaging.offset,
      limit: ratingPaging.limit,
    }),
    [days, agentId, rating, reason, ratingSort.query, ratingPaging.offset, ratingPaging.limit]
  );
  const signalFilters = useMemo(
    () => ({
      days,
      agentId: agentId || undefined,
      kind: (signalKind || undefined) as SignalKind | undefined,
      sort: signalSort.query,
      offset: signalPaging.offset,
      limit: signalPaging.limit,
    }),
    [days, agentId, signalKind, signalSort.query, signalPaging.offset, signalPaging.limit]
  );
  // 見ている見方だけを取得する。
  const report = useQuery({
    queryKey: ["feedback", "ratings", filters],
    queryFn: () => agentApi.getFeedbackReport(filters),
    enabled: view === "ratings",
    // 絞り込みを変えている間は前の結果を出したまま取り直す（Skeleton に戻さない）。
    placeholderData: keepPreviousData,
  });
  const signals = useQuery({
    queryKey: ["feedback", "signals", signalFilters],
    queryFn: () => agentApi.getFeedbackSignals(signalFilters),
    enabled: view === "signals",
    placeholderData: keepPreviousData,
  });
  // 「最新情報を取得」は押した取り直しの間だけ回す（定期の取り直し・他の操作の後の invalidate・条件の切り替えでは回さない。#819）。
  const manualRefresh = useActionPending();
  const filtered = Boolean(rating || reason);

  // 期間・業務 Agent は 2 つの見方で共通。変えたら両方の一覧を 1 ページ目から読む（UX 契約 workspace-state.md）。
  function changeSharedFilter<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      setPage(1);
      setSignalPage(1);
    };
  }

  function changeRatingFilter(set: (value: string) => void) {
    return (value: string) => {
      set(value);
      setPage(1);
    };
  }

  function clearListFilters() {
    setRating("");
    setReason("");
    setPage(1);
  }

  function changeSignalKind(value: string) {
    setSignalKind(value);
    setSignalPage(1);
  }

  // 「条件をクリア」（ツールバー。#1933）: 見ている見方の絞り込みと、共通の期間・業務 Agent を既定に戻す。
  const sharedActiveCount = Number(days !== DEFAULT_PERIOD) + Number(Boolean(agentId));
  function clearSharedFilters() {
    setDays(DEFAULT_PERIOD);
    setAgentId("");
    setPage(1);
    setSignalPage(1);
  }

  // 2 つの見方の絞り込みの先頭（タブの中は 1 つだけ描くので、id は同じでよい）。ツールバーの中なので、
  // ラベルは欄の中（「期間: 直近 30 日」。page-archetypes.md「一覧の絞り込みの部品」。#1933）。
  const sharedFilters = (
    <>
      <FilterSelect<string>
        id="feedback-period"
        label={t("feedback.filter.period")}
        value={String(days)}
        defaultValue={String(DEFAULT_PERIOD)}
        options={PERIODS.map((period) => ({ value: String(period), label: t(`feedback.period.${period}` as I18nKey) }))}
        onValueChange={(value) => changeSharedFilter(setDays)(Number(value) as FeedbackPeriodDays)}
      />
      <FilterSelect<string>
        id="feedback-agent"
        // 選択肢はデータから来るので検索して選ぶ（#5266）。
        searchable
        searchLabels={searchableSelectLabels()}
        width="md"
        label={t("feedback.filter.agent")}
        value={agentId}
        options={[
          { value: "", label: t("feedback.filter.all") },
          ...targetOptions((agents.data?.agents ?? []).map(agentTarget)),
        ]}
        onValueChange={changeSharedFilter(setAgentId)}
      />
    </>
  );

  // 業務 Agent の絞り込みの候補を読み取れないまま「すべて」だけを候補なしと見せない（#4222）。一覧は読めるので
  // そのまま出し、ツールバーの直下に失敗と再試行を出す。
  const agentFilterFailure =
    agents.isError && agents.data === undefined ? (
      <DataLoadFailure
        error={agents.error}
        fallback={t("feedback.filter.agentLoadError")}
        onRetry={() => void agents.refetch()}
        layout="field"
        testId="feedback-agent-filter-load-failed"
      />
    ) : null;

  return (
    <>
      <PageHeader
        title={t("nav.feedback")}
        subtitle={t("page.feedback.subtitle")}
        // 確かめるべき実行は全幅の詳細、利用者の評価は xl 未満の詳細で「一覧へ戻る」。
        back={
          viewSelection.selectedId
            ? { label: t("common.backToList"), onClick: viewSelection.clear, testId: "feedback-detail-back" }
            : undefined
        }
        actions={[
          {
            id: "refresh",
            kind: "utility",
            label: t("common.action.refresh"),
            icon: RefreshCw,
            loading: manualRefresh.pending,
            onClick: () =>
              void manualRefresh.track(() => notifyRefreshSuccess(
                t("common.action.refreshed"),
                view === "signals" ? signals.refetch() : report.refetch(),
              )),
          },
        ]}
        tabs={
          <Tabs
            idPrefix="feedback"
            ariaLabel={t("feedback.view.label")}
            value={view}
            onChange={(id) => {
              const nextView = id as FeedbackView;
              setView(nextView);
              const nextParams = new URLSearchParams(searchParams);
              nextParams.delete(nextView === "signals" ? "feedback" : "signal");
              setSearchParams(nextParams, { replace: true });
            }}
            items={[
              { id: "signals", label: t("feedback.view.signals") },
              { id: "ratings", label: t("feedback.view.ratings") },
            ]}
          />
        }
      />
      <PageBody>
        <TabPanel idPrefix="feedback" id="signals" value={view}>
          <ListToolbar
            filters={
              <>
                {sharedFilters}
                <FilterSelect<string>
                  id="feedback-signal"
                  width="md"
                  label={t("feedback.filter.signal")}
                  value={signalKind}
                  options={[
                    { value: "", label: t("feedback.filter.all") },
                    ...SIGNAL_KINDS.map((item) => ({ value: item, label: signalLabel(item) })),
                  ]}
                  onValueChange={changeSignalKind}
                />
              </>
            }
            filtersLayout="sheet"
            activeFilterCount={sharedActiveCount + Number(Boolean(signalKind))}
            onClearFilters={() => {
              clearSharedFilters();
              setSignalKind("");
            }}
            labels={listToolbarLabels()}
            testId="signals-filters"
            className={signalSelection.selectedId ? "hidden" : undefined}
          />
          {signalSelection.selectedId ? null : agentFilterFailure}
          <QueryState
            query={signals}
            loadingLabel={t("loading.feedbackSignals")}
            testId="signals-loading"
            skeleton={<SignalsSkeleton />}
          >
            {signals.data ? (
              <SignalsContent
                report={signals.data}
                filtered={Boolean(signalKind)}
                onClearFilters={() => changeSignalKind("")}
                selectedId={signalSelection.selectedId}
                onSelect={signalSelection.select}
                sort={signalSort.sort}
                onSortChange={signalSort.setSort}
                onPageChange={setSignalPage}
                onPageSizeChange={signalPaging.setPageSize}
              />
            ) : null}
          </QueryState>
        </TabPanel>
        <TabPanel idPrefix="feedback" id="ratings" value={view}>
          <ListToolbar
            filters={
              <>
                {sharedFilters}
                <FilterSelect<string>
                  id="feedback-rating"
                  label={t("feedback.filter.rating")}
                  value={rating}
                  options={[
                    { value: "", label: t("feedback.filter.all") },
                    ...RATINGS.map((item) => ({ value: item, label: ratingLabel(item) })),
                  ]}
                  onValueChange={changeRatingFilter(setRating)}
                />
                <FilterSelect<string>
                  id="feedback-reason"
                  width="md"
                  label={t("feedback.filter.reason")}
                  value={reason}
                  options={[
                    { value: "", label: t("feedback.filter.all") },
                    ...FEEDBACK_REASONS.map((item) => ({ value: item, label: reasonLabel(item) })),
                  ]}
                  onValueChange={changeRatingFilter(setReason)}
                />
              </>
            }
            filtersLayout="sheet"
            activeFilterCount={sharedActiveCount + Number(Boolean(rating)) + Number(Boolean(reason))}
            onClearFilters={() => {
              clearSharedFilters();
              setRating("");
              setReason("");
            }}
            labels={listToolbarLabels()}
            testId="feedback-filters"
            className={ratingSelection.selectedId ? "hidden" : undefined}
          />
          {agentFilterFailure}
          <QueryState
            query={report}
            loadingLabel={t("loading.feedback")}
            testId="feedback-loading"
            skeleton={<FeedbackSkeleton />}
          >
            {report.data ? (
              <FeedbackContent
                report={report.data}
                filtered={filtered}
                onClearFilters={clearListFilters}
                selectedId={ratingSelection.selectedId}
                onSelect={ratingSelection.select}
                onReviewed={(run) => {
                  // 評価ケースの下書きは管理者のコメントを使う（#810）。
                  void queryClient.invalidateQueries({ queryKey: ["evaluation-case-draft", run.id] });
                  return queryClient.invalidateQueries({ queryKey: ["feedback"] });
                }}
                sort={ratingSort.sort}
                onSortChange={ratingSort.setSort}
                onPageChange={setPage}
                onPageSizeChange={ratingPaging.setPageSize}
              />
            ) : null}
          </QueryState>
        </TabPanel>
      </PageBody>
    </>
  );
}

function FeedbackSkeleton() {
  return (
    <div className="space-y-section">
      <Card>
        <CardContent>
          <div className="grid grid-cols-2 gap-block xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-16" />
            ))}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardContent>
          <TableSkeleton columns={6} />
        </CardContent>
      </Card>
    </div>
  );
}

function FeedbackContent({
  report,
  filtered,
  onClearFilters,
  selectedId,
  onSelect,
  onReviewed,
  sort,
  onSortChange,
  onPageChange,
  onPageSizeChange,
}: {
  report: FeedbackReport;
  filtered: boolean;
  onClearFilters: () => void;
  selectedId: string | null;
  onSelect: (runId: string) => void;
  onReviewed: (run: RunState) => Promise<unknown>;
  sort: DataTableSort;
  onSortChange: (sort: DataTableSort) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}) {
  const { summary, previous } = report;
  // 選んだ評価が今のページに無い（絞り込み・ページ送りで外れた）ときは、最後に見た内容を出したままにし、
  // 別の行へ置き換えない（page-archetypes.md §1 B「選択」）。
  const found = report.items.find((item) => item.run_id === selectedId) ?? null;
  const [lastSeen, setLastSeen] = useState<FeedbackItem | null>(found);
  if (found && found !== lastSeen) setLastSeen(found);
  const selected = found ?? (lastSeen && lastSeen.run_id === selectedId ? lastSeen : null);
  const { previous: previousItem, next: nextItem } = adjacentListItems(report.items, selectedId, (item) => item.run_id);
  if (summary.total === 0 && summary.admin_reviewed === 0 && !selectedId) {
    return (
      <Card>
        <CardContent>
          <EmptyState title={t("feedback.empty.title")} hint={t("feedback.empty.hint")} />
          <ReportSourceNote source={report.source} />
        </CardContent>
      </Card>
    );
  }
  // 件数: 絞り込み（評価・理由）中は「N 件（全 M 件）」。M は期間・業務 Agent の評価の全件（#1891）。
  // 絞り込みで 0 件になっても、全件数が分かるように同じ見出しを出す（#7513）。
  const listHeader = (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-action">
      <h2 className="text-base font-semibold text-fg">{t("feedback.list.title")}</h2>
      <ListCount {...listCount(summary.rated_runs, report.total, filtered)} testId="feedback-list-count" />
    </div>
  );

  return (
    <div className="space-y-section">
      <Card className={selectedId ? "hidden" : undefined}>
        <CardHeader>
          <CardTitle>{t("feedback.summary.title")}</CardTitle>
          <CardDescription>{t("feedback.summary.description")}</CardDescription>
          <ReportSourceNote source={report.source} />
        </CardHeader>
        <CardContent>
          <div className="grid gap-section lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
            <div className="grid grid-cols-2 gap-block self-start sm:grid-cols-4 lg:grid-cols-2" data-testid="feedback-summary">
              <MetricTile label={t("feedback.summary.total")} value={formatNumber(summary.total)} detail={countDelta(summary.total, previous.total)} />
              <MetricTile
                label={t("feedback.summary.helpfulRate")}
                value={formatRate(summary.helpful_rate)}
                detail={rateDelta(summary.helpful_rate, previous.helpful_rate)}
              />
              <MetricTile label={t("feedback.summary.helpful")} value={formatNumber(summary.helpful)} detail={countDelta(summary.helpful, previous.helpful)} />
              <MetricTile
                label={t("feedback.summary.notHelpful")}
                value={formatNumber(summary.not_helpful)}
                detail={countDelta(summary.not_helpful, previous.not_helpful)}
              />
            </div>
            <ReasonCounts summary={summary} />
            {Boolean(summary.unretried_unresolved || summary.regenerated_questions) && <p className="text-sm text-fg-muted lg:col-span-2">
              {t("feedback.summary.retry", {pending:summary.unretried_unresolved ?? 0, retried:summary.regenerated_questions ?? 0, resolved:summary.resolved_after_retry ?? 0})}
            </p>}
            <p className="text-xs text-fg-muted lg:col-span-2" data-testid="feedback-admin-summary">
              {t("feedback.summary.admin", {
                count: formatNumber(summary.admin_reviewed),
                notHelpful: formatNumber(summary.admin_not_helpful),
              })}
            </p>
          </div>
        </CardContent>
      </Card>

      {report.total === 0 && !selectedId ? (
        <Card className="min-w-0">
          <CardContent>
            {listHeader}
            <EmptyState
              title={t("feedback.noMatch.title")}
              action={
                filtered ? (
                  <Button variant="secondary" size="sm" onClick={onClearFilters}>
                    {t("feedback.noMatch.clear")}
                  </Button>
                ) : undefined
              }
            />
          </CardContent>
        </Card>
      ) : (
        // 質問と評価を全幅の一覧で比較し、選んだ評価は全幅の詳細で読む（確かめるべき実行と同じ。#5071）。
        <ListDetailLayout
          id="feedback-ratings"
          layout="single"
          listVariant="table"
          listLabel={t("feedback.list.title")}
          detailLabel={t("feedback.detail.title")}
          storagePrefix={AGENT_LIST_DETAIL_STORAGE_PREFIX}
          listHeader={listHeader}
          list={
            report.items.length ? (
              <FeedbackList
                items={report.items}
                selectedId={selectedId}
                onSelect={onSelect}
                sort={sort}
                onSortChange={onSortChange}
              />
            ) : (
              <div className="p-frame">
                <EmptyState title={t("feedback.noMatch.title")} />
              </div>
            )
          }
          listFooter={
            <OffsetPagination
              offset={report.offset}
              limit={report.limit}
              total={report.total}
              count={report.items.length}
              onPageChange={(next) => onPageChange(next)}
              onPageSizeChange={onPageSizeChange}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              ariaLabel={t("feedback.pagerLabel")}
              testId="feedback-pagination"
            />
          }
          hasSelection={selectedId !== null}
          detail={
            selected ? (
              <FeedbackDetail item={selected} onReviewed={onReviewed} />
            ) : (
              <EmptyState title={t("feedback.detail.notInListTitle")} hint={t("feedback.detail.notInListHint")} />
            )
          }
          emptyDetail={<EmptyState title={t("feedback.detail.emptyTitle")} hint={t("feedback.detail.emptyHint")} />}
          detailToolbar={
            selectedId ? (
              <ListDetailPager
                onPrevious={previousItem ? () => onSelect(previousItem.run_id) : null}
                onNext={nextItem ? () => onSelect(nextItem.run_id) : null}
                labels={{ previous: t("listDetail.previous"), next: t("listDetail.next") }}
                testId="feedback-detail-pager"
              />
            ) : undefined
          }
          labels={{ resize: t("listDetail.resize"), resizeHint: t("listDetail.resizeHint") }}
        />
      )}
    </div>
  );
}

function ReasonCounts({ summary }: { summary: FeedbackSummary }) {
  return (
    <section aria-labelledby="feedback-reasons-heading" className="min-w-0 space-y-action" data-testid="feedback-reasons">
      <h3 id="feedback-reasons-heading" className="text-sm font-semibold text-fg">
        {t("feedback.reasons.title")}
      </h3>
      {summary.reason_counts.length ? (
        <div className="space-y-action">
          {summary.reason_counts.map((item) => {
            const ratio = summary.not_helpful ? item.count / summary.not_helpful : 0;
            return (
              <div key={item.reason} className="grid grid-cols-[minmax(8rem,1fr)_minmax(4rem,1fr)_auto] items-center gap-action text-xs">
                <span className="truncate text-fg" title={reasonLabel(item.reason)}>
                  {reasonLabel(item.reason)}
                </span>
                <span data-surface-tint="neutral" className="h-1.5 overflow-hidden rounded-full bg-surface-hover" aria-hidden>
                  <span className="block h-full rounded-full bg-danger-emphasis" style={{ width: `${Math.round(ratio * 100)}%` }} />
                </span>
                <span className="w-20 text-right tabular-nums text-fg-muted">
                  {formatNumber(item.count)} / {formatRate(ratio)}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-fg-muted">{t("feedback.reasons.empty")}</p>
      )}
    </section>
  );
}

/**
 * 全幅の比較一覧。desktop は質問・評価（本人と管理者）・評価日時を列に分け、狭い画面は質問の下へ補足をまとめる。
 * 理由・業務 Agent・利用者は詳細で見る。
 */
function FeedbackList({
  items,
  selectedId,
  onSelect,
  sort,
  onSortChange,
}: {
  items: FeedbackItem[];
  selectedId: string | null;
  onSelect: (runId: string) => void;
  sort: DataTableSort;
  onSortChange: (sort: DataTableSort) => void;
}) {
  const columns: DataTableColumn<FeedbackItem>[] = [
    {
      key: "question",
      header: t("feedback.column.question"),
      sortable: true,
      rowHeader: true,
      className: "align-top",
      headerClassName: "lg:w-[50%]",
      render: (item) => (
        <RowTitleButton
          title={item.question}
          maxLines={2}
          subtitle={
            <span className="flex flex-wrap items-center gap-x-action gap-y-text">
              <RatingBadges item={item} />
              <span className="tabular-nums">{formatDateTime(item.updated_at)}</span>
            </span>
          }
          wideFrom="lg"
          current={item.run_id === selectedId}
          aria-label={t("feedback.list.selectNamed", { name: item.question })}
          onClick={() => onSelect(item.run_id)}
        />
      ),
    },
    {
      key: "ratings",
      header: t("feedback.column.ratings"),
      sortable: true,
      // 狭い画面（lg 未満）は質問の列の補足に出すので、列は隠す（#6297）。
      narrow: "hidden",
      wideFrom: "lg",
      headerClassName: "lg:w-[32%]",
      className: "align-top",
      render: (item) => (
        <span className="flex flex-wrap gap-text">
          <RatingBadges item={item} />
        </span>
      ),
    },
    {
      key: "updated_at",
      header: t("feedback.column.ratedAt"),
      sortable: true,
      narrow: "hidden",
      wideFrom: "lg",
      headerClassName: "lg:w-[18%]",
      className: "align-top tabular-nums",
      render: (item) => formatDateTime(item.updated_at),
    },
  ];
  return (
    <DataTable<FeedbackItem>
      rows={items}
      columns={columns}
      sort={sort}
      onSortChange={onSortChange}
      getRowKey={(item) => item.run_id}
      onRowClick={(item) => onSelect(item.run_id)}
      selectedRowKey={selectedId}
      rowProps={(item) => ({ className: INFORMATION_TABLE_ROW_CLASS, "data-testid": `feedback-row-${item.run_id}` })}
      ariaLabel={t("feedback.list.label")}
      scrollAriaLabel={listScrollLabel(t("feedback.list.label"))}
      stickyHeader
      visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
      growToViewport
      tableClassName="w-full table-fixed"
    />
  );
}

/** 一覧の行の評価（本人の評価と管理者の評価のバッジ）。 */
function RatingBadges({ item }: { item: FeedbackItem }) {
  return (
    <>
      {item.feedback ? <RatingBadge rating={item.feedback.rating} /> : null}
      {item.admin_review ? (
        <StatusBadge
          variant={item.admin_review.rating === "helpful" ? "success" : "danger"}
          label={t("feedback.list.adminBadge", { rating: ratingLabel(item.admin_review.rating) })}
        />
      ) : null}
    </>
  );
}

function RatingBadge({ rating }: { rating: FeedbackRating }) {
  return (
    <StatusBadge variant={rating === "helpful" ? "success" : "danger"} label={ratingLabel(rating)} />
  );
}

/** 解決しなかった回答（本人の 👎 か管理者の評価）。評価ケースに追加できる（#810）。 */
function notHelpful(item: FeedbackItem): boolean {
  return item.feedback?.rating === "not_helpful" || item.admin_review?.rating === "not_helpful";
}

function FeedbackDetail({ item, onReviewed }: { item: FeedbackItem; onReviewed: (run: RunState) => Promise<unknown> }) {
  const capabilities = useCapabilities();
  const canAddCase = useCanEditEvaluationSets();
  const queryClient = useQueryClient();
  return (
    <div className="space-y-block text-sm" data-testid="feedback-detail">
      <h2 className="text-base font-semibold text-fg">{t("feedback.detail.title")}</h2>
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-block gap-y-action text-xs">
        <dt className="text-fg-muted">{t("feedback.column.agent")}</dt>
        <dd className="break-words text-fg">{item.agent_name || t("feedback.agentDeleted")}</dd>
        <dt className="text-fg-muted">{t("feedback.column.user")}</dt>
        <dd className="break-words text-fg">{item.display_name || (item.user_uuid ? deletedUserLabel() : t("usage.userNone"))}</dd>
        <dt className="text-fg-muted">{t("feedback.column.ratedAt")}</dt>
        <dd className="tabular-nums text-fg">{formatDateTime(item.updated_at)}</dd>
        <dt className="text-fg-muted">{t("feedback.column.reason")}</dt>
        <dd className="break-words text-fg">{item.feedback?.reason ? reasonLabel(item.feedback.reason) : "—"}</dd>
        <dt className="text-fg-muted">{t("feedback.detail.run")}</dt>
        <dd className="break-all font-mono text-fg">{item.run_id}</dd>
      </dl>
      <section className="space-y-text">
        <h3 className="text-xs font-semibold text-fg-muted">{t("feedback.detail.question")}</h3>
        <p data-surface-tint="accent" className="whitespace-pre-wrap break-words rounded-md bg-accent-subtle px-frame py-action text-fg">{item.question}</p>
      </section>
      <section className="space-y-text">
        <h3 className="text-xs font-semibold text-fg-muted">{t("feedback.detail.answer")}</h3>
        <div className="rounded-md border border-border p-frame">
          <AnswerBody text={item.answer} className="text-sm text-fg" />
        </div>
      </section>
      <RatingSection title={t("feedback.detail.ownerRating")} rating={item.feedback} testId="feedback-detail-owner" />
      <RatingSection
        title={t("feedback.detail.adminReview")}
        rating={item.admin_review}
        by={item.reviewer_display_name || (item.admin_review?.user_uuid ? deletedUserLabel() : undefined)}
        testId="feedback-detail-admin"
      />
      {/* 管理者の評価は Agent 管理の権限だけ（本人の評価とは別に残す。#774）。 */}
      {capabilities.admin ? (
        <AnswerFeedback
          runId={item.run_id}
          current={item.admin_review}
          mode="admin"
          onSaved={onReviewed}
          onReloadLatest={() => queryClient.refetchQueries({ queryKey: ["feedback"], type: "active" }, { throwOnError: true })}
        />
      ) : null}
      {/* 解決しなかった回答を品質評価の評価ケースにする（品質評価の権限。#810）。 */}
      {canAddCase && notHelpful(item) ? (
        <AddToEvaluationCase key={item.run_id} runId={item.run_id} testId="feedback-add-case" />
      ) : null}
    </div>
  );
}

function RatingSection({
  title,
  rating,
  by,
  testId,
}: {
  title: string;
  rating: RunFeedback | null;
  by?: string;
  testId: string;
}) {
  return (
    <section className="space-y-text" data-testid={testId}>
      <h3 className="text-xs font-semibold text-fg-muted">{title}</h3>
      {rating ? (
        <>
          <div className="flex flex-wrap items-center gap-action">
            <RatingBadge rating={rating.rating} />
            {rating.reason ? <span className="text-fg">{reasonLabel(rating.reason)}</span> : null}
            {by ? <span className="text-xs text-fg-muted">{by}</span> : null}
          </div>
          {rating.comment ? <p className="whitespace-pre-wrap break-words text-fg">{rating.comment}</p> : null}
        </>
      ) : (
        <p className="text-fg-muted">{t("feedback.detail.notRated")}</p>
      )}
    </section>
  );
}
