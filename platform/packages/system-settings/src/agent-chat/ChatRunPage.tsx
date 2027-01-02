import { useCallback, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, PlayCircle, RefreshCw, X } from "lucide-react";
import {
  apiErrorMessage,
  Button,
  EmptyState,
  notifyRefreshSuccess,
  PageBody,
  PageHeader,
  RunDetailSkeleton,
  toast,
  TraceDetailsLabelsProvider,
  useActionPending,
  useConfirm,
  type EntityAction,
} from "@production-ready/ui";

import { AgentViewerGate } from "./AgentViewerGate";
import { agentApi, ApiError, type RunState } from "./api";
import { isOwnDecision } from "./approval-decision";
import { AGENT_TRACE_DETAILS_LABELS } from "./chat-progress";
import { t } from "./messages";
import { QueryView } from "./QueryView";
import { useRunEventSource } from "./run-event-stream";
import { runCapabilities, RunDetail } from "./RunDetail";
import { isCommandTool, ToolCallArguments } from "./shared";
import { useAuth, useCapabilities } from "./viewer";

interface ChatRunPageProps {
  runId: string;
  notice?: ReactNode;
  reviewExtra?: (run: RunState) => ReactNode;
  onBack: () => void;
}

/** 実行が無い・読めない（別の実行へ暗黙に置き換えず、一覧へ戻す案内を出す。#875）。 */
function isRunGone(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 403);
}

const notifyFailure = (title: string) => (error: unknown) =>
  void toast.error(title, { description: apiErrorMessage(error, t("common.error.retryLater")) });

/** チャット（Agent の Run）の実行の詳細。3 製品のどれで開いても、Agent の API から読む（#7353）。 */
export function ChatRunPage(props: ChatRunPageProps) {
  return (
    <AgentViewerGate
      allowed={(capabilities) => capabilities.viewRuns}
      fallback={(state) => (
        <>
          <PageHeader title={t("run.detail")} back={{ label: t("common.backToList"), onClick: props.onBack }} />
          <PageBody>{state}</PageBody>
        </>
      )}
    >
      <TraceDetailsLabelsProvider labels={AGENT_TRACE_DETAILS_LABELS}>
        <ChatRunView {...props} />
      </TraceDetailsLabelsProvider>
    </AgentViewerGate>
  );
}

