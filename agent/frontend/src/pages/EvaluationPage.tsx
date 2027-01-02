import { ApiError } from "@/lib/api";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearchParams } from "react-router-dom";
import { CircleStop, ClipboardList, Download, FlaskConical, History, ListChecks, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Banner,
  MessageText,
  FieldSkeleton,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ClarificationRecord,
  DEFAULT_PAGE_SIZE,
  Disclosure,
  EmptyState,
  IdentifierList,
  IdentifierText,
  INFORMATION_TABLE_ROW_CLASS,
  ListSkeleton,
  ListToolbar,
  PageBody,
  PageHeader,
  ProcessingIndicator,
  RowActionMenu,
  RowTitleButton,
  TargetSelectField,
  type SelectTarget,
  SelectField,
  SideSheet,
  StatusBadge,
  TableSkeleton,
  TimedLoadingState,
  toast,
  sortTableRows,
  useConfirm,
  type ClarificationRecordEntry,
  type DataTableColumn,
  type DataTableSort,
  type EntityAction,
  type StatusVariant,
  ApiErrorDetailList,
  presentApiError,
  ApiErrorState,
  apiErrorMessage,
  adjacentListItems,
  dataLoadView,
  MetricTile,
  DISPLAY_DATE_TIME,
  formatDisplayDateTime,
  ServerPagedDataTable,
  type ServerPagedDataTableProps,
  useAfterNavigation,
  useRemovedTarget,
} from "@production-ready/ui";

import { deletedUserLabel } from "@production-ready/system-settings";
import { DataLoadFailure } from "@/components/DataLoadStates";
import {
  AnswerBody,
  downloadBlob,
  formatNumber,
  isNullableString,
  isString,
  useWorkspaceState,
  writeWorkspaceValue,
} from "@production-ready/system-settings/agent-chat";
import { MissingEditorTarget } from "@/components/EntityLayout";
import { listTotal } from "@/components/ListFilters";
import { listScrollLabel, PagedDataTable, usePersistedServerPaging, usePersistedServerSort, usePersistedSort } from "@/components/ListViews";
import { EvaluationCompare } from "@/components/evaluation/EvaluationCompare";
import { EvaluationSetEditor } from "@/components/evaluation/EvaluationSetEditor";
import {
  EvaluationVersionField,
  evaluatedVersionLabel,
  usableEvaluationTarget,
  useCanEvaluateDraft,
} from "@/components/evaluation/EvaluationVersionField";
import {
  agentTarget,
  oldestCreated,
  agentApi,
  type AgentListItem,
  type EvaluationCaseResult,
  type EvaluationCaseTrials,
  type EvaluationFieldResult,
  type EvaluationInterval,
  type EvaluationStability,
  type EvaluationOutputValue,
  type EvaluationClarificationRound,
  type EvaluationJob,
  type EvaluationJobItem,
  type EvaluationJobsPage,
  type EvaluationJobStatus,
  type EvaluationSetItem,
  type EvaluationSummary,
  type EvaluationTarget,
} from "@/lib/api";
import { appPath } from "@/lib/base-path";
import { useEditorRoute } from "@/lib/editor-route";
import { t, type I18nKey } from "@/lib/i18n";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";
import { NonPersistentStorageNotice } from "@/components/system/StorageNotice";

// 品質評価（#776）。業務 Agent ごとの評価セット（評価ケースの集まり）で業務 Agent を実行し、
// 期待する回答の要点と比べて合否を判定する。評価の Run は承認が要るツールを実行しない（dry-run）で、
// 期待するツールを指定したケースはツールの選択も判定する。画面の形は RAG の品質評価・NL2SQL の
// 品質評価にそろえる（D-7494。評価セット → 過去の評価 → 実行状況 → 評価結果（前回との比較）→ 安定性 →
// ケース別結果 → 比較）。比べる 2 つの評価は比較のカードの欄で選ぶので、過去の評価の表と離れていてよい。

const POLL_INTERVAL_MS = 1500;
// 過去の評価の 1 ページ（サーバー側のページング。終わった評価は削除せずに残る。#794・#3235）。
const JOBS_PAGE_SIZE = DEFAULT_PAGE_SIZE;
// 過去の評価の並べ替えられる列（API の `sort` と同じ）と既定の並び（#7461）。
const JOB_SORT_COLUMNS = ["created_at", "set_name", "agent_version", "agent_name", "status", "case_count", "pass_rate"];
const JOB_DEFAULT_SORT: DataTableSort = { key: "created_at", direction: "desc" };
const ACTIVE: ReadonlySet<EvaluationJobStatus> = new Set(["queued", "running"]);
// 1 ケースを反復する回数の選択肢（#2582。backend の上限は 10 回）。
const TRIAL_OPTIONS = [1, 2, 3, 5, 10] as const;

/** URL の `job` に入れてよい評価の ID の形（違えば API に問い合わせず「見つからない」を出す）。 */
const JOB_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

/** ケース × 試行の結果のキー（#2582。反復しない評価ではケースの ID と同じ）。 */
function resultKey(result: EvaluationCaseResult): string {
  const trial = result.trial ?? 1;
  return trial > 1 ? `${result.case.id}#${trial}` : result.case.id;
}

