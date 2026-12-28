"use client";

/**
 * 実行履歴（`/history`・`/history/<run_id>`。#1890・#1955）。チャット・RAG 検索・Wiki 検索（#6128）の実行を一覧し、全幅の詳細で
 * 回答・根拠・処理の経過を確かめる。
 *
 * - 型は 3 製品で共通（UX 契約 run-history.md）。一覧は `RunHistoryToolbar`（検索 → 状態 → 種類 → 期間 → 実行者）
 *   → `RunHistoryTable` → `OffsetPagination`、詳細は `RunDetailLayout`（概要 → 処理の経過 → 回答 → 根拠 →
 *   フィードバック → 技術的な詳細）を縦に 1 枚で並べる。RAG が持つのはデータの取得と節の中身（回答・根拠）だけ。
 * - 詳細は URL の run_id を唯一の情報源にし、戻ると一覧の検索・絞り込み・ページ・開いた行を保つ（workspace-state.md）。
 * - 見え方は backend が決める（system_admin は全員。それ以外は自分が実行した実行と、自分の会話で
 *   他の人〔system_admin〕が実行した実行。#1889・#1954）。「実行者」の列と絞り込みは、他の人の実行が
 *   見える利用者（system_admin と、他の人が実行した行を持つ利用者）だけに出す。
 */

import {
  MessageText,
  notifyRefreshSuccess,
  AnswerNotice,
  Banner,
  ProcessFailureNotice,
  ButtonLink,
  OpenConversationAction,
  OpenRunInputAction,
  type DataTableColumn,
  DEFAULT_PAGE_SIZE,
  DEFAULT_RUN_PERIOD,
  DataTable,
  OffsetPagination,
  PageBody,
  PageHeader,
  RUN_EXECUTOR_FILTERS,
  RUN_PERIODS,
  RunDetailLayout,
  RunDetailSection,
  RunDetailSkeleton,
  Skeleton,
  type RunExecutorFilter,
  type RunFact,
  runModelTokensView,
  type RunHistoryItem,
  type RunPeriod,
  type RunStatusFilter,
  RunHistoryPeriodEmptyState,
  RunHistoryTable,
  RunHistoryToolbar,
  RunSummary as RunSummaryCard,
  RunTimelineSection,
  SearchField,
  StatusBadge,
  TableSkeleton,
  TimedLoadingState,
  ClearActionButton,
  CombinedBanner,
  Card,
  EvidenceWithheldNote,
  formatRunDateTime,
  useActionPending,
  useTraceDetailsLabels,
  ListToolbar,
  INFORMATION_TABLE_VISIBLE_ROWS,
} from "@production-ready/ui";
import { ExternalLink, Network, RefreshCw } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import { GraphRunEvidence } from "./GraphRunEvidence";
import { useAuth } from "@/components/security/AuthProvider";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { AnswerDetailsPanel, citationMissingNoticeItem } from "@/components/search/AnswerDetailsPanel";
import { AnswerText } from "@/components/search/AnswerText";
import { AnswerCitations, CitationList } from "@/components/search/CitationList";
import { EVIDENCE_LABELS } from "@/components/search/citation-evidence";
import { api, type RetrievedChunk, type RunDetail, type RunFeedback, type RunSummary } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { categoryFiltersText } from "@/components/search/category-filter";
import { t } from "@/lib/i18n";
import { isPageSize, listCountProps } from "@/lib/list-paging";
import { paginationLabels } from "@/lib/pagination-labels";
import { processFailureLabels, runFailure, storageFailureNotice } from "@/lib/process-failure";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { useListTotal, useRunHistory, useRunHistoryDetail } from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";
import { useRagTraceProgress } from "@/lib/trace-progress";
import { useWorkspaceState } from "@/lib/workspace-state";

import {
  RUN_STATUS_OPTIONS,
  RUN_SURFACE_FILTERS,
  runConversationOwner,
  runDetailHref,
  runDetailPath,
  runExecutorLabel,
  runExecutorParam,
  runListUsage,
  runOutcomeView,
  runProfileLabel,
  runSearchHref,
  runStartedAt,
  runStatusLabels,
  runStatusParam,
  runSurfaceLabel,
  runTimeline,
  runUsageView,
  toRunStatus,
  type RunSurfaceFilter,
} from "./run-history-view";

const QUERY_MAX_LENGTH = 200;

interface RunHistoryView {
  q: string;
  status: RunStatusFilter;
  surface: RunSurfaceFilter;
  period: RunPeriod;
  /** 実行者の絞り込み（#1954。既定はすべて）。 */
  executor: RunExecutorFilter;
  offset: number;
  /** 1 ページの件数（表示件数。#1891）。 */
  limit: number;
  /** 最後に詳細を開いた実行（戻ったときに行に印を付ける）。 */
  selected: string | null;
}

