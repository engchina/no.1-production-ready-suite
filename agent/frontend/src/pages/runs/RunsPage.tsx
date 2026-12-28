import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlayCircle, RefreshCw } from "lucide-react";
import {
  apiErrorMessage,
  Banner,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CombinedBanner,
  FieldSkeleton,
  FormActionBar,
  FormStatus,
  InfoTip,
  isSubmitEnter,
  MessageText,
  notifyRefreshSuccess,
  PageBody,
  PageHeader,
  SearchableSelectField,
  Skeleton,
  Switch,
  TextareaField,
  toast,
  useActionPending,
} from "@production-ready/ui";
import { isString, RunHistoryPage, useWorkspaceState } from "@production-ready/system-settings/agent-chat";

import { AddToEvaluationCase, useCanEditEvaluationSets } from "@/components/evaluation/AddToEvaluationCase";
import { QueryState } from "@/components/ListViews";
import { NonPersistentStorageNotice } from "@/components/system/StorageNotice";
import { agentApi, oldestCreated, type RunState } from "@/lib/api";
import { type EditorRoute, useEditorRoute } from "@/lib/editor-route";
import { t } from "@/lib/i18n";
import { useEditorLeaveGuard } from "@/lib/leave-guard";
import { useCapabilities } from "@/lib/permissions";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";
import { focusField } from "@/pages/shared/page-helpers";

const DEFAULT_RUN_GOAL = t("run.form.goalDefault");

/** 実行履歴（3 製品で同じ画面。#7353）。Agent だけが、実行の作成と「評価ケースに追加」を足す。 */
export function RunsPage() {
  const editor = useEditorRoute();
  const capabilities = useCapabilities();
  const canAddCase = useCanEditEvaluationSets();
  return (
    <RunHistoryPage
      notice={<NonPersistentStorageNotice />}
      actions={
        capabilities.operateRuns
          ? [{ id: "new-run", kind: "primary", label: t("run.form.submit"), icon: PlayCircle, onClick: editor.openNew }]
          : []
      }
      detail={editor.target.kind === "new" ? <NewRunPage editor={editor} /> : undefined}
      reviewExtra={(run) =>
        canAddCase && !run.metadata?.evaluation_job_id ? (
          <AddToEvaluationCase key={run.id} runId={run.id} testId="run-add-case" />
        ) : null
      }
    />
  );
}