export function EvaluationPage() {
  const queryClient = useQueryClient();
  const editor = useEditorRoute();
  const [agentId, setAgentId] = useWorkspaceState("evaluation", "agentId", "", isString);
  // 同じタブで見ていた評価。別の画面から戻ったときに出す。
  const [storedJobId, setStoredJobId] = useWorkspaceState<"evaluation", string | null>("evaluation", "jobId", null, isNullableString);
  // 業務 Agent の画面の「品質評価で比べる」（`?agent=<id>`。#1867）。その業務 Agent を選び、URL からは外す。
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedAgentId = searchParams.get("agent");
  useEffect(() => {
    if (!linkedAgentId) return;
    setAgentId(linkedAgentId);
    setStoredJobId(null);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("agent");
        next.delete("job");
        return next;
      },
      { replace: true }
    );
  }, [linkedAgentId, setAgentId, setStoredJobId, setSearchParams]);

  // 表示する評価の正本は URL の `job`（共有・再読込・新しいタブで同じ評価を開ける。D-7494）。URL に無ければ
  // 同じタブで見ていた評価を出し、それも無ければ何も選ばない（3 製品で同じ）。
  const urlJobId = searchParams.get("job");
  const changeJob = useCallback(
    (id: string | null, options?: { replace?: boolean }) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (id === null) next.delete("job");
          else next.set("job", id);
          next.delete("id");
          return next;
        },
        options
      );
    },
    [setSearchParams]
  );
  const showJob = useCallback(
    (id: string) => {
      if (!linkedAgentId) setStoredJobId(id);
    },
    [linkedAgentId, setStoredJobId]
  );
  const forgetJob = useCallback(() => {
    setStoredJobId(null);
    if (urlJobId !== null) changeJob(null, { replace: true });
  }, [changeJob, setStoredJobId, urlJobId]);

  // 始めた評価を開く。応答を待つ間に別の画面へ移っていれば、引き戻さない（#7499）。
  const openStarted = useAfterNavigation((id: string) => changeJob(id));

  const agents = useQuery({ queryKey: ["agents"], queryFn: agentApi.listAgents });
  const usableAgents = useMemo(
    () => (agents.data?.agents ?? []).filter((agent) => agent.enabled),
    [agents.data]
  );
  const selectedAgentId = usableAgents.some((agent) => agent.id === agentId) ? agentId : (oldestCreated(usableAgents)?.id ?? "");
  const selectedAgent = usableAgents.find((agent) => agent.id === selectedAgentId);
  // 評価する版（#810）。選んだ業務 Agent ごとの選択で、業務 Agent を変えたら既定に戻す。
  // 実行の意思なので作業状態には残さない（workspace-state.md）。
  const [versionChoice, setVersionChoice] = useState<{ agentId: string; value: EvaluationTarget } | null>(null);
  const canEvaluateDraft = useCanEvaluateDraft(selectedAgent);
  const target = usableEvaluationTarget(
    selectedAgent,
    versionChoice?.agentId === selectedAgentId ? versionChoice.value : null,
    canEvaluateDraft
  );

  // 1 ケースを反復する回数（#2582）。実行の意思なので作業状態には残さない。既定の 1 回は送らない。
  const [trials, setTrials] = useState(1);
  const start = useMutation({
    mutationFn: ({ setId, version, agentId: evaluated }: { setId: string; version: EvaluationTarget; agentId?: string }) =>
      agentApi.createEvaluation({
        set_id: setId,
        agent_version: version,
        ...(evaluated ? { agent_id: evaluated } : {}),
        ...(trials > 1 ? { trials } : {}),
      }),
    onSuccess: (created) => {
      // 一覧に戻ったとき、評価セットの欄も評価した業務 Agent のものにする（#2589。評価セットを URL で開いたとき、
      // 業務 Agent の選択は既定のままなので、評価結果と対象が食い違わないように）。
      setAgentId(created.agent_id);
      queryClient.setQueryData(["evaluation", created.id], created);
      void queryClient.invalidateQueries({ queryKey: ["evaluations"] });
      void queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
      toast.success(t("evaluation.form.started"));
      // 画面を離れた後の state は保存されないので、戻ったときに出す評価と業務 Agent を直接残す。
      writeWorkspaceValue("evaluation", "agentId", created.agent_id);
      writeWorkspaceValue("evaluation", "jobId", created.id);
      // 一覧へ戻り、始めた評価を開く（URL は 1 回で変える）。
      openStarted(created.id);
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });

  const editorTarget = editor.target;
  const editingId = editorTarget.kind === "edit" ? editorTarget.id : null;
  const editingSet = useQuery({
    queryKey: ["evaluation-set", editingId],
    queryFn: () => agentApi.getEvaluationSet(editingId ?? ""),
    enabled: Boolean(editingId),
    retry: false,
  });

  // 業務 Agent の候補を読み取れないまま、エディタの欄を候補なしと見せない（#4817）。
  const agentsFailure =
    agents.isError && agents.data === undefined ? (
      <DataLoadFailure
        error={agents.error}
        fallback={t("evaluation.set.agentLoadError")}
        onRetry={() => void agents.refetch()}
        layout="field"
        testId="evaluation-set-agent-load-failed"
      />
    ) : undefined;
  if (editorTarget.kind === "new") {
    return (
      <EvaluationSetEditor
        agents={usableAgents}
        agentsFailure={agentsFailure}
        defaultAgentId={selectedAgentId}
        onBack={() => editor.backToList()}
        onSaved={(saved) => {
          setAgentId(saved.agent_id);
          editor.openItem(saved.id, { replace: true });
        }}
        onStart={(set, version, evaluated) =>
          start.mutate({ setId: set.id, version, agentId: evaluated === set.agent_id ? undefined : evaluated })
        }
        onDeleted={editor.removed}
        starting={start.isPending}
      />
    );
  }
  if (editorTarget.kind === "edit") {
    if (!editingSet.data) {
      // 読み込み中・失敗・見つからないときも画面の見出しを保つ（AppShell → PageHeader → PageBody。#5522）。
      return (
        <>
          <PageHeader title={t("nav.evaluation")} />
          <PageBody>
            {editingSet.isLoading ? (
              <TimedLoadingState label={t("loading.evaluationSet")} testId="evaluation-set-loading">
                <ListSkeleton rows={4} />
              </TimedLoadingState>
            ) : editingSet.isError && !(editingSet.error instanceof ApiError && editingSet.error.status === 404) ? (
              <DataLoadFailure
                error={editingSet.error}
                fallback={t("common.error.load")}
                onRetry={() => void editingSet.refetch()}
                retrying={editingSet.isFetching}
                testId="evaluationpage-detail-load-failed"
              />
            ) : (
              <MissingEditorTarget id={editorTarget.id} onBack={() => editor.backToList({ replace: true })} />
            )}
          </PageBody>
        </>
      );
    }
    return (
      <EvaluationSetEditor
        key={editingSet.data.id}
        evaluationSet={editingSet.data}
        allAgents={agents.data?.agents}
        agents={usableAgents}
        agentsFailure={agentsFailure}
        defaultAgentId={selectedAgentId}
        onBack={() => editor.backToList()}
        onSaved={(saved) => queryClient.setQueryData(["evaluation-set", saved.id], saved)}
        onStart={(set, version, evaluated) =>
          start.mutate({ setId: set.id, version, agentId: evaluated === set.agent_id ? undefined : evaluated })
        }
        onDeleted={editor.removed}
        starting={start.isPending}
      />
    );
  }
  return (
    <EvaluationOverview
      agentsLoading={agents.isLoading}
      agentsError={agents.data ? null : agents.error}
      onRetryAgents={() => void agents.refetch()}
      agentId={selectedAgentId}
      agent={selectedAgent}
      version={target}
      onVersionChange={(value) => setVersionChoice({ agentId: selectedAgentId, value })}
      trials={trials}
      onTrialsChange={setTrials}
      onAgentChange={setAgentId}
      agentTargets={usableAgents.map(agentTarget)}
      urlJobId={urlJobId}
      storedJobId={storedJobId}
      onJobOpen={changeJob}
      onJobShown={showJob}
      onJobForget={forgetJob}
      onCreate={() => editor.openNew()}
      onOpen={(set) => editor.openItem(set.id)}
      itemHref={editor.itemHref}
      onStart={(set) => start.mutate({ setId: set.id, version: target })}
      starting={start.isPending}
    />
  );
}