const INITIAL_VIEW: RunHistoryView = {
  q: "",
  status: "all",
  surface: "all",
  // 期間の既定は 3 製品で共通の過去 24 時間（#7189）。明示に選んだ「すべて」は作業状態に残す。
  period: DEFAULT_RUN_PERIOD,
  executor: "all",
  offset: 0,
  limit: DEFAULT_PAGE_SIZE,
  selected: null,
};

const STATUS_FILTERS: readonly string[] = ["all", ...RUN_STATUS_OPTIONS];

function isRunHistoryView(value: unknown): value is RunHistoryView {
  const view = value as RunHistoryView;
  return (
    typeof view === "object" &&
    view !== null &&
    typeof view.q === "string" &&
    STATUS_FILTERS.includes(view.status) &&
    (RUN_SURFACE_FILTERS as readonly string[]).includes(view.surface) &&
    (RUN_PERIODS as readonly string[]).includes(view.period) &&
    (RUN_EXECUTOR_FILTERS as readonly string[]).includes(view.executor) &&
    Number.isInteger(view.offset) &&
    view.offset >= 0 &&
    isPageSize(view.limit) &&
    (view.selected === null || typeof view.selected === "string")
  );
}

/** 一覧の行 → 共通の行の形。 */
function toItem(run: RunSummary): RunHistoryItem {
  return {
    id: run.run_id,
    title: run.question || t("history.question.withheld"),
    target: runProfileLabel(run),
    href: runDetailHref(run.run_id),
    status: toRunStatus(run.status),
    kind: runSurfaceLabel(run.surface),
    models: run.models ?? (run.model_id ? [run.model_id] : []),
    executor: { name: runExecutorLabel(run), isSelf: run.executed_by_me },
    startedAt: runStartedAt(run),
    durationMs: run.elapsed_ms,
    usage: runListUsage(run),
  };
}

