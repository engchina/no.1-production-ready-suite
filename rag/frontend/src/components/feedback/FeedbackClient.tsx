import { useQuery } from "@tanstack/react-query";
import {
  notifyRefreshSuccess,
  PageBody,
  Tabs,
  PageHeader,
  Banner,
  Card,
  CardContent,
  DataTable,
  type DataTableSort,
  type EntityAction,
  ObjectActionBar,
  ListCount,
  ListDetailLayout,
  ListDetailPager,
  ListToolbar,
  OffsetPagination,
  offsetForPage,
  ClampedText,
  RowTitleButton,
  FilterSelect,
  isFilterActive,
  type SelectFieldOption,
  StatusBadge,
  Skeleton,
  TableSkeleton,
  SearchField,
  TimedLoadingState,
  adjacentListItems,
  useActionPending,
  useConfirm,
  ViewportScrollRegion,
  EvidenceSourceButton,
  useEvidenceSource,
  useUrlSelection,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  SourceVersionStaleNotice,
  isSourceVersionStale,
  MetricTile,
  targetOptions,
} from "@production-ready/ui";
import {
  BookmarkPlus,
  Download,
  FileText,
  MessageSquareText,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { DataLoadFailure } from "@production-ready/system-settings/rag-screens/DataLoadStates";
import { searchAnswerProfileTarget } from "@production-ready/system-settings/rag-screens/search-answer-profiles/SearchAnswerProfileSelect";
import { CitationSourceSheet } from "@production-ready/system-settings/rag-screens/search/CitationSourceSheet";
import { EVIDENCE_LABELS } from "@production-ready/system-settings/rag-screens/search/citation-evidence";
import { OperationErrorBanner } from "@/components/OperationErrorBanner";
import { EmptyState, ErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { RAG_LIST_DETAIL_STORAGE_PREFIX } from "@production-ready/system-settings/rag-screens/layout/EntityLayout";
import { useAuth } from "@/components/security/AuthProvider";
import {
  api,
  ApiError,
  type CitationFeedbackRating,
  type FeedbackDetail,
  type FeedbackCitationSnapshot,
  type FeedbackItem,
  type FeedbackSummary,
} from "@/lib/api";
import { formatDateTime, formatNumber } from "@production-ready/system-settings/rag-screens/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import { listCountProps } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { listToolbarLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { CAPABILITY_PERMISSIONS } from "@/lib/permissions";
import {
  useSearchAnswerProfiles,
  useFeedbackDashboard,
  useFeedbackDetail,
  useFeedbackEvaluationCase,
  usePromoteFeedbackToApprovedFaq,
  useListTotal,
} from "@/lib/queries";
import { saveDownloadedFile } from "@/lib/download";
import { toast } from "@/lib/toast";
import { useValuesChanged } from "@/lib/render-sync";
import { canUseDocumentWorkspace } from "@/lib/route-permissions";
import { cn } from "@/lib/utils";
import { searchableSelectLabels } from "@production-ready/system-settings/rag-screens/lib/searchable-select-labels";

import {
  FEEDBACK_ALL_PARAMS,
  FEEDBACK_PAGE_SIZES,
  FEEDBACK_PERIODS,
  FEEDBACK_REASON_LABEL_KEYS,
  FEEDBACK_REASONS,
  defaultFeedbackSearch,
  feedbackListParams,
  isFeedbackFiltered,
  parseFeedbackUrl,
  urlSort,
} from "@production-ready/system-settings/rag-screens/feedback/FeedbackClient.logic";

type DetailTab = "content" | "evidence" | "execution";

/** 期間の既定（URL に無いときの 30 日。`parseFeedbackUrl` と同じ）。 */
const DEFAULT_PERIOD = "30";

/** 一覧 + 詳細（ListDetailLayout）の画面の識別子（幅の保存 key と data-testid。#2283）。 */
const LIST_DETAIL_ID = "feedback";

export function FeedbackClient() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlState = useMemo(() => parseFeedbackUrl(searchParams), [searchParams]);
  // B 型の選択は URL の `feedback` が唯一の情報源（共有の useUrlSelection。#2283）。先頭の行を自動で選ばない。
  // 1 ペイン（xl 未満）で一覧から詳細へ入るときは履歴に積み、「一覧へ戻る」とブラウザの「戻る」で一覧へ戻る。
  // URL が先に更新された直後も、古い行の callback でページ条件を巻き戻さない。
  const setSelectionSearchParams = useCallback((next: (previous: URLSearchParams) => URLSearchParams, options?: { replace?: boolean }) => {
    setSearchParams(next(new URLSearchParams(window.location.search)), options);
  }, [setSearchParams]);
  const selection = useUrlSelection({ param: "feedback", searchParams, setSearchParams: setSelectionSearchParams, singlePane: true });
  const selectedId = selection.selectedId;
  const params = useMemo(() => feedbackListParams(urlState), [urlState]);
  const query = useFeedbackDashboard(params);
  const manualRefresh = useActionPending();
  // 件数の「N 件（全 M 件）」の M（条件を外した、見える範囲の全件）。絞り込み中だけ 1 件ぶんの取得で数える（#1891）。
  const filtered = isFeedbackFiltered(urlState);
  const allTotal = useListTotal(
    "feedback",
    {},
    async () => (await api.listFeedback(FEEDBACK_ALL_PARAMS)).items.total,
    filtered
  );
  const searchAnswerProfilesQuery = useSearchAnswerProfiles({ status: "ACTIVE", limit: 100, offset: 0 });
  // 見える範囲は backend が決める（SYSTEM_ADMIN は全員の分、ほかのロールは自分が送った分だけ。#408）。
  // 画面はその範囲を案内するだけ。
  const seesAllUsers = useAuth().user?.is_system_admin === true;
  const data = query.data;
  const page = data?.items;
  const listCount = listCountProps({ matchedTotal: page?.total, filtered, allTotal: allTotal.data });
  // 並べ替えは表の列見出し（#7461）。件数は見出しの右の 1 か所。今のページの範囲と表示件数はページ送り（表の下）が出す。
  // 絞り込みで 0 件になっても、全件数が分かるように同じ見出しを出す（#7513）。
  const listHeader = (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-action">
      <h2 id="feedback-list-heading" className="text-sm font-semibold text-fg">
        {t("feedback.list.title")}
      </h2>
      {listCount ? <ListCount {...listCount} testId="feedback-list-count" /> : null}
    </div>
  );
  const totalPages = Math.max(1, Math.ceil((page?.total ?? 0) / urlState.pageSize));

  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    let changed = false;
    for (const [key, value] of [
      ["period", urlState.periodDays == null ? "all" : String(urlState.periodDays)],
      ["size", String(urlState.pageSize)],
      ["page", String(urlState.page)],
    ] as const) {
      if (!next.has(key)) {
        next.set(key, value);
        changed = true;
      }
    }
    // 列と向きは組で直す（前の形・壊れた値も既定に置き換える。#7461）。
    if (!urlSort(next)) {
      next.set("sort", urlState.sort.key);
      next.set("order", urlState.sort.direction);
      changed = true;
    }
    if (changed) setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, urlState]);

  // 検索語は SearchField が確定した値（入力が止まって 300ms・Enter・消去。IME の変換中は確定しない）で URL に入れる（#535）。
  function applySearch(value: string) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set("q", value.slice(0, 200));
    else next.delete("q");
    next.set("page", "1");
    setSearchParams(next, { replace: true });
  }

  useEffect(() => {
    // 取り直している間は前の条件の件数なので、範囲外と判定しない（「戻る」で開いたページを保つ）。
    if (query.isPlaceholderData || !page || page.total === 0 || urlState.page <= totalPages) return;
    const next = new URLSearchParams(searchParams);
    next.set("page", String(totalPages));
    setSearchParams(next, { replace: true });
  }, [page, query.isPlaceholderData, searchParams, setSearchParams, totalPages, urlState.page]);

  function setParam(name: string, value: string | null, resetPage = true) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(name, value);
    else next.delete(name);
    if (resetPage) next.set("page", "1");
    setSearchParams(next);
  }

  function applySort(sort: DataTableSort) {
    const next = new URLSearchParams(searchParams);
    next.set("sort", sort.key);
    next.set("order", sort.direction);
    next.set("page", "1");
    setSearchParams(next);
  }

  // 検索語と絞り込みを既定に戻し 1 ページ目へ（並び順と表示件数は条件ではないので残す。#1933）。
  // 選んでいるフィードバックは絞り込みではないので外さない（page-archetypes.md §1 B「選択」）。
  function clearFilters() {
    const next = new URLSearchParams(defaultFeedbackSearch());
    next.set("sort", urlState.sort.key);
    next.set("order", urlState.sort.direction);
    next.set("size", String(urlState.pageSize));
    if (selectedId) next.set("feedback", selectedId);
    setSearchParams(next);
  }

  const periodValue = urlState.periodDays == null ? "all" : String(urlState.periodDays);
  // 「すべて」を先頭に、短い期間から並べる（page-archetypes.md「一覧の絞り込みの部品」規則 8）。
  const periodOptions: SelectFieldOption[] = [
    { value: "all", label: t("feedback.filters.all") },
    ...FEEDBACK_PERIODS.filter((days) => days != null).map((days) => ({
      value: String(days),
      label: t("feedback.filters.days", { count: days }),
    })),
  ];
  const searchAnswerProfileOptions: SelectFieldOption[] = [
    { value: "", label: t("feedback.filters.allSearchAnswerProfiles") },
    ...targetOptions((searchAnswerProfilesQuery.data?.items ?? []).map(searchAnswerProfileTarget)),
  ];
  const ratingOptions: SelectFieldOption[] = [
    { value: "", label: t("feedback.filters.allRatings") },
    { value: "helpful", label: t("feedback.rating.helpful") },
    { value: "not_helpful", label: t("feedback.rating.notHelpful") },
  ];
  const reasonOptions: SelectFieldOption[] = [
    { value: "", label: t("feedback.filters.allReasons") },
    ...FEEDBACK_REASONS.map((value) => ({ value, label: t(FEEDBACK_REASON_LABEL_KEYS[value]) })),
  ];
  const items = page?.items ?? [];
  const { previous, next } = adjacentListItems(items, selectedId, (item) => item.feedback_id);

  return (
    <div>
      <PageHeader
        title={t("feedback.page.title")}
        subtitle={t("feedback.page.subtitle")}
        actions={selectedId ? [] : [{ id: "refresh", kind: "utility", label: t("feedback.page.refresh"), icon: RefreshCw, loading: manualRefresh.pending, onClick: () => void manualRefresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), query.refetch())) }]}
        // 詳細を開いているときだけ、左上に「一覧へ戻る」（page-archetypes.md §1 B。#2283）。
        back={
          selectedId
            ? {
                label: t("common.backToList"),
                ariaLabel: t("editor.backToListOf", { list: t("feedback.list.title") }),
                onClick: selection.clear,
                testId: "feedback-detail-back",
              }
            : undefined
        }
      />
      <PageBody>
        {!selectedId ? <>
        <Banner
          severity="info"
          title={t(seesAllUsers ? "feedback.scope.allTitle" : "feedback.scope.ownTitle")}
        >
          {seesAllUsers ? null : t("feedback.scope.ownDescription")}
        </Banner>
        {/* 一覧のツールバー: 左に検索、その右に期間・対象・評価・理由の絞り込み（#1933）。条件は集計にも明細にも効き、
            選んだらすぐ URL に入れて適用する（「適用」のボタンを持たない）ので、分析の条件のフォームではなく一覧の
            絞り込みの型にそろえる。絞り込みが 5 つあるので、狭い置き場所では「絞り込み（N）」のシートにまとめる。 */}
        <ListToolbar
          search={
            <SearchField
              id="feedback-search"
              label={t("feedback.filters.search")}
              value={urlState.q}
              maxLength={200}
              placeholder={t("feedback.filters.search")}
              onSearch={applySearch}
              clearLabel={t("common.clearSearch")}
              resultCountLabel={
                page ? t("common.searchResultCount", { count: formatNumber(page.total) }) : ""
              }
            />
          }
          filters={
            <>
              <FilterSelect
                id="feedback-period"
                label={t("feedback.filters.period")}
                value={periodValue}
                options={periodOptions}
                defaultValue={DEFAULT_PERIOD}
                onValueChange={(value) => setParam("period", value)}
              />
              <FilterSelect
                id="feedback-search-answer-profile"
                // 選択肢はデータから来るので検索して選ぶ（#5266）。
                searchable
                searchLabels={searchableSelectLabels()}
                label={t("feedback.filters.searchAnswerProfile")}
                value={urlState.searchAnswerProfileId}
                options={searchAnswerProfileOptions}
                onValueChange={(value) => setParam("search_answer_profile", value)}
                // 一段目の検索・期間と同じ行に収める。全文は共通の選択欄で確認できる。
                width="md"
              />
            </>
          }
          secondaryFilters={
            <>
              <FilterSelect
                id="feedback-rating"
                label={t("feedback.filters.rating")}
                value={urlState.rating}
                options={ratingOptions}
                onValueChange={(value) => setParam("rating", value)}
                // 評価の選択肢を表示する幅。
                width="md"
              />
              <FilterSelect
                id="feedback-reason"
                label={t("feedback.filters.reason")}
                value={urlState.reason}
                options={reasonOptions}
                onValueChange={(value) => setParam("reason", value)}
                width="md"
              />
            </>
          }
          filtersLayout="sheet"
          activeFilterCount={
            [
              isFilterActive(periodValue, DEFAULT_PERIOD),
              Boolean(urlState.searchAnswerProfileId),
              Boolean(urlState.rating),
              Boolean(urlState.reason),
            ].filter(Boolean).length
          }
          searchActive={urlState.q !== ""}
          onClearFilters={clearFilters}
          labels={listToolbarLabels()}
          // 件数は一覧の見出しの右に出す（#7513）。ここは狭い置き場所のシートの「N 件を表示」だけに使う（#1933）。
          matchedCount={page?.total}
          testId="feedback-filters-toolbar"
        />
        {searchAnswerProfilesQuery.isError && searchAnswerProfilesQuery.data === undefined ? (
          // 絞り込みの候補を読み取れないまま「すべて」だけを候補なしと見せない（#4222）。一覧は読めるのでそのまま出す。
          <DataLoadFailure
            error={searchAnswerProfilesQuery.error}
            fallback={t("feedback.filters.searchAnswerProfileLoadError")}
            onRetry={() => void searchAnswerProfilesQuery.refetch()}
            layout="field"
            testId="feedback-profile-filter-load-failed"
          />
        ) : null}
        </> : null}

        {query.isLoading ? (
          <TimedLoadingState
            label={t("feedback.page.loading")}
            operationKey="feedback-list-load"
            testId="feedback-loading"
          >
            {/* 集計パネル（4 指標）と一覧の列の寸法を予約する。 */}
            <div className="grid gap-block sm:grid-cols-2 xl:grid-cols-4">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-24" />
              ))}
            </div>
            <TableSkeleton columns={6} />
          </TimedLoadingState>
        ) : query.isError ? (
          <ErrorState message={t("feedback.page.loadError")} onRetry={() => void query.refetch()} />
        ) : data ? (
          <>
            {!selectedId ? <SummaryPanel summary={data.summary} previous={data.previous_summary} /> : null}
            {items.length || selectedId ? (
              // 長い質問と根拠を読むため、すべての幅で一覧から全幅の詳細へ切り替える。
              <ListDetailLayout
                layout="single"
                listVariant="table"
                id={LIST_DETAIL_ID}
                listLabel={t("feedback.list.title")}
                detailLabel={t("feedback.detail.title")}
                storagePrefix={RAG_LIST_DETAIL_STORAGE_PREFIX}
                listHeader={listHeader}
                list={
                  items.length ? (
                    <FeedbackList items={items} sort={urlState.sort} onSortChange={applySort} selectedId={selectedId} onSelect={(id) => selection.select(id)} />
                  ) : (
                    <EmptyState title={t("feedback.list.empty")} hint={t("feedback.list.emptyHint")} />
                  )
                }
                listFooter={
                  page ? (
                    <OffsetPagination
                      offset={offsetForPage(urlState.page, urlState.pageSize)}
                      limit={urlState.pageSize}
                      total={page.total}
                      count={page.items.length}
                      onPageChange={(nextPage) => setParam("page", String(nextPage), false)}
                      pageSizeOptions={FEEDBACK_PAGE_SIZES}
                      onPageSizeChange={(size) => setParam("size", String(size))}
                      disabled={query.isPlaceholderData}
                      ariaLabel={t("feedback.pager.label")}
                      testId="feedback-pagination"
                    />
                  ) : undefined
                }
                hasSelection={selectedId !== null}
                detail={selectedId ? <FeedbackDetailPanel feedbackId={selectedId} /> : null}
                emptyDetail={
                  <EmptyState title={t("feedback.detail.emptyTitle")} />
                }
                detailToolbar={
                  selectedId ? (
                    <ListDetailPager
                      onPrevious={previous ? () => selection.select(previous.feedback_id) : null}
                      onNext={next ? () => selection.select(next.feedback_id) : null}
                      labels={{ previous: t("listDetail.previous"), next: t("listDetail.next") }}
                      testId="feedback-detail-pager"
                    />
                  ) : undefined
                }
                labels={{ resize: t("listDetail.resize"), resizeHint: t("listDetail.resizeHint") }}
              />
            ) : (
              <Card>
                <CardContent>
                  {listHeader}
                  <EmptyState title={t("feedback.list.empty")} hint={t("feedback.list.emptyHint")} />
                </CardContent>
              </Card>
            )}
          </>
        ) : null}
      </PageBody>
    </div>
  );
}