function NewRunPage({ editor }: { editor: EditorRoute }) {
  const queryClient = useQueryClient();
  const capabilities = useCapabilities();
  const manualRefresh = useActionPending();
  const agents = useQuery({ queryKey: ["agents"], queryFn: agentApi.listAgents });
  // 組み込み Runtime が実行できるか（モデル未設定なら Run は失敗するため、作成の前に知らせる。#754）。
  // 作成できる利用者だけが読む（閲覧だけの利用者には API の権限が無く、403 で権限なしの画面へ移るため。#1113）。
  const runtimeStatus = useQuery({
    queryKey: ["runtime-status"],
    queryFn: agentApi.getRuntimeStatus,
    enabled: capabilities.operateRuns,
  });
  const createRun = useMutation({
    mutationFn: agentApi.createRun,
    onSuccess: (run) => {
      toast.success(t("run.createdToast"));
      queryClient.setQueryData<RunState>(["runs", "detail", run.id], run);
      editor.openItem(run.id, { replace: true });
      void queryClient.invalidateQueries({ queryKey: ["runs"] });
      void queryClient.invalidateQueries({ queryKey: ["run-history"] });
    },
  });
  // 目標の下書きはこのタブの sessionStorage に残す（#87）。業務 Agent は実行条件なので残さず、戻るたびに選び直す。
  const [goal, setGoal, goalSaved] = useWorkspaceState("runs", "goal", DEFAULT_RUN_GOAL, isString);
  const [agentId, setAgentId] = useState("default");
  const [goalError, setGoalError] = useState<string | null>(null);
  // 一時保存に失敗した下書きは、離脱の前に破棄を確認する。
  const { confirmClose } = useEditorLeaveGuard(!goalSaved && goal !== DEFAULT_RUN_GOAL, createRun.isPending);

  // 利用できるエージェントは backend が絞り込む。既定の Agent を使えない利用者は、使える最初の Agent を選ぶ（#215）。
  // 下書きで実行するのは Agent 管理（admin）だけ（#770）。下書きでなければ公開した版のある Agent だけ選べる。
  const [runDraft, setRunDraft] = useState(false);
  const draftRun = capabilities.admin && runDraft;
  const runnableAgents = (agents.data?.agents ?? []).filter(
    (agent) => agent.enabled && (draftRun || agent.published_version !== null)
  );
  const selectedAgentId =
    runnableAgents.some((agent) => agent.id === agentId) || !runnableAgents.length ? agentId : (oldestCreated(runnableAgents)?.id ?? agentId);


  function submitRun() {
    // ゴールは backend（RunCreateRequest）でも必須（#540）。未入力は欄の下に出し、画面の並び順で最初の欄へ移す。
    const nextGoalError = goal.trim() ? null : t("run.goalRequired");
    setGoalError(nextGoalError);
    if (nextGoalError) {
      focusField("run-goal");
      return;
    }
    createRun.mutate({
      goal,
      agent_id: selectedAgentId,
      ...(draftRun ? { draft: true } : {}),
    });
  }

  async function backToList() {
    if (!createRun.isPending && (await confirmClose())) editor.backToList();
  }

  return (
    <>
      <PageHeader
        wide
        title={t("run.form.submit")}
        back={{ label: t("common.backToList"), onClick: () => void backToList(), disabled: createRun.isPending }}
        actions={[
          {
            id: "refresh",
            kind: "utility",
            label: t("common.action.refresh"),
            icon: RefreshCw,
            loading: manualRefresh.pending,
            onClick: () =>
              void manualRefresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), agents.refetch())),
          },
        ]}
      />
      <PageBody wide>
        <NonPersistentStorageNotice />
        {capabilities.operateRuns ? (
        // 業務 Agent と実行環境は同じ時に読み込む。経過時間は 1 か所で続けて数え、途中で文言を替えない（#4649）。
        <QueryState
          query={{
            isLoading: agents.isLoading || runtimeStatus.isLoading,
            error: agents.error,
            data: agents.data,
            refetch: agents.refetch,
            dataUpdatedAt: agents.dataUpdatedAt,
            isFetching: agents.isFetching,
          }}
          loadingLabel={t("loading.runForm")}
          skeleton={<RunFormSkeleton draftSwitch={capabilities.admin} />}
        >
          <QueryState query={runtimeStatus} loadingLabel={t("loading.runForm")} skeleton={null}>
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>{t("run.form.submit")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* grid の外に単独で置く選択欄は値の長さの幅（業務 Agent の名前は lg。#613）。 */}
                <SearchableSelectField
                  labels={searchableSelectLabels()}
                  id="run-agent"
                  label={t("run.form.agent")}
                  width="lg"
                  value={selectedAgentId}
                  options={runnableAgents.map((agent) => ({
                    value: agent.id,
                    label: agent.name,
                  }))}
                  onValueChange={setAgentId}
                />
                {capabilities.admin ? (
                  // 補足の説明は常設せず、ラベルの横の info アイコンから出す（#901）。アイコンのボタンは
                  // label の外に置く（label の中だと、押したときにスイッチの切り替えと紛れる）。
                  <div className="flex items-center gap-1">
                    <label className="flex items-center gap-2 text-sm text-fg">
                      <Switch
                        checked={runDraft}
                        aria-label={t("run.form.draft")}
                        onCheckedChange={setRunDraft}
                        data-testid="run-draft"
                      />
                      {t("run.form.draft")}
                    </label>
                    <InfoTip
                      label={t("run.form.draftInfoLabel")}
                      content={t("run.form.draftHint")}
                      contentTestId="run-draft-hint"
                      data-testid="run-draft-info"
                    />
                  </div>
                ) : null}
                <TextareaField
                  id="run-goal"
                  label={t("run.form.goal")}
                  width="full"
                  required
                  error={goalError ?? undefined}
                  value={goal}
                  onValueChange={(value) => {
                    setGoal(value);
                    setGoalError(null);
                  }}
                  // 質問・目標の入力欄は 3 製品で 3.5 行（#2008）。
                  rows={3.5}
                  helper={t("run.form.submitShortcut")}
                  // 目標は重い問い合わせ（page-archetypes.md #535）。複数行なので Ctrl/⌘+Enter で明示的に実行する。
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && isSubmitEnter(event)) {
                      event.preventDefault();
                      if (!createRun.isPending && runnableAgents.length && runtimeStatus.data?.ready) submitRun();
                    }
                  }}
                />
                {/* 実行できない理由（組み込み Runtime が実行できない・実行できる業務 Agent が無い）と下書きの保存の失敗は、
                    フォームの 1 つの枠にまとめる（messaging.md §3.4.3。#5183）。 */}
                <CombinedBanner
                  testId="run-form-notice"
                  items={[
                    runtimeStatus.data && !runtimeStatus.data.ready
                      ? {
                          id: "runtime-not-ready",
                          severity: "warning",
                          title: t("runtime.builtin.notReadyTitle"),
                          children: <p><MessageText text={runtimeStatus.data.message ?? t("runtime.builtin.notReadyDefault")} /></p>,
                        }
                      : null,
                    !runnableAgents.length
                      ? { id: "no-runnable-agents", severity: "warning", children: t("run.noRunnableAgents") }
                      : null,
                    !goalSaved ? { id: "draft-not-saved", severity: "warning", children: t("workspace.draftNotSaved") } : null,
                  ]}
                />
                {/* 工程を進める主操作は区切り線の下の lg、失敗はその操作の行に出す（buttons.md §5.2.1、messaging.md §3.3）。 */}
                <FormActionBar
                  ariaLabel={t("run.form.actions")}
                  primaryActions={[
                    {
                      id: "create-run",
                      label: t("run.form.submit"),
                      icon: PlayCircle,
                      loading: createRun.isPending,
                      disabled: !runnableAgents.length || !runtimeStatus.data?.ready,
                      onClick: submitRun,
                      testId: "run-create-submit",
                    },
                  ]}
                  status={
                    createRun.error ? (
                      <FormStatus
                        tone="danger"
                        message={t("run.form.failed", {
                          reason: apiErrorMessage(createRun.error, t("common.error.retryLater")),
                        })}
                      />
                    ) : null
                  }
                />
              </CardContent>
            </Card>
          </QueryState>
        </QueryState>
        ) : (
          <Banner severity="warning">{t("run.createForbidden")}</Banner>
        )}
      </PageBody>
    </>
  );
}