/** 一覧（`/history`）。 */
export function RunHistoryClient() {
  const navigate = useNavigate();
  const seesAllUsers = useAuth().user?.is_system_admin === true;
  // 検索語・絞り込み・ページ・開いた行は、詳細へ移って戻っても再読込しても残す（workspace-state.md）。
  const [view, setView] = useWorkspaceState("history.view", INITIAL_VIEW, isRunHistoryView);
  const query = useRunHistory({
    q: view.q || undefined,
    surface: view.surface === "all" ? undefined : view.surface,
    status: runStatusParam(view.status),
    executor: runExecutorParam(view.executor),
    period: view.period,
    limit: view.limit,
    offset: view.offset,
  });
  const manualRefresh = useActionPending();
  const page = query.data;
  const items = page?.items ?? [];
  // 期間のほかの検索語・絞り込みがあるか。
  const otherFiltersActive =
    Boolean(view.q) || view.status !== "all" || view.surface !== "all" || view.executor !== "all";
  // 一覧が全件より狭いか（件数の「N 件（全 M 件）」）。既定の過去 24 時間も期間で絞っているので数える（#3386）。
  const filtered = otherFiltersActive || view.period !== "all";
  // 件数の「N 件（全 M 件）」の M（条件を外した、見える範囲の全件）。絞り込み中だけ 1 件ぶんの取得で数える（#1891）。
  const allTotal = useListTotal(
    "run-history",
    {},
    async () => (await api.listRuns({ limit: 1, offset: 0 })).total,
    filtered
  );
  // 一般の利用者に、他の人が実行した行（自分の会話で system_admin が実行した行）があるか（#1954）。
  // あるときだけ「実行者」の列と絞り込みを出す（system_admin は常に出す）。
  const othersTotal = useListTotal(
    "run-history",
    { executor: "others" },
    async () => (await api.listRuns({ limit: 1, offset: 0, executor: "others" })).total,
    !seesAllUsers
  );
  const showExecutor = seesAllUsers || view.executor !== "all" || (othersTotal.data ?? 0) > 0;
  // 条件を変えたら 1 ページ目へ戻す（変わらない Enter・blur ではページを保つ）。
  const update = (patch: Partial<Pick<RunHistoryView, "q" | "status" | "surface" | "period" | "executor">>) =>
    setView((current) => {
      const next = { ...current, ...patch };
      const changed =
        next.q !== current.q ||
        next.status !== current.status ||
        next.surface !== current.surface ||
        next.period !== current.period ||
        next.executor !== current.executor;
      return changed ? { ...next, offset: 0 } : current;
    });
  const clearFilters = () =>
    setView((current) => ({ ...INITIAL_VIEW, limit: current.limit, selected: current.selected }));
  const open = (run: RunSummary) => {
    setView((current) => ({ ...current, selected: run.run_id }));
    navigate(runDetailPath(run.run_id));
  };
  const statusLabels = runStatusLabels();

  return (
    <div>
      <PageHeader
        wide
        title={t("nav.history")}
        subtitle={t("history.subtitle")}
        actions={[
          {
            id: "refresh",
            kind: "utility",
            label: t("history.refresh"),
            icon: RefreshCw,
            loading: manualRefresh.pending,
            onClick: () => void manualRefresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), query.refetch())),
          },
        ]}
      />
      <PageBody wide className="grid grid-cols-1 gap-5">
        <p className="text-sm text-fg-muted" data-testid="run-history-scope">
          {seesAllUsers ? t("history.scope.all") : t("history.scope.own")}{" "}
          {t("history.retention")}
        </p>
        {/* 一覧のツールバー: 検索 → 状態 → 種類 → 期間 → 実行者（run-history.md「一覧」。#1933 の FilterSelect）。 */}
        <RunHistoryToolbar
          search={
            <SearchField
              id="run-history-search"
              label={t("history.search.label")}
              value={view.q}
              onSearch={(value) => update({ q: value })}
              clearLabel={t("common.clearSearch")}
              resultCountLabel={
                page ? t("common.searchResultCount", { count: formatNumber(page.total) }) : ""
              }
              maxLength={QUERY_MAX_LENGTH}
              placeholder={t("history.search.placeholder")}
            />
          }
          searchActive={Boolean(view.q)}
          status={{
            value: view.status,
            onChange: (value) => update({ status: value }),
            options: RUN_STATUS_OPTIONS,
          }}
          kind={{
            value: view.surface,
            onChange: (value) => update({ surface: value as RunSurfaceFilter }),
            options: RUN_SURFACE_FILTERS.map((value) => ({
              value,
              label: value === "all" ? t("history.filter.all") : runSurfaceLabel(value),
            })),
          }}
          period={{ value: view.period, onChange: (value) => update({ period: value }) }}
          executor={showExecutor ? { value: view.executor, onChange: (value) => update({ executor: value }) } : undefined}
          onClearFilters={clearFilters}
          count={listCountProps({ matchedTotal: page?.total, filtered, allTotal: allTotal.data })}
          labels={{ status: statusLabels }}
          testId="run-history-toolbar"
        />

        {query.isError ? (
          <ApiErrorState
            error={query.error}
            fallback={t("history.loadError")}
            onRetry={() => void query.refetch()}
          />
        ) : query.isPending ? (
          <TimedLoadingState
            label={t("history.loading")}
            operationKey="run-history-load"
            testId="run-history-loading"
          >
            <TableSkeleton columns={4} />
          </TimedLoadingState>
        ) : (page?.total ?? 0) > 0 ? (
          <div className="grid gap-2">
            <RunHistoryTable<RunSummary>
              growToViewport
              rows={items}
              toItem={toItem}
              onOpen={open}
              showExecutor={showExecutor}
              // 実行ごとのモデルの利用量（合計の token。#3466）。見出しは Agent と同じ「token」。
              showModels
              showUsage
              extraColumns={runExtraColumns()}
              selectedRunId={view.selected}
              // 件数が減って保存したページが範囲外になったら OffsetPagination が最後のページへ戻す。
              loading={items.length === 0}
              labels={{
                table: t("history.list.aria"),
                columns: { models: t("history.col.model"), usage: t("history.col.usage") },
                modelNotRecorded: t("history.modelNotRecorded"),
                status: statusLabels,
              }}
              testId="run-history"
            />
            <OffsetPagination
              offset={view.offset}
              limit={view.limit}
              total={page?.total ?? 0}
              count={items.length}
              onPageChange={(_page, nextOffset) =>
                setView((current) => ({ ...current, offset: nextOffset }))
              }
              onPageSizeChange={(nextLimit) =>
                setView((current) => ({ ...current, limit: nextLimit, offset: 0 }))
              }
              labels={paginationLabels()}
              ariaLabel={t("history.paginationLabel")}
              testId="run-history-pagination"
            />
          </div>
        ) : (
          <Card>
            {!otherFiltersActive && view.period !== "all" && allTotal.data !== 0 ? (
              // 期間（既定は過去 24 時間）だけで絞り、その中に実行が無くそれより前にはある: 期間を広げる操作を出す（#3386）。
              <RunHistoryPeriodEmptyState
                period={view.period}
                onShowAll={() => update({ period: "all" })}
                testId="run-history-period-empty"
              />
            ) : filtered && allTotal.data !== 0 ? (
              <EmptyState
                title={t("history.noMatch.title")}
                hint={t("history.noMatch.hint")}
                action={<ClearActionButton label={t("history.clearFilters")} onClick={clearFilters} />}
              />
            ) : (
              <EmptyState
                title={t("history.empty.title")}
                hint={t("history.empty.hint")}
              />
            )}
          </Card>
        )}
      </PageBody>
    </div>
  );
}