function questionSummary(item: FeedbackItem) {
  return item.question_preview ?? item.comment_preview ?? t("feedback.list.legacyPreview");
}

/** 一覧の行の補足 1 行（評価・評価の日時・コメントの有無）。対象・理由・プロファイル・モデルは詳細で見る。 */
function QuestionMeta({ item }: { item: FeedbackItem }) {
  return (
    <span className="flex flex-wrap items-center gap-x-action gap-y-text">
      <RatingBadge rating={item.rating} />
      <AgentAnswerBadge item={item} />
      <span className="tabular-nums">{formatDateTime(item.created_at)}</span>
      {item.has_comment ? (
        <span className="inline-flex items-center gap-text">
          <MessageSquareText size={14} aria-hidden />
          {t("feedback.list.hasComment")}
        </span>
      ) : null}
    </span>
  );
}

/**
 * 全幅の比較一覧。desktop は評価の項目を列で比較し、狭い画面は質問の下へ摘要をまとめる。
 */
function FeedbackList({
  items,
  sort,
  onSortChange,
  selectedId,
  onSelect,
}: {
  items: FeedbackItem[];
  sort: DataTableSort;
  onSortChange: (sort: DataTableSort) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <DataTable<FeedbackItem>
      columns={[
        {
          key: "question",
          header: t("feedback.table.question"),
          sortable: true,
          rowHeader: true,
          className: "align-top",
          headerClassName: "lg:w-[28%]",
          render: (item) => (
            <RowTitleButton
              title={questionSummary(item)}
              maxLines={2}
              subtitle={<>
                <span className="hidden text-xs text-fg-muted lg:block">{item.search_answer_profile_name ?? t("feedback.list.unknownSearchAnswerProfile")}</span>
                <span className="space-y-text lg:hidden"><QuestionMeta item={item} />
                  <span className="block text-xs text-fg-muted">{item.reason ? t(FEEDBACK_REASON_LABEL_KEYS[item.reason]) : ""}</span>
                  {item.comment_preview ? <ClampedText as="span" text={item.comment_preview} className="text-xs text-fg-muted" /> : null}
                </span>
              </>}
              current={item.feedback_id === selectedId}
              aria-label={t("feedback.list.selectNamed", { name: questionSummary(item) })}
              onClick={() => onSelect(item.feedback_id)}
              data-feedback-row-button={item.feedback_id}
            />
          ),
        },
        { key: "rating", header: t("feedback.filters.rating"), sortable: true, narrow: "hidden", wideFrom: "lg", headerClassName: "lg:w-[18%]", className: "align-top", render: (item) => <span className="flex flex-wrap gap-text"><RatingBadge rating={item.rating} /><AgentAnswerBadge item={item} /></span> },
        { key: "reason", header: t("feedback.detail.reason"), narrow: "hidden", wideFrom: "lg", headerClassName: "lg:w-[16%]", className: "align-top", render: (item) => item.reason ? <ClampedText as="span" text={t(FEEDBACK_REASON_LABEL_KEYS[item.reason])} /> : "—" },
        { key: "comment", header: t("feedback.detail.comment"), narrow: "hidden", wideFrom: "lg", headerClassName: "lg:w-[16%]", className: "align-top", render: (item) => item.comment_preview ? <ClampedText as="span" text={item.comment_preview} /> : (item.has_comment ? t("feedback.list.hasComment") : "—") },
        { key: "created_at", header: t("feedback.table.date"), sortable: true, narrow: "hidden", wideFrom: "lg", headerClassName: "lg:w-[14%]", className: "align-top tabular-nums", render: (item) => formatDateTime(item.created_at) },
      ]}
      sort={sort}
      onSortChange={onSortChange}
      rows={items}
      getRowKey={(item) => item.feedback_id}
      onRowClick={(item) => onSelect(item.feedback_id)}
      selectedRowKey={selectedId}
      rowProps={(item) => ({
        className: cn(INFORMATION_TABLE_ROW_CLASS, "align-top"),
        "data-testid": `feedback-row-${item.feedback_id}`,
      })}
      stickyHeader
      scrollAriaLabel={t("feedback.list.scrollLabel")}
      scrollTestId="feedback-scroll-region"
      visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
      growToViewport
      tableClassName="w-full table-fixed"
      ariaLabel={t("feedback.list.title")}
    />
  );
}