function ChatRunView({ runId, notice, reviewExtra, onBack }: ChatRunPageProps) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const capabilities = useCapabilities();
  const { user } = useAuth();
  const manualRefresh = useActionPending();
  const queryKey = ["runs", "detail", runId];
  const detail = useQuery({
    queryKey,
    queryFn: () => agentApi.getRun(runId),
    refetchInterval: 5000,
    retry: (count, error) => !isRunGone(error) && count < 3,
  });
  const agents = useQuery({ queryKey: ["agents"], queryFn: agentApi.listAgents });
  const run = detail.data;

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["runs"] });
    void queryClient.invalidateQueries({ queryKey: ["run-history"] });
  }, [queryClient]);
  // イベントの push は SSE、操作は REST（#2260）。
  const sseState = useRunEventSource(run, true, refresh);

  // 操作の結果を出す固定の面が無いので、失敗は danger の Toast で返す（messaging.md §1）。
  const cancelRun = useMutation({
    mutationFn: agentApi.cancelRun,
    onSuccess: refresh,
    onError: notifyFailure(t("run.cancelFailed")),
  });
  const resumeRun = useMutation({
    mutationFn: agentApi.resumeRun,
    onSuccess: refresh,
    onError: notifyFailure(t("run.resumeFailed")),
  });
  const decideApproval = useMutation({
    // 決定者はログイン中の利用者から server が決める（#215）。
    mutationFn: ({ approvalId, approved }: { approvalId: string; approved: boolean }) =>
      agentApi.decideApproval(approvalId, { approved }),
    // ほかの操作者が先に判断した承認は、backend が状態を変えずに 200 で返す。押した判断が自分の判断として残ったときだけ
    // 成功と案内する（#877・#1119）。
    onSuccess: (updated, { approvalId, approved }) => {
      if (isOwnDecision(updated, approvalId, approved, user?.login_user_id)) {
        toast.success(approved ? t("approval.decided") : t("approval.rejected"));
      } else {
        toast.info(t("approval.changedDuringReview"));
      }
      // 返却値を先に反映し、取り直しを待つ間の二重の判断を防ぐ。
      queryClient.setQueryData<RunState>(queryKey, updated);
      refresh();
    },
    onError: notifyFailure(t("run.decideFailed")),
  });

  async function cancel() {
    const confirmed = await confirm({
      title: t("run.cancelTitle"),
      description: runId,
      confirmLabel: t("run.cancelConfirm"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (confirmed) cancelRun.mutate(runId);
  }

  async function decide(approval: RunState["approvals"][number], approved: boolean) {
    const name = approval.tool_call.name;
    const confirmed = await confirm({
      title: approved ? t("run.approveTitle") : t("run.rejectTitle"),
      description: name,
      // コマンドは、読んでから判断できるように確認の中に出す（#5131）。
      content: isCommandTool(name) ? <ToolCallArguments call={approval.tool_call} /> : undefined,
      confirmLabel: approved ? t("common.approve") : t("common.reject"),
      cancelLabel: t("common.cancel"),
      tone: approved ? "info" : "danger",
    });
    if (!confirmed) return;
    // 確認中に状態が変わっていたら（ほかの操作者の判断・実行の取消）、古い状態で送らない（#919）。
    try {
      const latest = await queryClient.fetchQuery({ queryKey, queryFn: () => agentApi.getRun(runId), staleTime: 0 });
      if (latest.approvals.find((item) => item.id === approval.id)?.status !== "pending") {
        toast.info(t("approval.changedDuringReview"));
        return;
      }
    } catch (error) {
      notifyFailure(t("run.decideFailed"))(error);
      return;
    }
    decideApproval.mutate({ approvalId: approval.id, approved });
  }

  function actionsFor(current: RunState): EntityAction[] {
    const { canCancel, canResume } = runCapabilities(current);
    // 承認・再開は、実行した人と system_admin だけ（backend も 404。#1928・#1954）。
    const decidable = current.can_decide !== false;
    const pending = current.approvals.find((approval) => approval.status === "pending");
    const busy = cancelRun.isPending || resumeRun.isPending || decideApproval.isPending;
    const deciding = decideApproval.isPending ? decideApproval.variables?.approved : undefined;
    return [
      {
        id: "approve",
        label: t("common.approve"),
        icon: Check,
        visible: capabilities.decideApprovals && decidable && pending !== undefined,
        disabled: busy,
        loading: deciding === true,
        onSelect: () => (pending ? decide(pending, true) : undefined),
      },
      {
        id: "resume",
        label: t("run.resume"),
        icon: PlayCircle,
        visible: capabilities.operateRuns && decidable && canResume,
        disabled: busy,
        loading: resumeRun.isPending,
        onSelect: () => resumeRun.mutate(runId),
      },
      {
        id: "reject",
        label: t("common.reject"),
        icon: X,
        tone: "danger",
        visible: capabilities.decideApprovals && decidable && pending !== undefined,
        disabled: busy,
        loading: deciding === false,
        onSelect: () => (pending ? decide(pending, false) : undefined),
      },
      {
        id: "cancel",
        label: t("run.cancel"),
        icon: X,
        tone: "danger",
        visible: capabilities.operateRuns && canCancel,
        disabled: busy,
        loading: cancelRun.isPending,
        onSelect: cancel,
      },
    ];
  }

  return (
    <>
      <PageHeader
        title={t("run.detail")}
        back={{ label: t("common.backToList"), onClick: onBack }}
        actions={[
          {
            id: "refresh",
            kind: "utility",
            label: t("common.action.refresh"),
            icon: RefreshCw,
            loading: manualRefresh.pending,
            onClick: () =>
              void manualRefresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), detail.refetch())),
          },
        ]}
      />
      <PageBody>
        {notice}
        {detail.error && isRunGone(detail.error) ? (
          <EmptyState
            title={t("run.gone.title")}
            hint={t("run.gone.hint")}
            action={
              <Button variant="secondary" icon={ArrowLeft} onClick={onBack}>
                {t("common.backToList")}
              </Button>
            }
          />
        ) : (
          <QueryView query={detail} loadingLabel={t("loading.runs")} skeleton={<RunDetailSkeleton />}>
            {(current) => (
              <RunDetail
                run={current}
                agentName={
                  agents.data
                    ? (agents.data.agents.find((agent) => agent.id === current.agent_id)?.name ?? t("run.agentDeleted"))
                    : current.agent_id
                }
                actions={actionsFor(current)}
                sseState={sseState}
                capabilities={capabilities}
                reviewExtra={reviewExtra}
              />
            )}
          </QueryView>
        )}
      </PageBody>
    </>
  );
}