/** RAG の列（回答の対応）。所要時間の右に置き、狭い画面では出さない（詳細の概要で見る）。 */
function runExtraColumns(): DataTableColumn<RunSummary>[] {
  return [
    {
      key: "outcome",
      header: t("history.col.outcome"),
      className: "whitespace-nowrap",
      render: (run) => <StatusBadge {...runOutcomeView(run)} />,
    },
  ];
}

/** 詳細（`/history/<run_id>`）。 */
export function RunHistoryDetailClient({ runId }: { runId: string }) {
  const navigate = useNavigate();
  const detail = useRunHistoryDetail(runId);
  const manualRefresh = useActionPending();

  return (
    <div>
      <PageHeader
        wide
        title={t("history.detail.title")}
        back={{
          label: t("common.backToList"),
          ariaLabel: t("editor.backToListOf", { list: t("nav.history") }),
          onClick: () => navigate(APP_ROUTES.history),
          testId: "run-history-back",
        }}
        actions={[
          {
            id: "refresh",
            kind: "utility",
            label: t("history.refresh"),
            icon: RefreshCw,
            loading: manualRefresh.pending,
            onClick: () => void manualRefresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), detail.refetch())),
          },
        ]}
      />
      <PageBody wide className="grid grid-cols-1 gap-5">
        {detail.isError ? (
          <ApiErrorState
            error={detail.error}
            fallback={t("history.detail.loadError")}
            onRetry={() => void detail.refetch()}
          />
        ) : detail.isPending ? (
          <TimedLoadingState
            label={t("history.detail.loading")}
            operationKey="run-history-detail-load"
            testId="run-history-detail-loading"
          >
            <RunDetailSkeleton />
          </TimedLoadingState>
        ) : (
          <RunDetailView run={detail.data} />
        )}
      </PageBody>
    </div>
  );
}