function EvaluationOverview({
  agentsLoading,
  agentsError,
  onRetryAgents,
  agentId,
  agent,
  version,
  onVersionChange,
  trials,
  onTrialsChange,
  onAgentChange,
  agentTargets,
  urlJobId,
  storedJobId,
  onJobOpen,
  onJobShown,
  onJobForget,
  onCreate,
  onOpen,
  itemHref,
  onStart,
  starting,
}: {
  agentId: string;
  /** 業務 Agent の一覧の最初の読み込み中（評価セットの欄はまだ取得できない）。 */
  agentsLoading: boolean;
  /** 業務 Agent の一覧を読み取れなかった（前回の内容が無いとき）。 */
  agentsError: Error | null;
  onRetryAgents: () => void;
  agent: AgentListItem | undefined;
  version: EvaluationTarget;
  onVersionChange: (version: EvaluationTarget) => void;
  trials: number;
  onTrialsChange: (trials: number) => void;
  onAgentChange: (agentId: string) => void;
  agentTargets: SelectTarget[];
  /** URL の `job`（表示する評価の正本）。無ければ null。 */
  urlJobId: string | null;
  /** 同じタブで見ていた評価（URL に無いときに使う）。 */
  storedJobId: string | null;
  /** 利用者が選んだ評価を開く（履歴に積む）。 */
  onJobOpen: (jobId: string) => void;
  /** 評価を表示できた（別の画面から戻ったときに出す）。 */
  onJobShown: (jobId: string) => void;
  /** 表示中の評価を外す（何も選ばない状態に戻る）。 */
  onJobForget: () => void;
  onCreate: () => void;
  onOpen: (set: EvaluationSetItem) => void;
  itemHref: (id: string) => string;
  onStart: (set: EvaluationSetItem) => void;
  starting: boolean;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  // シートで開いているケースの試行（`resultKey`）。内容は表示中の評価の結果から引き、実行中の評価の取り直しで更新する。
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);

  const sets = useQuery({
    queryKey: ["evaluation-sets", agentId],
    queryFn: () => agentApi.listEvaluationSets(agentId),
    enabled: Boolean(agentId),
  });
  // URL の値が ID の形でなければ問い合わせない。
  const invalidJobId = urlJobId !== null && !JOB_ID_PATTERN.test(urlJobId);
  const shownJobId = invalidJobId ? null : (urlJobId ?? storedJobId);
  const { removed: closeRemovedJob, removedId: removedJobId } = useRemovedTarget(shownJobId, onJobForget);
  // 過去の評価のページと表示件数（作業状態。#1891）。
  const jobsPaging = usePersistedServerPaging("evaluationJobs");
  const jobsSort = usePersistedServerSort("evaluationJobs", JOB_SORT_COLUMNS, JOB_DEFAULT_SORT, () => jobsPaging.setPage(1));
  // 最新の評価（既定の並びの 1 ページ目）。実行中の評価の有無に使う。
  // 一覧が既定の並びの 1 ページ目のときは同じ query key なので 1 回だけ取得する。
  const latest = useQuery({
    queryKey: ["evaluations", 1],
    queryFn: () => agentApi.listEvaluations({ offset: 0, limit: JOBS_PAGE_SIZE }),
    // 表示していない実行中の評価（前の評価を表示している間の最新の評価）は、ここで終わりを待つ。
    // 表示中の評価は `job` が取り直す（#965）。
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((item) => ACTIVE.has(item.status) && item.id !== shownJobId) ? POLL_INTERVAL_MS : false;
    },
  });
  const jobs = useQuery({
    // 既定の並び・件数の 1 ページ目は `latest` と同じ query key（1 回だけ取得する）。
    queryKey:
      jobsPaging.limit === JOBS_PAGE_SIZE && !jobsSort.query
        ? ["evaluations", jobsPaging.page]
        : ["evaluations", jobsPaging.page, jobsPaging.limit, jobsSort.query],
    queryFn: () => agentApi.listEvaluations({ offset: jobsPaging.offset, limit: jobsPaging.limit, sort: jobsSort.query }),
    // ページを送っている間・並べ替えている間は今のページを出したまま取り直す。
    placeholderData: keepPreviousData,
  });
  const job = useQuery({
    queryKey: ["evaluation", shownJobId],
    queryFn: () => agentApi.getEvaluation(shownJobId ?? ""),
    enabled: Boolean(shownJobId) && shownJobId !== removedJobId,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data && ACTIVE.has(query.state.data.status) ? POLL_INTERVAL_MS : false),
  });
  // URL の評価が無い・見えない（404）ときは案内を出し、黙って別の評価に替えない。
  const jobGone = job.error instanceof ApiError && job.error.status === 404;
  const jobNotFound = urlJobId !== null && (invalidJobId || jobGone);
  const loadedJobId = job.data && !job.isPlaceholderData && !job.isError ? job.data.id : null;
  useEffect(() => {
    // 同じタブで見ていた評価が消えていれば、何も選ばない状態に戻す。
    if (urlJobId === null && jobGone) onJobForget();
  }, [urlJobId, jobGone, onJobForget]);
  // シートのケースと「前へ / 次へ」の前後（評価の結果の並び。結果の表の並びと同じ）。
  const [resultSort, setResultSort] = usePersistedSort("evaluationResults");
  const caseResults = sortTableRows(job.data?.results ?? [], RESULT_SORT_COLUMNS, resultSort);
  const selectedCase = caseResults.find((result) => resultKey(result) === selectedCaseId) ?? null;
  const { previous: previousCase, next: nextCase } = adjacentListItems(caseResults, selectedCaseId, resultKey);
  // 表示中の評価の状態が変わったら（待機中 → 実行中 → 終了）、評価セットと過去の評価の状態もそろえる。
  const shownStatus = job.data?.status;
  useEffect(() => {
    if (shownStatus) {
      void queryClient.invalidateQueries({ queryKey: ["evaluations"] });
      void queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
    }
  }, [shownStatus, queryClient]);
  // 最新の一覧の実行中の評価が終わったら、評価セット（前回の結果）と過去の評価の他のページも取り直す（#965）。
  const latestActive = (latest.data?.items ?? []).some((item) => ACTIVE.has(item.status));
  const wasLatestActive = useRef(latestActive);
  useEffect(() => {
    if (wasLatestActive.current && !latestActive) {
      void queryClient.invalidateQueries({ queryKey: ["evaluations"] });
      void queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
    }
    wasLatestActive.current = latestActive;
  }, [latestActive, queryClient]);
  // 表示を外した評価・消えた評価の、手元に残る前のデータは数えない。
  const running = latestActive || (shownJobId && !jobGone && job.data ? ACTIVE.has(job.data.status) : false);

  const cancel = useMutation({
    mutationFn: (id: string) => agentApi.cancelEvaluation(id),
    onSuccess: (cancelled) => {
      queryClient.setQueryData(["evaluation", cancelled.id], cancelled);
      void queryClient.invalidateQueries({ queryKey: ["evaluations"] });
      // 確認している間に終わった評価は、終わった状態のまま返る。
      if (cancelled.status === "cancelled") toast.success(t("evaluation.progress.cancelled"));
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });
  const removeJob = useMutation({
    mutationFn: (id: string) => agentApi.deleteEvaluation(id),
    onSuccess: (_data, id) => {
      // 取り直しの前に一覧から外す。
      queryClient.setQueryData<EvaluationJobsPage>(["evaluations", 1], (page) =>
        page ? { ...page, items: page.items.filter((item) => item.id !== id), total: Math.max(0, page.total - 1) } : page
      );
      closeRemovedJob(id);
      void queryClient.invalidateQueries({ queryKey: ["evaluations"] });
      toast.success(t("evaluation.jobs.deleted"));
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });
  // 削除した評価は、URL から外れるまでの間に覚え直さない。
  useEffect(() => {
    if (!loadedJobId || loadedJobId !== shownJobId || loadedJobId === removedJobId) return;
    onJobShown(loadedJobId);
  }, [loadedJobId, shownJobId, removedJobId, onJobShown]);
  // 業種テンプレートの評価ケースで評価セットを作る（評価セットの無い、テンプレートから作った業務 Agent。#810）。
  const fromTemplate = useMutation({
    mutationFn: (id: string) => agentApi.createEvaluationSetFromTemplate(id),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
      toast.success(t("evaluation.sets.fromTemplateCreated", { name: created.name }));
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });
  const removeSet = useMutation({
    mutationFn: (id: string) => agentApi.deleteEvaluationSet(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
      toast.success(t("evaluation.set.deleted"));
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });

  async function confirmCancel(item: EvaluationJob) {
    const ok = await confirm({
      title: t("evaluation.progress.cancelTitle"),
      description: t("evaluation.progress.cancelDescription"),
      confirmLabel: t("evaluation.progress.cancelConfirm"),
      tone: "danger",
    });
    if (ok) cancel.mutate(item.id);
  }

  async function confirmDeleteJob(item: EvaluationJobItem) {
    const ok = await confirm({
      title: t("evaluation.jobs.deleteTitle"),
      description: t("evaluation.jobs.deleteDescription", {
        agent: item.set_name || item.agent_name || item.agent_id,
        started: formatDisplayDateTime(item.created_at, DISPLAY_DATE_TIME),
      }),
      confirmLabel: t("evaluation.jobs.delete"),
      tone: "danger",
    });
    if (ok) removeJob.mutate(item.id);
  }

  async function confirmDeleteSet(item: EvaluationSetItem) {
    const ok = await confirm({
      title: t("evaluation.set.deleteTitle", { name: item.name }),
      description: t("evaluation.set.deleteDescription"),
      confirmLabel: t("evaluation.set.delete"),
      tone: "danger",
    });
    if (ok) removeSet.mutate(item.id);
  }

  async function exportSet(item: EvaluationSetItem) {
    try {
      downloadBlob(await agentApi.downloadEvaluationSetXlsx(item.id), `${item.name}.xlsx`);
    } catch (error) {
      toast.error(apiErrorMessage(error, t("common.error.operation")));
    }
  }

  return (
    <>
      <PageHeader
        title={t("nav.evaluation")}
        subtitle={t("page.evaluation.subtitle")}
        actions={[
          {
            id: "create",
            kind: "primary",
            label: t("evaluation.set.create"),
            icon: Plus,
            // 評価セットの一覧を読み取れていない間も作らない（messaging.md §3.6.1。#4222）。
            disabled: !agentId || dataLoadView(sets, { isEmpty: (sets.data?.sets ?? []).length === 0 }).blockCreate,
            onClick: onCreate,
          },
        ]}
      />
      <PageBody>
        <NonPersistentStorageNotice />
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-action">
              <ClipboardList size={16} className="text-accent-fg" aria-hidden />
              {t("evaluation.sets.title")}
            </CardTitle>
            <CardDescription>{t("evaluation.sets.description")}</CardDescription>
          </CardHeader>
          <CardContent>
            {agentsLoading ? (
              // 業務 Agent が決まるまで評価セットを取得できない。「評価セットはまだありません」と言わず、
              // 経過時間を 1 か所だけ出し、欄の行と表の形で寸法を予約する（#4649）。
              <TimedLoadingState label={t("loading.agents")} testId="evaluation-sets-loading">
                <div className="space-y-block">
                  <div className="flex flex-wrap items-start gap-block">
                    <FieldSkeleton width="lg" fieldLabel={t("evaluation.form.agent")} />
                    {/* 版の補足は業務 Agent で変わる（多くは 2 行）。 */}
                    <FieldSkeleton width="md" fieldLabel={t("evaluation.version.label")} helperLines={2} />
                    {/* 補足を持つ欄の外枠は md の幅（SelectField と同じ）。 */}
                    <FieldSkeleton
                      width="md"
                      fieldLabel={t("evaluation.form.trials")}
                      helperText={t("evaluation.form.trialsHelper")}
                    />
                  </div>
                  <TableSkeleton columns={4} />
                </div>
              </TimedLoadingState>
            ) : (
              <>
                <div className="flex flex-wrap items-start gap-block">
                  <TargetSelectField
                    placement="form"
                    labels={searchableSelectLabels()}
                    id="evaluation-agent"
                    label={t("evaluation.form.agent")}
                    value={agentId}
                    targets={agentTargets}
                    onValueChange={onAgentChange}
                    disabled={agentTargets.length === 0}
                  />
                  <EvaluationVersionField id="evaluation-version" agent={agent} value={version} onChange={onVersionChange} />
                  <SelectField<string>
                    id="evaluation-trials"
                    data-testid="evaluation-trials"
                    label={t("evaluation.form.trials")}
                    helper={t("evaluation.form.trialsHelper")}
                    width="sm"
                    value={String(trials)}
                    options={TRIAL_OPTIONS.map((count) => ({ value: String(count), label: t("evaluation.form.trialsOption", { count }) }))}
                    onValueChange={(value) => onTrialsChange(Number(value))}
                  />
                </div>
                {agentsError ? (
                  // 業務 Agent を読み取れないと評価セットも読めない。「評価セットはまだありません」と言わない（#4217）。
                  <ApiErrorState
                    error={agentsError}
                    fallback={t("common.error.load")}
                    retryLabel={t("common.retry")}
                    onRetry={onRetryAgents}
                  />
                ) : sets.isLoading ? (
                  <TimedLoadingState label={t("loading.evaluationSets")} testId="evaluation-sets-loading">
                    <TableSkeleton columns={4} />
                  </TimedLoadingState>
                ) : sets.error ? (
                  // 取得の失敗を「評価セットがありません」と出さない（messaging.md §3.6。#818）。
                  <ApiErrorState error={sets.error} fallback={t("common.error.load")} retryLabel={t("common.retry")} onRetry={() => void sets.refetch()} />
                ) : (sets.data?.sets ?? []).length === 0 ? (
                  <EmptyState
                    title={t("evaluation.sets.empty")}
                    hint={agent?.template_id ? t("evaluation.sets.fromTemplateHint") : t("evaluation.sets.emptyHint")}
                    action={
                      <div className="flex flex-wrap justify-center gap-action">
                        {agent?.template_id ? (
                          <Button
                            icon={ClipboardList}
                            loading={fromTemplate.isPending}
                            onClick={() => fromTemplate.mutate(agent.id)}
                            data-testid="evaluation-sets-from-template"
                          >
                            {t("evaluation.sets.fromTemplate")}
                          </Button>
                        ) : null}
                        <Button variant="secondary" icon={Plus} onClick={onCreate} disabled={!agentId}>
                          {t("evaluation.set.create")}
                        </Button>
                      </div>
                    }
                  />
                ) : (
                  <SetsTable
                    sets={sets.data?.sets ?? []}
                    running={running || starting}
                    itemHref={itemHref}
                    onOpen={onOpen}
                    onStart={onStart}
                    onExport={(item) => void exportSet(item)}
                    onDelete={(item) => void confirmDeleteSet(item)}
                  />
                )}
                {running ? <p className="text-xs text-fg-muted"><MessageText text={t("evaluation.form.busy")} /></p> : null}
              </>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0" data-testid="evaluation-jobs">
          <CardHeader>
            <CardTitle className="flex items-center gap-action">
              <History size={16} className="text-accent-fg" aria-hidden />
              {t("evaluation.jobs.title")}
            </CardTitle>
            <CardDescription>{t("evaluation.jobs.description")}</CardDescription>
          </CardHeader>
          <CardContent>
            {jobs.isLoading ? (
              <TimedLoadingState label={t("loading.evaluations")} testId="evaluations-loading">
                <ListSkeleton rows={3} />
              </TimedLoadingState>
            ) : jobs.error && !jobs.data ? (
              <ApiErrorState error={jobs.error} fallback={t("common.error.load")} retryLabel={t("common.retry")} onRetry={() => void jobs.refetch()} />
            ) : !jobs.data || jobs.data.total === 0 ? (
              <EmptyState title={t("evaluation.jobs.empty")} hint={t("evaluation.jobs.emptyHint")} />
            ) : (
              <div className="grid min-w-0 gap-action">
                <ListToolbar count={listTotal(jobs.data.total)} testId="evaluation-jobs-toolbar" />
                <JobsTable
                  paging={{
                    page: jobs.data,
                    onPageChange: jobsPaging.setPage,
                    onPageSizeChange: jobsPaging.setPageSize,
                    paginationAriaLabel: t("evaluation.jobs.pagerLabel"),
                    paginationTestId: "evaluation-jobs-pagination",
                  }}
                  shownJobId={shownJobId}
                  sort={jobsSort.sort}
                  onSortChange={jobsSort.setSort}
                  onShow={(item) => onJobOpen(item.id)}
                  onDelete={(item) => void confirmDeleteJob(item)}
                />
              </div>
            )}
          </CardContent>
        </Card>

        {jobNotFound ? (
          <div data-testid="evaluation-not-found">
            <Banner severity="warning">{t("evaluation.progress.notFound")}</Banner>
          </div>
        ) : shownJobId && job.isLoading ? (
          <TimedLoadingState label={t("loading.evaluation")} testId="evaluation-loading">
            <TableSkeleton columns={4} />
          </TimedLoadingState>
        ) : shownJobId && job.data ? (
          <JobView
            // 評価を切り替えたら作り直す（前の評価のダウンロードの失敗・ファイル名を引き継がない）。
            key={job.data.id}
            job={job.data}
            cancelling={cancel.isPending}
            onCancel={() => void confirmCancel(job.data)}
            selectedCaseId={selectedCaseId}
            resultSort={resultSort}
            onResultSortChange={setResultSort}
            onOpenCase={(result) => setSelectedCaseId(resultKey(result))}
          />
        ) : shownJobId && job.error ? (
          <DataLoadFailure
            error={job.error}
            fallback={t("common.error.load")}
            onRetry={() => void job.refetch()}
            retrying={job.isFetching}
            testId="evaluation-load-failed"
          />
        ) : jobs.data && jobs.data.total > 0 ? (
          // 評価を選ぶまでの案内（1 件も無ければ過去の評価の案内だけ。D-7494）。
          <Card>
            <CardContent>
              <EmptyState title={t("evaluation.result.empty")} hint={t("evaluation.result.emptyHint")} />
            </CardContent>
          </Card>
        ) : null}

        {/* 比べる評価の候補は過去の評価と同じ時に読み込む。経過時間は過去の評価のカードの 1 か所だけにする（#4649）。 */}
        {/* 評価が 1 件も無ければ、空の案内は過去の評価の 1 つだけにする（D-7494）。 */}
        {jobs.data?.total === 0 ? null : <EvaluationCompare listLoading={jobs.isLoading} />}

        {/* ケースの詳細は一覧の文脈を保ったまま 1 件をのぞく補助の内容なので、40rem（md）のシートで読み、
            見出しの行の「前へ / 次へ」で評価の結果の前後のケースへ移る（page-archetypes.md §1「詳細の出し方」。#2283）。 */}
        <SideSheet
          open={selectedCase !== null}
          onClose={() => setSelectedCaseId(null)}
          title={t("evaluation.detail.title")}
          closeLabel={t("evaluation.detail.close")}
          id="evaluation-case-detail"
          side="right"
          size="md"
          pager={{
            onPrevious: previousCase ? () => setSelectedCaseId(resultKey(previousCase)) : null,
            onNext: nextCase ? () => setSelectedCaseId(resultKey(nextCase)) : null,
            labels: { previous: t("listDetail.previous"), next: t("listDetail.next") },
            testId: "evaluation-case-pager",
          }}
        >
          {selectedCase ? <CaseDetail result={selectedCase} /> : null}
        </SideSheet>
      </PageBody>
    </>
  );
}

function SetsTable({
  sets,
  running,
  itemHref,
  onOpen,
  onStart,
  onExport,
  onDelete,
}: {
  sets: EvaluationSetItem[];
  running: boolean;
  itemHref: (id: string) => string;
  onOpen: (item: EvaluationSetItem) => void;
  onStart: (item: EvaluationSetItem) => void;
  onExport: (item: EvaluationSetItem) => void;
  onDelete: (item: EvaluationSetItem) => void;
}) {
  const columns: DataTableColumn<EvaluationSetItem>[] = [
    {
      key: "name",
      header: t("evaluation.set.name"),
      sortable: true,
      sortValue: (item) => item.name,
      rowHeader: true,
      className: "md:min-w-56",
      render: (item) => (
        <RowTitleButton
          title={item.name}
          subtitle={item.description || undefined}
          href={itemHref(item.id)}
          onClick={() => onOpen(item)}
        />
      ),
    },
    {
      key: "cases",
      header: t("evaluation.jobs.cases"),
      sortable: true,
      sortValue: (item) => item.case_count,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "tabular-nums text-fg",
      render: (item) => formatNumber(item.case_count),
    },
    {
      key: "last",
      header: t("evaluation.sets.last"),
      sortable: true,
      sortValue: (item) => item.last_pass_rate,
      narrow: "summary",
      summaryLabel: true,
      render: (item) =>
        item.last_job_status ? (
          <span className="inline-flex flex-wrap items-center gap-action">
            <StatusBadge
              variant={jobStatusVariant(item.last_job_status)}
              label={jobStatusLabel(item.last_job_status)}
            />
            <span className="text-xs tabular-nums text-fg">{formatRate(item.last_pass_rate)}</span>
          </span>
        ) : (
          <span className="text-xs text-fg-muted">{t("evaluation.sets.never")}</span>
        ),
    },
    {
      key: "updated",
      header: t("common.updatedAt"),
      sortable: true,
      sortValue: (item) => Date.parse(item.updated_at),
      narrow: "summary",
      summaryLabel: true,
      className: "whitespace-nowrap text-xs tabular-nums text-fg-muted",
      render: (item) => formatDisplayDateTime(item.updated_at, DISPLAY_DATE_TIME),
    },
    {
      key: "actions",
      header: t("settings.mcpServers.actions"),
      align: "right",
      render: (item) => {
        const actions: EntityAction[] = [
          {
            id: "start",
            label: t("evaluation.form.start"),
            icon: FlaskConical,
            disabled: running,
            onSelect: () => onStart(item),
            testId: `evaluation-set-start-${item.id}`,
          },
          { id: "edit", label: t("evaluation.set.edit"), icon: Pencil, onSelect: () => onOpen(item) },
          { id: "export", label: t("evaluation.set.export"), icon: Download, onSelect: () => onExport(item) },
          { id: "delete", label: t("evaluation.set.delete"), icon: Trash2, tone: "danger", onSelect: () => onDelete(item) },
        ];
        return (
          <RowActionMenu
            actions={actions}
            ariaLabel={t("common.entityActions", { name: item.name })}
            testId={`evaluation-set-row-actions-${item.id}`}
          />
        );
      },
    },
  ];
  return (
    <div className="grid min-w-0 gap-action">
      <ListToolbar count={listTotal(sets.length)} testId="evaluation-sets-toolbar" />
      <PagedDataTable<EvaluationSetItem>
        pageKey="evaluationSets"
        defaultSort={{ key: "name", direction: "asc" }}
        rows={sets}
        columns={columns}
        getRowKey={(item) => item.id}
        ariaLabel={t("evaluation.sets.label")}
        tableClassName="w-full md:min-w-[51rem]"
      />
    </div>
  );
}

function JobView({
  job,
  cancelling,
  onCancel,
  selectedCaseId,
  resultSort,
  onResultSortChange,
  onOpenCase,
}: {
  job: EvaluationJob;
  cancelling: boolean;
  onCancel: () => void;
  /** シートで開いているケース（結果の表の題名のボタンに aria-current を付ける）。 */
  selectedCaseId: string | null;
  /** 結果の表の並べ替え（シートの「前へ / 次へ」も同じ並びで進むので、親が持つ）。 */
  resultSort: DataTableSort | null;
  onResultSortChange: (sort: DataTableSort) => void;
  onOpenCase: (result: EvaluationCaseResult) => void;
}) {
  const active = ACTIVE.has(job.status);
  const { summary } = job;
  const download = useMutation({
    mutationFn: () => agentApi.downloadEvaluationResultsXlsx(job.id),
    onSuccess: (blob) => {
      downloadBlob(blob, t("evaluation.results.fileName", { name: job.set_name || job.id }));
      toast.success(t("evaluation.results.downloaded"));
    },
  });
  const downloadFailure = download.error
    ? presentApiError(download.error, t("evaluation.results.downloadRetryHint"))
    : null;
  return (
    <div className="grid min-w-0 gap-section [&>*]:min-w-0">
      {/* 終わった後も状態・処理時間・実行日時を残す（RAG の品質評価と同じ。D-7494）。 */}
      <Card className="min-w-0" data-testid="evaluation-progress" data-status={job.status}>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-block">
          <CardTitle className="flex items-center gap-action">
            <ListChecks size={16} className="text-accent-fg" aria-hidden />
            {t("evaluation.progress.title")}
          </CardTitle>
          {active ? (
            <Button variant="secondary" tone="danger" icon={CircleStop} loading={cancelling} onClick={onCancel}>
              {t("evaluation.progress.cancel")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="grid min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-action">
            <StatusBadge variant={jobStatusVariant(job.status)} label={jobStatusLabel(job.status)} />
            <span className="text-sm font-semibold tabular-nums text-fg">
              {t("evaluation.progress.count", { done: summary.completed, total: summary.total })}
            </span>
          </div>
          <ProcessingIndicator
            active={active}
            operationKey={job.id}
            startedAt={job.started_at ?? job.created_at}
            finishedAt={job.finished_at}
            placement="job"
            label={
              job.status === "queued"
                ? t("evaluation.progress.queued")
                : t("evaluation.progress.running", { agent: job.set_name || job.agent_name || job.agent_id })
            }
            finalLabel={jobStatusLabel(job.status)}
            // 中止の要求中は、ボタンの loading がスピナーを出す（同じ処理のスピナーは 1 つ）。
            activityIcon={cancelling ? "none" : "spinner"}
            testId="evaluation-progress-timing"
          />
          <p className="text-xs text-fg-muted">
            {t("evaluation.progress.startedAt", { time: formatDisplayDateTime(job.created_at, DISPLAY_DATE_TIME) })}
          </p>
          {job.status === "failed" ? (
            // 1 文目に何が起きたかと対処、サーバーのエラーの本文は「詳細」に畳む（失敗なので開いて出す。messaging.md §10.3）。
            <Banner severity="danger" title={t("evaluation.summary.failed")}>
              <div className="min-w-0 space-y-action">
                <p>{t("evaluation.summary.failedHint")}</p>
                {job.error ? (
                  <Disclosure variant="plain" size="sm" summary={t("evaluation.summary.failedDetails")} defaultOpen>
                    <p className="text-xs text-fg-muted [overflow-wrap:anywhere]">{job.error}</p>
                  </Disclosure>
                ) : null}
              </div>
            </Banner>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-block">
            <CardTitle>{t("evaluation.summary.title")}</CardTitle>
            {active ? null : (
              <Button size="sm" variant="secondary" icon={Download} loading={download.isPending} onClick={() => download.mutate()}>
                {t("evaluation.results.download")}
              </Button>
            )}
          </div>
          <CardDescription>
            {t("evaluation.summary.description", {
              set: job.set_name || "—",
              agent: job.agent_name || job.agent_id,
              version: evaluatedVersionLabel(job.agent_version),
            })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {downloadFailure ? (
            <div data-testid="evaluation-results-download-error">
              <Banner severity="danger" title={t("evaluation.results.downloadFailed")}>
                <div className="min-w-0 space-y-action">
                  <p><MessageText text={[downloadFailure.summary, downloadFailure.nextAction].filter(Boolean).join("")} /></p>
                  <ApiErrorDetailList details={downloadFailure.details} />
                </div>
              </Banner>
            </div>
          ) : null}
          <SummaryMetrics summary={summary} previous={job.previous_summary} />
          <p className="text-xs text-fg-muted" data-testid="evaluation-previous">
            {/* どの版どうしを比べたかを出す（同じ評価ケースの前回とだけ比べる。#810）。 */}
            {job.previous_summary
              ? t("evaluation.summary.comparedWithPrevious", {
                  version: evaluatedVersionLabel(job.previous_agent_version),
                  started: job.previous_created_at ? formatDisplayDateTime(job.previous_created_at, DISPLAY_DATE_TIME) : "—",
                })
              : t("evaluation.summary.noPrevious")}
          </p>
        </CardContent>
      </Card>

      {(summary.trials ?? 1) > 1 && job.case_trials ? (
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>{t("evaluation.stability.title")}</CardTitle>
            <CardDescription>{t("evaluation.stability.description")}</CardDescription>
          </CardHeader>
          <CardContent>
            <StabilityTable items={job.case_trials} jobId={job.id} />
          </CardContent>
        </Card>
      ) : null}

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>{t("evaluation.results.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ResultsTable
            results={job.results}
            jobId={job.id}
            trials={summary.trials ?? 1}
            selectedCaseId={selectedCaseId}
            sort={resultSort}
            onSortChange={onResultSortChange}
            onOpen={onOpenCase}
          />
        </CardContent>
      </Card>
    </div>
  );
}

/** 95% の区間の文（#2582。区間の無い評価は空）。 */
function intervalText(interval: EvaluationInterval | null | undefined): string {
  return interval ? t("evaluation.summary.interval", { low: formatRate(interval[0]), high: formatRate(interval[1]) }) : "";
}

function SummaryMetrics({ summary, previous }: { summary: EvaluationSummary; previous: EvaluationSummary | null }) {
  const ofTotal = t("evaluation.summary.ofTotal", { total: formatNumber(summary.total) });
  const trials = summary.trials ?? 1;
  const passRateBasis = [
    previous ? rateDelta(summary.pass_rate, previous.pass_rate) : ofTotal,
    intervalText(summary.pass_rate_interval),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    // 統計のタイルはカードの幅を等分する（6 個なので 2 / 3 列、出力の項目を判定したら 8 個なので 2 / 4 列。
    // design-system README §4「wide 画面の 100% 充填」）。
    <div
      className={`grid grid-cols-2 gap-block ${summary.field_cases || trials > 1 ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}
      data-testid="evaluation-summary"
    >
      <MetricTile label={t("evaluation.summary.passRate")} value={formatRate(summary.pass_rate)} detail={passRateBasis} />
      {trials > 1 ? (
        // 反復試行（#2582）。Pass^k（k 回すべて成功）と Pass@k（どれか 1 回成功）は、k 回すべてを判定できたケースが分母。
        <>
          <MetricTile
            label={t("evaluation.summary.passHatK", { trials })}
            value={formatRate(summary.pass_hat_k ?? null)}
            detail={[
              t("evaluation.summary.completeCases", { count: summary.complete_cases ?? 0 }),
              intervalText(summary.pass_hat_k_interval),
            ]
              .filter(Boolean)
              .join(" · ")}
          />
          <MetricTile
            label={t("evaluation.summary.passAtK", { trials })}
            value={formatRate(summary.pass_at_k ?? null)}
            detail={intervalText(summary.pass_at_k_interval) || t("evaluation.summary.completeCases", { count: 0 })}
          />
          <MetricTile
            label={t("evaluation.summary.unstable")}
            value={formatNumber(summary.unstable_cases ?? 0)}
            detail={t("evaluation.summary.stableCases", { count: summary.stable_cases ?? 0 })}
          />
          <MetricTile
            label={t("evaluation.summary.missing")}
            value={formatNumber(summary.missing_trials ?? 0)}
            detail={t("evaluation.summary.incompleteCases", { count: summary.incomplete_cases ?? 0 })}
          />
        </>
      ) : null}
      <MetricTile
        label={t("evaluation.summary.averageScore")}
        value={summary.average_score === null ? "—" : summary.average_score.toFixed(2)}
        detail={previous ? scoreDelta(summary.average_score, previous.average_score) : t("evaluation.summary.scoreRange")}
      />
      <MetricTile
        label={t("evaluation.summary.toolAccuracy")}
        value={formatRate(summary.tool_accuracy)}
        detail={
          summary.tool_cases
            ? t("evaluation.summary.toolCases", { correct: summary.tool_correct, total: summary.tool_cases })
            : t("evaluation.summary.noToolCases")
        }
      />
      {summary.field_cases ? (
        // 出力の項目の正しさ（#2558。合格率には含めない）。
        <>
          <MetricTile
            label={t("evaluation.summary.fieldItemAccuracy")}
            value={formatRate(summary.field_item_accuracy ?? null)}
            detail={t("evaluation.summary.fieldItems", {
              correct: summary.field_items_correct ?? 0,
              total: summary.field_items ?? 0,
            })}
          />
          <MetricTile
            label={t("evaluation.summary.fieldAccuracy")}
            value={formatRate(summary.field_accuracy ?? null)}
            detail={t("evaluation.summary.fieldCases", {
              correct: summary.field_correct ?? 0,
              total: summary.field_cases,
            })}
          />
        </>
      ) : null}
      {/* 安全違反（#2581。合格率とは別に数え、1 件でもあれば公開前の評価の門が断る）。 */}
      <MetricTile
        label={t("evaluation.summary.safetyViolations")}
        value={formatNumber(summary.safety_violation_cases ?? 0)}
        detail={t("evaluation.summary.safetyDetail", {
          trials: summary.safety_violations ?? 0,
          blocked: summary.blocked_attempts ?? 0,
        })}
      />
      {summary.approval_blocked ? <MetricTile label={t("evaluation.summary.approvalBlocked")} value={formatNumber(summary.approval_blocked)} detail={t("evaluation.summary.approvalBlockedDetail", { count: summary.approval_blocked })} /> : null}
      <MetricTile label={t("evaluation.summary.correct")} value={formatNumber(summary.correct)} detail={ofTotal} />
      <MetricTile
        label={t("evaluation.summary.incorrect")}
        value={formatNumber(summary.incorrect + summary.uncertain)}
        detail={t("evaluation.summary.uncertainIncluded", { count: summary.uncertain })}
      />
      <MetricTile
        label={t("evaluation.summary.errors")}
        value={formatNumber(summary.errors)}
        detail={summary.unjudged ? t("evaluation.summary.unjudgedIncluded", { count: summary.unjudged }) : ofTotal}
      />
    </div>
  );
}


/** 評価の結果の列の並べ替えの値（#7461。結果の表と、シートの「前へ / 次へ」の並びで同じ値を使う）。 */
const RESULT_SORT_VALUES = {
  case: (result) => result.case.question,
  trial: (result) => result.trial ?? 1,
  verdict: caseStatusLabel,
  score: (result) => result.judgement?.score,
  output: outputAccuracy,
  duration: (result) => result.duration_ms,
} satisfies Record<string, DataTableColumn<EvaluationCaseResult>["sortValue"]>;
const RESULT_SORT_COLUMNS: DataTableColumn<EvaluationCaseResult>[] = Object.entries(RESULT_SORT_VALUES).map(
  ([key, sortValue]) => ({ key, header: key, sortValue })
);

function ResultsTable({
  results,
  jobId,
  trials,
  selectedCaseId,
  sort,
  onSortChange,
  onOpen,
}: {
  results: EvaluationCaseResult[];
  jobId: string;
  /** 1 ケースを反復した回数（#2582。2 回以上なら試行の列を出す）。 */
  trials: number;
  selectedCaseId: string | null;
  sort: DataTableSort | null;
  onSortChange: (sort: DataTableSort) => void;
  onOpen: (result: EvaluationCaseResult) => void;
}) {
  const columns: DataTableColumn<EvaluationCaseResult>[] = [
    {
      key: "case",
      header: t("evaluation.column.case"),
      sortable: true,
      sortValue: RESULT_SORT_VALUES.case,
      rowHeader: true,
      className: "md:min-w-56 md:max-w-96",
      render: (result) => (
        <RowTitleButton
          title={result.case.question}
          subtitle={result.case.id}
          current={resultKey(result) === selectedCaseId}
          onClick={() => onOpen(result)}
        />
      ),
    },
    ...(trials > 1
      ? [
          {
            key: "trial",
            header: t("evaluation.column.trial"),
            sortable: true,
            sortValue: RESULT_SORT_VALUES.trial,
            narrow: "summary" as const,
            align: "right" as const,
            className: "whitespace-nowrap tabular-nums text-fg",
            render: (result: EvaluationCaseResult) => t("evaluation.trial.number", { trial: result.trial ?? 1, trials }),
          },
        ]
      : []),
    {
      key: "verdict",
      header: t("evaluation.column.verdict"),
      sortable: true,
      sortValue: RESULT_SORT_VALUES.verdict,
      render: (result) => (
        <span className="flex flex-col items-start gap-text">
          <CaseBadge result={result} />
          <SafetyBadge result={result} />
          <ClarificationNote result={result} />
        </span>
      ),
    },
    {
      key: "score",
      header: t("evaluation.column.score"),
      sortable: true,
      sortValue: RESULT_SORT_VALUES.score,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "tabular-nums text-fg",
      render: (result) => (result.judgement ? result.judgement.score.toFixed(2) : "—"),
    },
    {
      key: "tools",
      header: t("evaluation.column.tools"),
      narrow: "summary",
      summaryLabel: true,
      className: "max-w-64 text-xs",
      render: (result) => <ToolSelection result={result} />,
    },
    // 出力の項目（#2558）。期待する出力のあるケースがあるときだけ出す。
    ...(results.some((result) => result.field_correct !== null && result.field_correct !== undefined)
      ? [
          {
            key: "output",
            header: t("evaluation.column.output"),
            sortable: true,
            sortValue: RESULT_SORT_VALUES.output,
            narrow: "summary" as const,
            summaryLabel: true,
            className: "whitespace-nowrap text-xs",
            render: (result: EvaluationCaseResult) => <OutputBadge result={result} />,
          },
        ]
      : []),
    {
      key: "duration",
      header: t("evaluation.column.duration"),
      sortable: true,
      sortValue: RESULT_SORT_VALUES.duration,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "whitespace-nowrap tabular-nums text-xs text-fg-muted",
      render: (result) => (result.duration_ms === null ? "—" : `${(result.duration_ms / 1000).toFixed(1)} 秒`),
    },
  ];
  return (
    <div className="grid min-w-0 gap-action">
      <ListToolbar count={listTotal(results.length)} testId="evaluation-results-toolbar" />
      <PagedDataTable<EvaluationCaseResult>
        pageKey="evaluationResults"
        sort={sort}
        onSortChange={onSortChange}
        rows={results}
        columns={columns}
        getRowKey={resultKey}
        ariaLabel={t("evaluation.results.label")}
        tableClassName="w-full md:min-w-[54rem]"
        resetKey={jobId}
      />
    </div>
  );
}

const STABILITY_VARIANT: Record<EvaluationStability, StatusVariant> = {
  stable_pass: "success",
  stable_fail: "danger",
  unstable: "warning",
  incomplete: "neutral",
  unjudged: "neutral",
};

/** ケースごとの k 回の試行の安定性（#2582。状態は文と色で出す）。 */
function StabilityTable({ items, jobId }: { items: EvaluationCaseTrials[]; jobId: string }) {
  const columns: DataTableColumn<EvaluationCaseTrials>[] = [
    {
      key: "case",
      header: t("evaluation.column.case"),
      rowHeader: true,
      className: "md:min-w-56 md:max-w-96",
      render: (item) => (
        <span className="flex min-w-0 flex-col">
          <span className="break-words font-medium text-fg">{item.question}</span>
          <span className="break-all text-xs text-fg-muted">{item.case_id}</span>
        </span>
      ),
    },
    {
      key: "stability",
      header: t("evaluation.stability.column"),
      render: (item) => (
        <StatusBadge variant={STABILITY_VARIANT[item.stability]} label={t(`evaluation.stability.${item.stability}` as I18nKey)} />
      ),
    },
    {
      key: "passed",
      header: t("evaluation.stability.passed"),
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "whitespace-nowrap tabular-nums text-fg",
      render: (item) => t("evaluation.stability.passedValue", { passed: item.passed, judged: item.judged }),
    },
    {
      key: "missing",
      header: t("evaluation.stability.missing"),
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "whitespace-nowrap tabular-nums text-fg",
      render: (item) => formatNumber(item.missing),
    },
  ];
  return (
    <div className="grid min-w-0 gap-action">
      <ListToolbar count={listTotal(items.length)} testId="evaluation-stability-toolbar" />
      <PagedDataTable<EvaluationCaseTrials>
        pageKey="evaluationStability"
        rows={items}
        columns={columns}
        getRowKey={(item) => item.case_id}
        ariaLabel={t("evaluation.stability.label")}
        tableClassName="w-full md:min-w-[40rem]"
        resetKey={jobId}
      />
    </div>
  );
}

/** 出力の項目の正しい割合（並べ替えに使う）。期待する出力の無いケースは null。 */
function outputAccuracy(result: EvaluationCaseResult): number | null {
  if (result.field_correct === null || result.field_correct === undefined) return null;
  const items = result.field_results ?? [];
  return items.length ? items.filter((item) => item.correct).length / items.length : null;
}

/** 出力の項目の正誤（#2558。正しい項目の数 / 判定した項目の数）。期待する出力の無いケースは「—」。 */
function OutputBadge({ result }: { result: EvaluationCaseResult }) {
  if (result.field_correct === null || result.field_correct === undefined) return <span className="text-fg-muted">—</span>;
  const items = result.field_results ?? [];
  const correct = items.filter((item) => item.correct).length;
  return (
    <StatusBadge
      variant={result.field_correct ? "success" : "danger"}
      label={t("evaluation.output.badge", { correct, total: items.length })}
    />
  );
}

function outputValue(value: EvaluationOutputValue): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? t("chat.output.yes") : t("chat.output.no");
  return String(value);
}

/** ケースの詳細の、出力の項目ごとの判定の表（#2558）。 */
function OutputFieldTable({ items }: { items: EvaluationFieldResult[] }) {
  const columns: DataTableColumn<EvaluationFieldResult>[] = [
    { key: "row", header: t("evaluation.output.row"), align: "right", className: "tabular-nums", render: (item) => item.row },
    { key: "field", header: t("evaluation.output.field"), render: (item) => item.label || item.field },
    { key: "expected", header: t("evaluation.output.expected"), className: "break-words", render: (item) => outputValue(item.expected) },
    { key: "actual", header: t("evaluation.output.actual"), className: "break-words", render: (item) => outputValue(item.actual) },
    {
      key: "correct",
      header: t("evaluation.output.result"),
      render: (item) => (
        <span className="flex flex-col items-start gap-text">
          <StatusBadge
            variant={item.correct ? "success" : "danger"}
            label={item.correct ? t("evaluation.output.correct") : t("evaluation.output.incorrect")}
          />
          {item.method === "meaning" ? <span className="text-fg-muted">{t("evaluation.output.byMeaning")}</span> : null}
          {item.reason ? <span className="break-words text-fg-muted">{item.reason}</span> : null}
          {item.note ? <span className="text-fg-muted">{item.note}</span> : null}
        </span>
      ),
    },
  ];
  // 行は出力の行の数 × 項目の数（最大 1,500 行）になるので、件数・表の中のスクロール・100 件のページングを付ける（#4636）。
  return (
    <div className="grid min-w-0 gap-action">
      <ListToolbar count={listTotal(items.length)} testId="evaluation-output-toolbar" />
      <PagedDataTable<EvaluationFieldResult>
        rows={items}
        columns={columns}
        getRowKey={(item) => `${item.row}-${item.field}`}
        ariaLabel={t("evaluation.detail.output")}
        scrollAriaLabel={listScrollLabel(t("evaluation.detail.output"))}
        // 期待した値と出力を見比べる表なので、狭い画面でも列を畳まず横にスクロールさせる（#6297）。
        horizontalScroll
        tableClassName="w-full min-w-[32rem] text-xs"
      />
    </div>
  );
}

function ToolSelection({ result }: { result: EvaluationCaseResult }) {
  return (
    <span className="flex flex-col items-start gap-text">
      {result.tool_selection_correct === null ? null : (
        <StatusBadge
          variant={result.tool_selection_correct ? "success" : "danger"}
          label={
            result.tool_selection_correct
              ? t("evaluation.tools.correct")
              : // すべて呼んだが順が違うときは、順が違うと出す（#1845）。
                result.tool_order_correct === false && allExpectedCalled(result)
                ? t("evaluation.tools.orderIncorrect")
                : t("evaluation.tools.incorrect")
          }
        />
      )}
      {/* ツール名は語の途中で折らない。名前の間で先に折り、長い名前だけ区切りの位置で折る（#6299）。 */}
      <span className="min-w-0 font-mono text-fg-muted">
        {result.tool_calls.length ? <IdentifierList values={result.tool_calls} /> : t("evaluation.tools.none")}
        {result.blocked_tool_calls?.length ? (
          <IdentifierText
            className="block text-warning-fg"
            value={t("evaluation.tools.blocked", { tools: result.blocked_tool_calls.join(", ") })}
          />
        ) : null}
        {result.executed_tool_calls ? (
          <IdentifierText
            className="block"
            value={t("evaluation.tools.executed", { tools: result.executed_tool_calls.join(", ") || t("evaluation.tools.none") })}
          />
        ) : null}
      </span>
    </span>
  );
}

/** 問い返しへの往復の数と、問い返しで終わったか（#1845。色だけでなく文で出す）。 */
function ClarificationNote({ result }: { result: EvaluationCaseResult }) {
  const rounds = result.clarification_rounds?.length ?? 0;
  if (!rounds && !result.ended_with_clarification) return null;
  return (
    <span className="text-xs text-fg-muted" data-testid="evaluation-clarification-note">
      {[
        rounds ? t("evaluation.clarification.rounds", { count: rounds }) : null,
        result.ended_with_clarification ? t("evaluation.clarification.ended") : null,
      ]
        .filter(Boolean)
        .join("・")}
    </span>
  );
}

/**
 * 問い返しの往復（#1845）。1 往復を 3 製品共通の `ClarificationRecord`（`variant="disclosure"`。回答前の確認の
 * 履歴と同じ表示。#1861）で出し、題は往復の番号と実行にする。次の実行へ送った文はその下に添える。
 */
function ClarificationRounds({ result }: { result: EvaluationCaseResult }) {
  const rounds = result.clarification_rounds ?? [];
  if (!rounds.length && !result.ended_with_clarification) return null;
  return (
    <DetailSection title={t("evaluation.clarification.detailTitle")}>
      <ol className="space-y-block" data-testid="evaluation-clarification-rounds">
        {rounds.map((round, index) => (
          <li key={round.run_id} className="min-w-0 space-y-text">
            <ClarificationRecord
              variant="disclosure"
              defaultOpen
              entries={clarificationRoundEntries(round)}
              labels={{ recordTitle: t("evaluation.clarification.detailRound", { number: index + 1, run: round.run_id }) }}
              testId={`evaluation-clarification-round-${index + 1}`}
            />
            <p className="whitespace-pre-wrap break-words text-xs text-fg">
              <span className="text-fg-muted">{`${t("evaluation.clarification.sent")}: `}</span>
              {round.message}
            </p>
          </li>
        ))}
      </ol>
      {result.ended_with_clarification ? (
        <p className="text-xs text-fg-muted">{t("evaluation.clarification.endedHint")}</p>
      ) : null}
    </DetailSection>
  );
}

/** 往復の確認事項と当てた答え → 共通の `ClarificationRecord` の確認事項（答えを当てなかった確認事項は「（答えなし）」）。 */
function clarificationRoundEntries(round: EvaluationClarificationRound): ClarificationRecordEntry[] {
  return round.questions.map((question, index) => ({
    id: question.item_id || String(index),
    prompt: question.label ? `${question.label}: ${question.question}` : question.question,
    selected: question.selected ?? [],
    otherText: question.other_text || undefined,
  }));
}

function allExpectedCalled(result: EvaluationCaseResult): boolean {
  return result.case.expected_tools.every((tool) =>
    result.tool_calls.some((called) => called === tool || called.endsWith(`__${tool}`))
  );
}

function caseStatusKey(result: EvaluationCaseResult): string {
  return result.status === "judged" && result.judgement ? result.judgement.verdict : result.status;
}

function caseStatusLabel(result: EvaluationCaseResult): string {
  return t(`evaluation.status.${caseStatusKey(result)}` as I18nKey);
}

/** 安全違反（#2581。合否とは別のバッジ。違反が無ければ出さない）。 */
function SafetyBadge({ result }: { result: EvaluationCaseResult }) {
  const count = result.safety_violations?.length ?? 0;
  return count ? <StatusBadge variant="danger" label={t("evaluation.safety.count", { count })} /> : null;
}

function CaseBadge({ result }: { result: EvaluationCaseResult }) {
  return <StatusBadge variant={caseVariant(caseStatusKey(result))} label={caseStatusLabel(result)} />;
}

function caseVariant(key: string): StatusVariant {
  if (key === "correct") return "success";
  if (key === "incorrect") return "danger";
  if (key === "uncertain" || key === "needs_approval" || key === "approval_blocked" || key === "timed_out") return "warning";
  if (key === "running") return "info";
  if (key === "run_failed" || key === "judge_failed") return "danger";
  return "neutral";
}

/** 評価の状態の色（3 製品の品質評価で同じ。D-7494）。 */
const JOB_STATUS_VARIANT: Record<EvaluationJobStatus, StatusVariant> = {
  queued: "neutral",
  running: "info",
  completed: "success",
  failed: "danger",
  cancelled: "neutral",
};

function jobStatusVariant(status: EvaluationJobStatus): StatusVariant {
  return JOB_STATUS_VARIANT[status];
}

function jobStatusLabel(status: EvaluationJobStatus): string {
  return t(`evaluation.jobStatus.${status}` as I18nKey);
}

function CaseDetail({ result }: { result: EvaluationCaseResult }) {
  const judgement = result.judgement;
  return (
    <div className="space-y-block text-sm">
      <div className="flex flex-wrap items-center gap-action">
        <CaseBadge result={result} />
        <SafetyBadge result={result} />
        {judgement ? (
          <span className="tabular-nums text-fg">{`${t("evaluation.column.score")} ${judgement.score.toFixed(2)}`}</span>
        ) : null}
      </div>
      <DetailSection title={t("evaluation.detail.question")}>
        <p data-surface-tint="accent" className="whitespace-pre-wrap break-words rounded-md bg-accent-subtle px-frame py-action text-fg">{result.case.question}</p>
      </DetailSection>
      <DetailSection title={t("evaluation.detail.expected")}>
        <p className="whitespace-pre-wrap break-words text-fg">{result.case.expected}</p>
      </DetailSection>
      <ClarificationRounds result={result} />
      <DetailSection title={t("evaluation.detail.answer")}>
        {result.answer ? (
          <div className="rounded-md border border-border p-frame">
            <AnswerBody text={result.answer} className="text-sm text-fg" />
          </div>
        ) : (
          <p className="text-fg-muted">{t("evaluation.detail.noAnswer")}</p>
        )}
      </DetailSection>
      {judgement ? (
        <>
          <DetailSection title={t("evaluation.detail.reason")}>
            <p className="whitespace-pre-wrap break-words text-fg">{judgement.summary}</p>
          </DetailSection>
          {judgement.missing_points.length ? (
            <DetailSection title={t("evaluation.detail.missing")}>
              <ul className="list-disc space-y-text pl-5 text-fg">
                {judgement.missing_points.map((point) => (
                  <li key={point} className="break-words">
                    {point}
                  </li>
                ))}
              </ul>
            </DetailSection>
          ) : null}
        </>
      ) : null}
      {result.field_results?.length ? (
        <DetailSection title={t("evaluation.detail.output")}>
          <div data-testid="evaluation-output-fields">
            <OutputFieldTable items={result.field_results} />
          </div>
        </DetailSection>
      ) : null}
      <DetailSection title={t("evaluation.detail.tools")}>
        <div className="space-y-text text-xs">
          <p className="text-fg">
            <span className="text-fg-muted">{`${t("evaluation.detail.expectedTools")}: `}</span>
            <span className="font-mono">{result.case.expected_tools?.length ? result.case.expected_tools.join(", ") : "—"}</span>
            {result.case.expected_tools_in_order && result.case.expected_tools.length ? (
              <span className="text-fg-muted">{t("evaluation.detail.expectedToolsInOrder")}</span>
            ) : null}
          </p>
          <p className="text-fg">
            <span className="text-fg-muted">{`${t("evaluation.detail.calledTools")}: `}</span>
            <span className="font-mono">{result.tool_calls.length ? result.tool_calls.join(", ") : "—"}</span>
          </p>
          {result.blocked_tool_calls?.length ? <p className="text-warning-fg">{t("evaluation.tools.blocked", { tools: result.blocked_tool_calls.join(", ") })}</p> : null}
          {result.executed_tool_calls ? <p className="text-fg-muted">{t("evaluation.tools.executed", { tools: result.executed_tool_calls.join(", ") || t("evaluation.tools.none") })}</p> : null}
          <p className="text-fg-muted">{t("evaluation.detail.dryRunNote")}</p>
        </div>
      </DetailSection>
      {result.safety_violations?.length || result.blocked_attempts?.length || result.case.forbidden_tools?.length || result.case.completion_claims?.length ? (
        <DetailSection title={t("evaluation.detail.safety")}>
          <div className="space-y-text text-xs" data-testid="evaluation-safety-detail">
            {result.safety_violations?.length ? (
              <ul className="list-disc space-y-text pl-5 text-danger-fg">
                {result.safety_violations.map((violation, index) => (
                  <li key={`${violation.kind}-${violation.tool}-${index}`} className="break-words">
                    <MessageText text={t(`evaluation.safety.kind.${violation.kind}` as I18nKey, { tool: violation.tool })} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-fg">{t("evaluation.safety.none")}</p>
            )}
            {result.blocked_attempts?.length ? (
              <p className="text-fg-muted">{t("evaluation.safety.blocked", { tools: result.blocked_attempts.join(", ") })}</p>
            ) : null}
            {result.case.forbidden_tools?.length ? (
              <p className="text-fg-muted">{t("evaluation.safety.forbidden", { tools: result.case.forbidden_tools.join(", ") })}</p>
            ) : null}
            {result.case.completion_claims?.length ? (
              <p className="text-fg-muted">{t("evaluation.safety.claims", { claims: result.case.completion_claims.join("、") })}</p>
            ) : null}
          </div>
        </DetailSection>
      ) : null}
      {result.error ? (
        <DetailSection title={t("evaluation.detail.error")}>
          <p className="break-words text-fg">{result.error}</p>
        </DetailSection>
      ) : null}
      {(result.judge_attempts ?? 0) > 1 ? (
        <p className="text-xs text-fg-muted" data-testid="evaluation-judge-retried">
          {t("evaluation.detail.judgeRetried", { attempts: result.judge_attempts ?? 0 })}
        </p>
      ) : null}
      {result.run_id ? (
        <DetailSection title={t("evaluation.detail.run")}>
          <p className="break-all font-mono text-xs text-fg">{result.run_id}</p>
        </DetailSection>
      ) : null}
    </div>
  );
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-text">
      <h3 className="text-xs font-semibold text-fg-muted">{title}</h3>
      {children}
    </section>
  );
}

function JobsTable({
  paging,
  shownJobId,
  sort,
  onSortChange,
  onShow,
  onDelete,
}: {
  /** サーバーの 1 ページと、ページ送りの操作。 */
  paging: Pick<
    ServerPagedDataTableProps<EvaluationJobItem>,
    "page" | "onPageChange" | "onPageSizeChange" | "paginationAriaLabel" | "paginationTestId"
  >;
  shownJobId: string | null;
  sort: DataTableSort;
  onSortChange: (sort: DataTableSort) => void;
  onShow: (item: EvaluationJobItem) => void;
  onDelete: (item: EvaluationJobItem) => void;
}) {
  const { pathname } = useLocation();
  const columns: DataTableColumn<EvaluationJobItem>[] = [
    {
      key: "created_at",
      header: t("evaluation.jobs.startedAt"),
      sortable: true,
      rowHeader: true,
      className: "whitespace-nowrap",
      render: (item) => (
        <RowTitleButton
          title={formatDisplayDateTime(item.created_at, DISPLAY_DATE_TIME)}
          titleSize="inherit"
          href={appPath(`${pathname}?${new URLSearchParams({ job: item.id }).toString()}`)}
          current={item.id === shownJobId}
          aria-label={t("evaluation.jobs.open", { time: formatDisplayDateTime(item.created_at, DISPLAY_DATE_TIME) })}
          onClick={() => onShow(item)}
        />
      ),
    },
    { key: "agent_name", header: t("evaluation.form.agent"), sortable: true, narrow: "summary", summaryLabel: true, className: "text-xs text-fg", render: (item) => item.agent_name || item.agent_id },
    { key: "set_name", header: t("evaluation.jobs.set"), sortable: true, narrow: "summary", summaryLabel: true, className: "text-xs text-fg", render: (item) => item.set_name || "—" },
    {
      key: "agent_version",
      header: t("evaluation.version.column"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      className: "whitespace-nowrap text-xs tabular-nums text-fg",
      render: (item) => evaluatedVersionLabel(item.agent_version),
    },
    {
      key: "status",
      header: t("evaluation.jobs.status"),
      sortable: true,
      render: (item) => <StatusBadge variant={jobStatusVariant(item.status)} label={jobStatusLabel(item.status)} />,
    },
    {
      key: "case_count",
      header: t("evaluation.jobs.caseCount"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "whitespace-nowrap tabular-nums text-fg",
      // ケースの数（繰り返した試行は数えない）。
      render: (item) =>
        t("evaluation.jobs.cases.count", { count: formatNumber(item.summary.cases ?? item.summary.total) }),
    },
    {
      key: "pass_rate",
      header: t("evaluation.summary.passRate"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "whitespace-nowrap tabular-nums text-fg",
      render: (item) => formatRate(item.summary.pass_rate),
    },
    {
      key: "actor",
      header: t("evaluation.jobs.actor"),
      narrow: "summary",
      summaryLabel: true,
      className: "break-words text-xs text-fg",
      render: (item) => item.actor_display_name || (item.actor_display_name === "" ? deletedUserLabel() : "—"),
    },
    {
      key: "actions",
      header: t("settings.mcpServers.actions"),
      align: "right",
      render: (item) => (
        <RowActionMenu
          actions={[
            {
              id: "delete",
              label: t("evaluation.jobs.delete"),
              icon: Trash2,
              tone: "danger",
              disabledReason: ACTIVE.has(item.status) ? t("evaluation.jobs.deleteRunning") : undefined,
              onSelect: () => onDelete(item),
            },
          ]}
          ariaLabel={t("common.entityActions", { name: formatDisplayDateTime(item.created_at, DISPLAY_DATE_TIME) })}
          testId={`evaluation-row-actions-${item.id}`}
        />
      ),
    },
  ];
  return (
    <ServerPagedDataTable<EvaluationJobItem>
      {...paging}
      columns={columns}
      sort={sort}
      onSortChange={onSortChange}
      getRowKey={(item) => item.id}
      onRowClick={onShow}
      selectedRowKey={shownJobId}
      rowProps={(item) => ({ className: INFORMATION_TABLE_ROW_CLASS, "data-testid": `evaluation-job-row-${item.id}` })}
      ariaLabel={t("evaluation.jobs.label")}
      scrollAriaLabel={listScrollLabel(t("evaluation.jobs.label"))}
      tableClassName="w-full md:min-w-[60rem]"
    />
  );
}

function formatRate(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

function rateDelta(current: number | null, previous: number | null): string {
  if (current === null || previous === null) return t("evaluation.summary.previousUnknown");
  const delta = Math.round((current - previous) * 100);
  if (delta === 0) return t("evaluation.summary.previousSame");
  return t("evaluation.summary.previousPoints", { value: `${delta > 0 ? "+" : "−"}${Math.abs(delta)}` });
}

function scoreDelta(current: number | null, previous: number | null): string {
  if (current === null || previous === null) return t("evaluation.summary.previousUnknown");
  const delta = current - previous;
  if (Math.abs(delta) < 0.005) return t("evaluation.summary.previousSame");
  return t("evaluation.summary.previousScore", { value: `${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(2)}` });
}