/** B 型の詳細の列。選んだフィードバックを内容 / 根拠 / 実行情報のタブで見せる（枠は ListDetailLayout の詳細の列）。 */
function FeedbackDetailPanel({ feedbackId }: { feedbackId: string }) {
  const [tab, setTab] = useState<DetailTab>("content");
  const query = useFeedbackDetail(feedbackId);

  // 別のフィードバックを選んだレンダーで、タブを「内容」に戻す。
  const feedbackChanged = useValuesChanged([feedbackId]);
  if (feedbackChanged) setTab("content");

  return (
    <div className="grid min-w-0 gap-block" data-testid="feedback-detail">
      <header className="space-y-text min-w-0">
        <h2 id="feedback-detail-title" className="text-base font-semibold text-fg">
          {t("feedback.detail.title")}
        </h2>
        <p className="truncate font-mono text-xs text-fg-muted" title={feedbackId}>{shortId(feedbackId)}</p>
      </header>
      {query.data ? <FeedbackPromotionActions detail={query.data} /> : null}
      <Tabs
        idPrefix="feedback"
        ariaLabel={t("feedback.detail.tabsLabel")}
        value={tab}
        onChange={(value) => setTab(value as DetailTab)}
        items={(["content", "evidence", "execution"] as DetailTab[]).map((value) => ({
          id: value,
          label: t(`feedback.detail.tab.${value}` as I18nKey),
        }))}
      />
      {query.isLoading ? (
        <TimedLoadingState
          label={t("feedback.detail.loading")}
          operationKey={`feedback-detail-${feedbackId}`}
          testId="feedback-detail-loading"
        >
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-24" />
          <Skeleton className="h-40" />
        </TimedLoadingState>
      ) : query.isError ? (
        <ErrorState message={t("feedback.detail.loadError")} onRetry={() => void query.refetch()} />
      ) : query.data ? (
        <DetailPanel detail={query.data} tab={tab} />
      ) : null}
    </div>
  );
}