function RunDetailView({ run }: { run: RunDetail }) {
  const { user, hasPermission } = useAuth();
  const seesAllUsers = user?.is_system_admin === true;
  // 引用箇所のプレビューは文書を読む権限（backend の `_DOCUMENT_VIEW`）がある利用者だけ。
  const canPreview = [
    MENU_PERMISSIONS.upload,
    MENU_PERMISSIONS.fileList,
    MENU_PERMISSIONS.search,
    MENU_PERMISSIONS.chat,
    MENU_PERMISSIONS.knowledgeBases,
  ].some((permission) => hasPermission(permission));
  // 会話を開けるのは会話の持ち主と system_admin だけ（会話の API の見え方。#1889・#1928）。
  // 持ち主の会話で system_admin が実行した行も、持ち主は会話を開ける（#1954）。
  const canOpenConversation = seesAllUsers || run.owned_by_me === true;
  const chatHref =
    canOpenConversation &&
    run.conversation_id &&
    run.search_answer_profile_id &&
    hasPermission(MENU_PERMISSIONS.chat)
      ? `${APP_ROUTES.previousChat}?${new URLSearchParams({
          search_answer_profile_id: run.search_answer_profile_id,
          conversation_id: run.conversation_id,
          // やり直した質問の実行は、その質問の分岐を開く（#7236）。
        }).toString()}${run.message_id ? `#message-${encodeURIComponent(run.message_id)}` : ""}`
      : null;
  // 「RAG 検索で開く」（#3309）: 本人の RAG 検索の実行を、質問と条件を入れて RAG 検索の画面に開く（検索はしない）。
  const searchHref = runSearchHref(run, { canOpenSearch: hasPermission(MENU_PERMISSIONS.search) });
  const statusLabels = runStatusLabels();
  const traceLabels = useTraceDetailsLabels();
  const succeeded = run.status === "success";
  // 保存した根拠のうち、今の権限で見られない根拠の数（#3252）。
  const withheld = run.withheld_evidence_count ?? 0;
  // 失敗は 3 製品共通の失敗のカード（チャットと同じ 1 文目・次の操作。#2342）。
  const failure = runFailure(run);

  // モデル・token・モデルの呼び出し（実行のときに記録した値。Agent の実行の詳細と同じ形。#3419）。
  const usageView = runUsageView(run);
  // 2 つ以上のモデルを呼んだ実行はモデルごとの token を出す。
  const modelTokens = runModelTokensView(run.usage, (values) => t("history.detail.modelTokensValue", values));
  const extraFacts: RunFact[] = [
    ...(run.surface === "graph" && seesAllUsers && run.graph_diagnostics && !run.usage ? [] : [
      { id: "modelCalls", label: t("history.detail.modelCalls"), value: usageView.modelCalls, tabular: Boolean(run.usage && run.usage.measurement !== "unmeasured" && Number.isFinite(run.usage.requests)) },
    ]),
    ...(run.personal_documents ? [{ id: "personalDocuments", label: t("personalDocuments.history"), value: t("personalDocuments.history.searched") }] : []),
    ...(modelTokens ? [{ id: "modelTokens", label: t("history.detail.modelTokens"), value: modelTokens, tabular: true }] : []),
    ...(run.surface === "graph" ? graphFacts(run, seesAllUsers) : run.surface === "wiki"
      ? wikiFacts(run)
      : [{ id: "citations", label: t("history.detail.citations"), value: formatNumber(run.citation_count), tabular: Number.isFinite(run.citation_count) }]),
  ];
  if (run.status === "error") {
    extraFacts.push({
      id: "errorStage",
      label: t("history.detail.errorStage"),
      value: failure?.failedStep ?? t("history.detail.errorStageNotRecorded"),
    });
  }

  const storageNotice = storageFailureNotice(run.storage_failures, run.run_id);

  // 処理の経過は共通の span の表の snapshot（実行の trace の API。#3226）。終わった実行なので 1 回だけ読む。
  const trace = useRagTraceProgress({
    key: run.run_id,
    bodyPath: `/api/history/runs/${encodeURIComponent(run.run_id)}/trace`,
    active: false,
    fetchSnapshot: (signal) => api.getRunTrace(run.run_id, signal),
  });
  const timeline = runTimeline(trace);
  // 処理の詳細（#2325）: 回答の記録の詳細と技術的な識別子を、処理の経過のタイムラインの後ろに 1 か所で畳む。
  // チャット・RAG 検索の処理の経過の「処理の詳細」と同じ名前・同じ部品（`RunProcessDetails`）・同じ位置。
  const processDetails = <AnswerDetailsPanel diagnostics={run.answer_diagnostics} recordedModels={run.usage?.models ?? (run.model_id ? [run.model_id] : [])} />;

  return (
    <RunDetailLayout
      testId="run-history-detail"
      summary={
        <RunSummaryCard
          testId="run-history-summary"
          status={toRunStatus(run.status)}
          labels={{ summary: t("history.detail.summary"), status: statusLabels }}
          badges={<StatusBadge {...runOutcomeView(run)} />}
          question={run.question || t("history.question.withheld")}
          startedAt={runStartedAt(run)}
          finishedAt={run.elapsed_ms != null ? run.created_at : null}
          durationMs={run.elapsed_ms}
          kind={runSurfaceLabel(run.surface)}
          executor={{ name: runExecutorLabel(run), isSelf: run.executed_by_me }}
          owner={runConversationOwner(run)}
          target={{ label: t("history.detail.profile"), value: runProfileLabel(run) }}
          model={usageView.model}
          usage={usageView.usage}
          runId={run.run_id}
          extraFacts={extraFacts}
          alert={
            run.status === "blocked" ? (
              <Banner severity="warning">{t("history.result.blocked")}</Banner>
            ) : failure ? (
              <ProcessFailureNotice failure={failure} labels={processFailureLabels()} testId="run-history-failure" />
            ) : storageNotice ? (
              // 回答は作ったが一部を保存できなかった実行（#2342）。
              <ProcessFailureNotice
                failure={storageNotice}
                severity="warning"
                labels={processFailureLabels()}
                testId="run-history-storage-failure"
              />
            ) : null
          }
          actions={
            // 「会話を開く」（チャット。#2343）と「RAG 検索で開く」（RAG 検索。#3309）は 3 製品共通の部品で、
            // 実行のきっかけでどちらか 1 つだけが出る。
            <>
              <OpenConversationAction
                href={chatHref}
                linkComponent={Link}
                labels={{ label: t("history.detail.openChat"), ariaLabel: t("history.detail.openChatLabel") }}
                testId="run-history-open-chat"
              />
              <OpenRunInputAction
                href={searchHref}
                linkComponent={Link}
                labels={{ label: t("history.detail.openSearch"), ariaLabel: t("history.detail.openSearchLabel") }}
                testId="run-history-open-search"
              />
              {/* Wiki で選んだ原文からのチャットは、元の Wiki 検索の実行へ移れる（一方向。#6128）。 */}
              {run.wiki_run_id ? (
                <ButtonLink
                  to={runDetailPath(run.wiki_run_id)}
                  linkComponent={Link}
                  icon={Network}
                  aria-label={t("history.detail.openWikiRunLabel")}
                  testId="run-history-open-wiki-run"
                >
                  {t("history.detail.openWikiRun")}
                </ButtonLink>
              ) : null}
            </>
          }
        />
      }
      answer={
        run.answer_generated && succeeded ? (
          <RunDetailSection title={t("history.result.answer")} testId="run-history-answer">
            {run.answer_available && run.answer ? (
              <div className="space-y-3">
                <AnswerText
                  text={run.answer}
                  citations={canPreview ? run.citations : []}
                  diagnostics={run.answer_diagnostics}
                />
                {/* 本文に引用を対応付けられなかった回答の案内（チャット・RAG 検索と同じ項目。#5391）。 */}
                <CombinedBanner testId="answer-notices" items={[citationMissingNoticeItem(run.answer_diagnostics)]} />
                {/* 回答に付けた注意書き（そのときの文。#2405）。 */}
                <AnswerNotice notice={run.answer_notice} label={t("answer.notice.label")} />
              </div>
            ) : (
              <p className="text-sm text-fg-muted" data-testid="run-history-answer-missing">
                {t("history.result.answerMissing")}
              </p>
            )}
          </RunDetailSection>
        ) : null
      }
      timeline={
        <RunTimelineSection
          loadCallBody={trace.loadCallBody}
          status={toRunStatus(run.status)}
          traceId={timeline.traceId}
          title={t("history.process.title")}
          steps={timeline.steps}
          totalDurationMs={run.elapsed_ms}
          empty={
            trace.loaded || trace.failed ? (
              <p className="text-sm text-fg-muted" data-testid="run-history-timeline-empty">
                {timeline.legacy ? traceLabels.legacy : t("history.process.empty")}
              </p>
            ) : (
              // 処理の経過は実行の詳細の後から読む別の取得なので、節の先頭に文言と経過時間を 1 か所だけ出し、
              // 読み込み後の形（閉じた段の一覧の見出しの 1 行）の Skeleton で覆う（#4649）。
              <TimedLoadingState
                label={t("history.process.loading")}
                operationKey={`run-history-trace-load:${run.run_id}`}
                testId="run-history-timeline-loading"
              >
                <Skeleton className="h-[var(--button-height-sm)] w-64 max-w-full" />
              </TimedLoadingState>
            )
          }
          processDetailsProps={{ metadata: { conversationId: run.conversation_id ?? null, messageId: run.message_id ?? null }, title: t("answer.process.details"), testId: "run-history-technical", summaryTestId: "run-history-process-details" }}
          processDetails={processDetails}
          // 表に書けなかった span がある（#3226。3 製品共通の案内を段の一覧の後ろに出す）。
          partial={trace.partial}
          readTruncated={trace.readTruncated}
          droppedSpans={trace.droppedSpans}
          testId="run-history-timeline"
        />
      }
      evidence={
        succeeded && run.surface === "graph" ? (
          <RunDetailSection title={t("history.graph.summary")} testId="run-history-graph">
            {run.graph_proof_available && hasPermission(MENU_PERMISSIONS.graphSearch)
              ? <GraphRunEvidence key={run.run_id} runId={run.run_id} />
              : <p className="text-sm text-fg-muted"><MessageText text={t("history.graph.note")} /></p>}
            {seesAllUsers && run.graph_diagnostics && <p className="text-sm text-fg-muted"><MessageText text={t("history.graph.billing")} /></p>}
            {run.graph_search?.partial && <p className="text-sm">{t("graph.partial")}</p>}
            {run.graph_search?.truncated && <p className="text-sm">{t("graph.truncated")}</p>}
          </RunDetailSection>
        ) : succeeded && run.surface === "wiki" ? (
          <WikiHitsSection run={run} withheld={withheld} />
        ) : succeeded ? (
          <RunDetailSection
            title={
              // 回答を作った実行は回答の根拠（件数と内訳はチャットと同じ折りたたみの見出し。#2328）、検索だけの実行は
              // 検索結果の件数（RAG 検索と同じ。#2040）。
              run.answer_generated ? t("history.result.evidence") : `${t("search.results")}（${run.citations.length}）`
            }
            testId="run-history-evidence"
          >
            {(run.citations.length || withheld) && run.answer_generated ? (
              // チャットと同じ部品（「AI に渡した N 件 ／ 回答で引用 M 件」の折りたたみ・一定の高さの中のスクロール）。
              // 今の権限で見られない根拠は数だけ（#3252）。
              <AnswerCitations
                citations={run.citations}
                idPrefix={`run-${run.run_id}`}
                listTestId="run-history-citations"
                cardProps={{ preview: canPreview }}
                withheldCount={withheld}
              />
            ) : run.citations.length || withheld ? (
              <CitationList
                citations={run.citations}
                idPrefix={`run-${run.run_id}`}
                listTestId="run-history-citations"
                cardProps={{ preview: canPreview }}
                withheldCount={withheld}
              />
            ) : (
              <p className="text-sm text-fg-muted">{t("history.result.noCitations")}</p>
            )}
          </RunDetailSection>
        ) : null
      }
      feedback={
        run.feedback.length ? (
          <RunFeedbackSection feedback={run.feedback} canOpen={hasPermission(MENU_PERMISSIONS.feedback)} />
        ) : null
      }
    />
  );
}