/**
 * 実行の作成のフォームの形（#4649）。見出し・項目名・補足は決まった文なのでそのまま出し、業務 Agent の欄・
 * 目標の入力欄・実行のボタンを Skeleton にする（読み込み後のカードと同じ並びと高さ）。
 */
function RunFormSkeleton({ draftSwitch }: { draftSwitch: boolean }) {
  return (
    <Card className="min-w-0" aria-hidden="true" data-skeleton="form">
      <CardHeader>
        <CardTitle>{t("run.form.submit")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <FieldSkeleton width="lg" fieldLabel={t("run.form.agent")} />
        {/* 下書きで実行するスイッチの行（1 行の高さ）。 */}
        {draftSwitch ? <Skeleton className="h-[1lh] w-40 text-base" /> : null}
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-fg-muted">{t("run.form.goal")}</p>
          {/* 目標の入力欄（3.5 行。TextareaField の行の高さの計算と同じ）。 */}
          <Skeleton className="h-[calc(3.5lh+1rem+2px)] w-full text-sm leading-relaxed" />
          <p className="text-xs leading-relaxed text-fg-muted">{t("run.form.submitShortcut")}</p>
        </div>
        <div className="border-t border-border pt-4">
          <Skeleton className="h-[var(--button-height-lg)] w-32" />
        </div>
      </CardContent>
    </Card>
  );
}