function SummaryPanel({ summary, previous }: { summary: FeedbackSummary; previous: FeedbackSummary | null }) {
  return (
    <Card>
      <CardContent>
        <div className="grid gap-block lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <section className="space-y-action" aria-labelledby="feedback-summary-heading">
            <h2 id="feedback-summary-heading" className="text-sm font-semibold text-fg">
              {t("feedback.summary.title")}
            </h2>
            <div className="grid grid-cols-2 gap-x-block gap-y-action sm:grid-cols-4">
              <MetricTile label={t("feedback.summary.total")} value={formatNumber(summary.total)} detail={countDelta(summary.total, previous?.total)} />
              <MetricTile label={t("feedback.summary.questionRate")} value={summary.question_total ? formatRate((summary.resolved_questions ?? 0)/summary.question_total) : "—"} detail={summary.question_total && previous?.question_total ? rateDelta((summary.resolved_questions ?? 0)/summary.question_total,(previous.resolved_questions ?? 0)/previous.question_total) : null} />
              <MetricTile label={t("feedback.summary.unretried")} value={formatNumber(summary.unretried_unresolved ?? 0)} />
              <MetricTile label={t("feedback.summary.retryRate")} value={summary.regenerated_questions ? formatRate((summary.resolved_after_retry ?? 0)/summary.regenerated_questions) : "—"} />
            </div>
          </section>
          <section className="space-y-action" aria-labelledby="feedback-reasons-heading">
            <div className="flex items-center justify-between gap-action">
              <h2 id="feedback-reasons-heading" className="text-sm font-semibold text-fg">
                {t("feedback.reasons.title")}
              </h2>
              <span className="text-xs tabular-nums text-fg-muted">
                {t("feedback.summary.lowCount", { count: summary.not_helpful_count })}
              </span>
            </div>
            {summary.reason_counts.length ? (
              <div className="space-y-action">
                {summary.reason_counts.map((item) => {
                  const ratio = summary.not_helpful_count ? item.count / summary.not_helpful_count : 0;
                  return (
                    <div key={item.reason} className="grid grid-cols-[minmax(8rem,1fr)_minmax(5rem,1fr)_auto] items-center gap-action text-xs">
                      <span className="truncate text-fg" title={t(FEEDBACK_REASON_LABEL_KEYS[item.reason])}>{t(FEEDBACK_REASON_LABEL_KEYS[item.reason])}</span>
                      <span data-surface-tint="neutral" className="h-1.5 overflow-hidden rounded-full bg-surface-hover" aria-hidden>
                        <span className="block h-full rounded-full bg-danger-emphasis" style={{ width: `${Math.round(ratio * 100)}%` }} />
                      </span>
                      <span className="w-20 text-right tabular-nums text-fg-muted">{formatNumber(item.count)} / {formatRate(ratio)}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-fg-muted">{t("feedback.reasons.empty")}</p>
            )}
          </section>
        </div>
      </CardContent>
    </Card>
  );
}


/**
 * 回答 feedback の還流（rag_poc の FAQ 昇格・eval case 昇格）。対象の操作なので ObjectActionBar に置く。
 * 結果は toast、失敗は操作の近くの FormStatus で知らせる。
 */
function FeedbackPromotionActions({ detail }: { detail: FeedbackDetail }) {
  // 登録済みQ&Aへの反映は rag.feedback.manage を持つ利用者だけ（評価ケースの作成はフィードバックの閲覧権限で使える。#214）。
  const canPromoteFaq = useAuth().hasPermission(CAPABILITY_PERMISSIONS.feedbackManage);
  const promote = usePromoteFeedbackToApprovedFaq();
  const evaluationCase = useFeedbackEvaluationCase();
  const confirm = useConfirm();
  // 2 つの操作は起点（ObjectActionBar）が同じなので、失敗は 1 か所に、失敗した操作の文で出す（#6212）。
  const [failure, setFailure] = useState<{ operation: string; error: unknown } | null>(null);
  if (detail.target_type !== "answer") return null;
  // 評価したのは Agent が書いた回答で、保存してある RAG の回答ではない（#7352。API も断る）。
  if (detail.agent_answer && detail.agent_answer !== "as_is") {
    return <p className="text-xs text-fg-muted" data-testid="feedback-promote-unavailable">{t("feedback.promote.agentAnswer")}</p>;
  }

  async function handlePromote() {
    setFailure(null);
    const confirmed = await confirm({
      title: t("feedback.promote.faqConfirmTitle"),
      description: t("feedback.promote.faqConfirmDescription"),
      confirmLabel: t("feedback.promote.faq"),
    });
    if (!confirmed) return;
    promote.mutate(detail.feedback_id, {
      onSuccess: (result) =>
        toast.success(t("feedback.promote.faqDone", { question: result.question })),
      onError: (error) => setFailure({ operation: t("feedback.promote.faqError"), error }),
    });
  }

  // 品質評価のケースは、評価リクエストの Excel の 1 行（テンプレートと同じ列）でダウンロードする（#2065）。
  function handleEvaluationCase() {
    setFailure(null);
    evaluationCase.mutate(detail.feedback_id, {
      onSuccess: (file) => {
        saveDownloadedFile(file);
        toast.success(t("feedback.promote.evaluationDone"));
      },
      onError: (error) => setFailure({ operation: t("feedback.promote.evaluationError"), error }),
    });
  }

  // 押した操作だけを回す。要求中に別のフィードバックを開いても、そのフィードバックの操作は回さず無効にする（#819）。
  const promotePending = promote.isPending && promote.variables === detail.feedback_id;
  const evaluationCasePending =
    evaluationCase.isPending && evaluationCase.variables === detail.feedback_id;
  const promotionBusy = promote.isPending || evaluationCase.isPending;
  const actions: EntityAction[] = [
    {
      id: "approved-faq",
      label: t("feedback.promote.faq"),
      icon: BookmarkPlus,
      visible: canPromoteFaq,
      disabled: promotionBusy && !promotePending,
      loading: promotePending,
      testId: "feedback-promote-faq",
      onSelect: () => void handlePromote(),
    },
    {
      id: "evaluation-case",
      label: t("feedback.promote.evaluation"),
      icon: Download,
      // 品質評価は RAG 検索だけを測る（#7458。API も断る）。
      visible: detail.source_surface === "search",
      disabled: promotionBusy && !evaluationCasePending,
      loading: evaluationCasePending,
      testId: "feedback-promote-evaluation",
      onSelect: handleEvaluationCase,
    },
  ];
  // 出せる操作が無いときは、空の枠の分の余白も残さない（#7458）。
  if (!actions.some((action) => action.visible)) return null;
  return (
    <div className="space-y-text">
      <ObjectActionBar
        actions={actions}
        ariaLabel={t("common.objectActions.aria", { name: t("feedback.detail.title") })}
        moreLabel={t("common.objectActions.more")}
        testId="feedback-detail-actions"
      />
      <OperationErrorBanner
        error={failure?.error}
        operation={failure?.operation ?? ""}
        testId="feedback-promote-error"
      />
    </div>
  );
}

function DetailPanel({ detail, tab }: { detail: FeedbackDetail; tab: DetailTab }) {
  if (tab === "content") return <ContentTab detail={detail} />;
  if (tab === "evidence") return <EvidenceTab detail={detail} />;
  return <ExecutionTab detail={detail} />;
}

function ContentTab({ detail }: { detail: FeedbackDetail }) {
  const hasSavedText = Boolean(detail.question || detail.answer || detail.comment);
  return (
    <div id="feedback-panel-content" role="tabpanel" aria-labelledby="feedback-tab-content" className="space-y-block">
      <DetailSummary detail={detail} />
      {!hasSavedText ? <LegacyNotice /> : null}
      <TextSection title={t("feedback.detail.question")} value={detail.question} />
      <TextSection title={t("feedback.detail.answer")} value={detail.answer} />
      <section className="space-y-text">
        <h3 className="text-xs font-semibold text-fg-muted">{t("feedback.detail.reason")}</h3>
        <p className="text-sm text-fg">{detail.reason ? t(FEEDBACK_REASON_LABEL_KEYS[detail.reason]) : "—"}</p>
      </section>
      <TextSection title={t("feedback.detail.comment")} value={detail.comment} empty={t("feedback.detail.noComment")} />
      {detail.target_type === "answer" ? (
        <TextSection
          title={t("feedback.detail.correctedAnswer")}
          value={detail.corrected_answer ?? null}
          empty={t("feedback.detail.noCorrectedAnswer")}
        />
      ) : null}
    </div>
  );
}

function EvidenceTab({ detail }: { detail: FeedbackDetail }) {
  const canOpenDetail = canUseDocumentWorkspace(useAuth().hasPermission);
  const source = useEvidenceSource<FeedbackCitationSnapshot>();
  const selected = source.shown;
  const selectedIndex = selected ? detail.citations.indexOf(selected) : 0;
  const chunk = useQuery({
    queryKey: ["feedback-citation-source", detail.feedback_id, selected?.document_id, selected?.chunk_id],
    queryFn: () => api.getDocumentCitationChunk(selected!.document_id, selected!.chunk_id),
    enabled: canOpenDetail && source.selected !== null,
    retry: false,
  });
  return (
    <>
    <ViewportScrollRegion id="feedback-panel-evidence" role="tabpanel" aria-labelledby="feedback-tab-evidence" data-testid="feedback-evidence-scroll" className="space-y-block">
      {detail.citations.length ? detail.citations.map((citation, index) => {
        return (
          <article key={`${citation.chunk_id}-${index}`} className="space-y-action rounded-lg border border-border p-frame">
            <div className="flex items-start justify-between gap-action">
              <div className="space-y-text min-w-0">
                <p className={cn("truncate text-sm font-medium text-fg", !citation.file_name && "font-mono")}>{citation.file_name ?? citation.document_id}</p>
                <p className="text-xs text-fg-muted">{[citation.section_title, citation.page_number ? t("feedback.detail.page", { count: citation.page_number }) : null].filter(Boolean).join(" / ") || "—"}</p>
              </div>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm leading-6 text-fg/90">{citation.content_preview ?? t("feedback.detail.noCitationPreview")}</p>
            {canOpenDetail ? <div><EvidenceSourceButton fileName={citation.file_name ?? citation.document_id} onOpen={() => source.open(citation)} labels={EVIDENCE_LABELS} /></div> : null}
          </article>
        );
      }) : (
        <EmptyState title={t("feedback.detail.noCitations")} hint={t("feedback.detail.noCitationsHint")} />
      )}
    </ViewportScrollRegion>
    {canOpenDetail && source.mounted ? <CitationSourceSheet chunk={chunk.isError ? null : chunk.data ?? null} index={selectedIndex} open={source.selected !== null} onClose={source.close} kind={detail.answer ? "answer" : "search"} scores={{ score: null, rerankScore: selected?.rerank_score ?? null }}
      empty={chunk.isError ? isSourceVersionStale(chunk.error) ? <SourceVersionStaleNotice /> : <ErrorState message={chunk.error instanceof ApiError ? chunk.error.message : t("feedback.detail.noCitationsHint")} onRetry={() => void chunk.refetch()} /> : <TimedLoadingState label={t("documents.detail.loading")} operationKey="feedback-citation-source"><Skeleton className="h-40 w-full" /></TimedLoadingState>} /> : null}
    </>
  );
}

function ExecutionTab({ detail }: { detail: FeedbackDetail }) {
  const rows = [
    [t("feedback.filters.searchAnswerProfile"), detail.search_answer_profile_name ?? "—"],
    [t("feedback.list.trace"), detail.trace_id],
    [t("feedback.detail.outcome"), detail.execution.outcome ?? "—"],
    [t("feedback.detail.elapsed"), detail.execution.elapsed_ms == null ? "—" : t("feedback.detail.elapsedValue", { count: Math.round(detail.execution.elapsed_ms) })],
    [t("feedback.detail.citationCount"), numberOrDash(detail.execution.citation_count)],
  ];
  return (
    <div id="feedback-panel-execution" role="tabpanel" aria-labelledby="feedback-tab-execution" className="space-y-block">
      <dl className="divide-y divide-border rounded-lg border border-border">
        {rows.map(([label, value]) => <div key={label} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-block px-frame py-action text-sm"><dt className="text-fg-muted">{label}</dt><dd className="break-all font-mono text-xs leading-5 text-fg">{value}</dd></div>)}
      </dl>
    </div>
  );
}

function DetailSummary({ detail }: { detail: FeedbackDetail }) {
  return (
    <div className="flex flex-wrap items-center gap-action">
      <RatingBadge rating={detail.rating} />
      <AgentAnswerBadge item={detail} />
      <span className="text-xs text-fg-muted">{formatDateTime(detail.created_at)}</span>
      <span className="text-xs text-fg-muted">{detail.search_answer_profile_name ?? t("feedback.list.unknownSearchAnswerProfile")}</span>
    </div>
  );
}

function LegacyNotice() {
  return <div data-surface-tint="warning" className="rounded-lg border border-warning-border bg-warning-subtle p-frame text-sm text-warning-fg" role="status"><div className="flex items-start gap-action"><span className="pr-icon-line"><FileText size={16} aria-hidden /></span><div className="space-y-text"><p className="font-medium">{t("feedback.detail.legacyTitle")}</p><p className="text-xs leading-5">{t("feedback.detail.legacyHint")}</p></div></div></div>;
}

function TextSection({ title, value, empty = "—" }: { title: string; value: string | null; empty?: string }) {
  return <section className="space-y-text"><h3 className="text-xs font-semibold text-fg-muted">{title}</h3><p className="whitespace-pre-wrap break-words rounded-lg border border-border bg-surface-sunken p-frame text-sm leading-6 text-fg">{value ?? empty}</p></section>;
}

/** 利用者の評価は状態（良し悪しの判断）なので、色だけに頼らずサムズアップ / ダウンで冗長に符号化する。 */
function RatingBadge({ rating }: { rating: CitationFeedbackRating }) {
  const helpful = rating === "helpful";
  return (
    <StatusBadge
      variant={helpful ? "success" : "danger"}
      icon={helpful ? ThumbsUp : ThumbsDown}
      label={helpful ? t("feedback.rating.helpful") : t("feedback.rating.notHelpful")}
    />
  );
}

/** Agent のチャットの回答への評価の印（#7352。RAG の画面の評価には出さない）。 */
function AgentAnswerBadge({ item }: { item: FeedbackItem }) {
  return item.agent_answer ? <StatusBadge icon={false} variant="info" label={t(`feedback.agentAnswer.${item.agent_answer}`)} /> : null;
}

function formatRate(value: number) {
  return `${Math.round(value * 100)}%`;
}

function countDelta(current: number, previous: number | undefined) {
  if (previous == null) return null;
  const delta = current - previous;
  return t("feedback.summary.previousCount", { value: `${delta >= 0 ? "+" : ""}${formatNumber(delta)}` });
}

function rateDelta(current: number, previous: number | undefined) {
  if (previous == null) return null;
  const delta = Math.round((current - previous) * 100);
  return t("feedback.summary.previousPoints", { value: `${delta >= 0 ? "+" : ""}${delta}` });
}

function numberOrDash(value: number | null) {
  return value == null ? "—" : formatNumber(value);
}

function shortId(value: string) {
  return value.length > 20 ? `${value.slice(0, 20)}…` : value;
}