function graphDiagnostics(data: NonNullable<RunDetail["graph_diagnostics"]>): RunFact[] {
  const calls = (n: number | null) => n == null ? t("history.graph.unknown") : t("history.graph.callCount", { n });
  return [
    { id: "graphSeeds", label: t("history.graph.seeds"), value: data.seeds == null
      ? t("history.graph.unknown") : t("history.graph.count", { n: data.seeds }) },
    { id: "graphDuplicates", label: t("history.graph.duplicates"), value: t("history.graph.count", { n: data.duplicate_refs }) },
    { id: "graphCalls", label: t("history.graph.calls"), wide: true, value: [
      // Select AI は廃止した。呼び出した（または不明の）以前の記録だけに出す（#7174）。
      ...(data.generation_calls === 0 ? [] : [t("history.graph.generationCalls", { calls: calls(data.generation_calls) })]),
      t("history.graph.embeddingCalls", { calls: calls(data.embedding_calls) }),
    ].join(" ・ ") },
    ...(data.stops.length ? [{ id: "graphStops", label: t("history.graph.stops"), wide: true,
      value: data.stops.map((reason) => t(`history.graph.stop.${reason}`)).join("、") }] : []),
  ];
}

function graphFacts(run: RunDetail, admin: boolean): RunFact[] {
  const data = run.graph_search;
  if (!data) return [];
  const requested = data.requested_strategy;
  const executed = t(`graph.${data.strategy}`);
  const changed = requested && requested !== data.strategy;
  return [
    {
      id: "graphStrategy",
      label: changed ? t("history.graph.methods") : t("history.graph.executed"),
      value: changed ? t("history.graph.transition", {
        requested: t(`graph.${requested}`),
        executed,
      }) : executed,
    },
    { id: "graphRange", label: t("history.graph.range"), value: t("graph.stats", {
      nodes: data.nodes, edges: data.edges, evidence: data.evidence,
    }) },
    ...fileFacts(data.files),
    ...categoryFacts(data.filters),
    // 質問の検索は経路を返さない。経路のある以前の記録だけに出す（#7171）。
    ...(data.paths ? [{ id: "graphPaths", label: t("history.graph.paths"), value: t("history.graph.distance", {
      count: data.paths, hops: data.max_hops,
    }) }] : []),
    ...(admin && run.graph_diagnostics ? graphDiagnostics(run.graph_diagnostics) : []),
    ...(data.fallback_reason ? [{
      id: "graphReason", label: t("history.graph.reason"), wide: true,
      // 以前の記録では起点の不一致と候補不足、指定の失効と範囲変更を区別できない。
      value: data.fallback_reason === "start" || data.fallback_reason === "changed"
        ? t(`history.graph.${data.fallback_reason}`) : t(`graph.reason.${data.fallback_reason}`),
    }] : []),
  ];
}

/** Wiki 検索の実行の概要の項目（KB の範囲・該当した原文の数。#6128）。 */
function wikiFacts(run: RunDetail): RunFact[] {
  const total = run.wiki_search?.total;
  return [
    {
      id: "wikiKnowledgeBases",
      label: t("history.detail.wikiKnowledgeBases"),
      value: run.wiki_search?.knowledge_bases.map((kb) => kb.name).join("、") || t("history.profile.none"),
    },
    {
      id: "wikiTotal",
      label: t("history.detail.wikiTotal"),
      value: total == null ? t("history.detail.errorStageNotRecorded") : formatNumber(total),
      tabular: total != null,
    },
    ...fileFacts(run.wiki_search?.files),
    ...categoryFacts(run.wiki_search?.filters),
  ];
}

/** 検索を絞ったファイルの数（絞っていない実行では出さない。#7187）。 */
function fileFacts(count: number | undefined): RunFact[] {
  return count ? [{ id: "fileScope", label: t("history.detail.fileScope"), value: t("fileScope.count", { count: formatNumber(count) }), tabular: true }] : [];
}

/** 検索を絞った文書の分類（絞っていない実行では出さない。#7271）。 */
function categoryFacts(filters: Record<string, string> | undefined): RunFact[] {
  const value = categoryFiltersText(filters);
  return value ? [{ id: "categoryScope", label: t("history.detail.categoryScope"), value }] : [];
}

/** Wiki 検索の上位の原文（記録した unit の題名とファイル。#6128）。今の権限で見られない原文は数だけ（#3252）。 */
function WikiHitsSection({ run, withheld }: { run: RunDetail; withheld: number }) {
  const rows = run.citations.map((chunk, index) => ({ chunk, rank: index + 1 }));
  const columns: DataTableColumn<{ chunk: RetrievedChunk; rank: number }>[] = [
    { key: "rank", header: t("history.wikiHits.col.rank"), className: "tnum w-16 text-fg-muted", render: (row) => formatNumber(row.rank) },
    { key: "title", header: t("history.wikiHits.col.title"), rowHeader: true, render: (row) => row.chunk.text },
    { key: "file", header: t("history.wikiHits.col.file"), narrow: "summary", className: "text-fg-muted", render: (row) => row.chunk.file_name ?? row.chunk.document_id },
  ];
  return (
    <RunDetailSection title={t("history.result.wikiHits")} testId="run-history-wiki-hits">
      {rows.length || withheld ? (
        <>
          <EvidenceWithheldNote count={withheld} labels={EVIDENCE_LABELS} className="mb-2" />
          <ListToolbar count={listCountProps({ matchedTotal: rows.length, filtered: false })} testId="run-history-wiki-hits-toolbar" />
          <DataTable
            visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
            stickyHeader
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.chunk.chunk_id}
            ariaLabel={t("history.result.wikiHits")}
            tableClassName="w-full text-sm md:min-w-[32rem]"
          />
        </>
      ) : (
        <p className="text-sm text-fg-muted">{t("history.result.wikiHitsEmpty")}</p>
      )}
    </RunDetailSection>
  );
}

function RunFeedbackSection({ feedback, canOpen }: { feedback: RunFeedback[]; canOpen: boolean }) {
  const columns: DataTableColumn<RunFeedback>[] = [
    {
      key: "rating",
      header: t("history.feedback.col.rating"),
      rowHeader: true,
      // 375px は評価・行の操作（「フィードバックを開く」）が並ぶので、評価の印は折り返す（#6297）。
      // ボタンの幅が広く、短い評価も 1 行にすると表があふれるので、STATUS_COLUMN_WRAP_CLASS は使わない（#7291）。
      className: "max-md:[&_[data-status-variant]]:min-w-[5em] max-md:[&_[data-status-variant]]:whitespace-normal",
      render: (item) => (
        <StatusBadge
          variant={item.rating === "helpful" ? "success" : "warning"}
          label={
            item.rating === "helpful" ? t("feedback.rating.helpful") : t("feedback.rating.notHelpful")
          }
        />
      ),
    },
    {
      key: "createdAt",
      header: t("history.col.createdAt"),
      narrow: "summary",
      className: "tnum text-fg-muted",
      render: (item) => formatRunDateTime(item.created_at),
    },
  ];
  if (canOpen) {
    columns.push({
      key: "open",
      header: t("history.feedback.col.actions"),
      align: "right",
      render: (item) => (
        <ButtonLink
          to={`${APP_ROUTES.feedback}?${new URLSearchParams({ feedback: item.feedback_id, period: "all" }).toString()}`}
          linkComponent={Link}
          size="sm"
          variant="ghost"
          trailingIcon={ExternalLink}
          // 320px（拡大した画面を含む）は評価の印と並べて入らないので、ボタンの名前を「フィードバック／を開く」で折り返す（#7317）。
          className="max-[359px]:h-auto max-[359px]:py-1.5 max-[359px]:text-left max-[359px]:[&>span]:min-w-[7em]! max-[359px]:[&>span]:whitespace-normal!"
          testId={`run-history-feedback-open-${item.feedback_id}`}
        >
          {t("history.feedback.open")}
        </ButtonLink>
      ),
    });
  }
  return (
    <RunDetailSection
      title={t("history.feedback.title")}
      testId="run-history-feedback"
    >
      {/* 件数は表の上のツールバーの ListCount 1 か所（見出しのバッジにしない。#4636）。 */}
      <ListToolbar count={listCountProps({ matchedTotal: feedback.length, filtered: false })} testId="run-history-feedback-toolbar" />
      <DataTable visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} stickyHeader
        columns={columns}
        rows={feedback}
        getRowKey={(item) => item.feedback_id}
        ariaLabel={t("history.feedback.title")}
        tableClassName="w-full text-sm md:min-w-[32rem]"
      />
    </RunDetailSection>
  );
}

