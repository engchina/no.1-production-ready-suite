import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  Check,
  FileSearch,
  RotateCcw,
  SearchX,
  Square,
  X,
} from "lucide-react";
import {
  MessageText,
  RunProgressCard,
  AnswerFooter,
  Banner,
  CombinedBanner,
  ExcludedSources,
  fileScopeLabel,
  processFailureBannerItem,
  Button,
  Card,
  CardContent,
  ChatComposer,
  ChatModelSelect,
  ChatQuestionActions,
  focusChatBranchSwitch,
  isChatQuestionEdit,
  turnsBeforeRetry,
  useChatQuestionRetry,
  type ChatQuestionEdit,
  NO_CHAT_HISTORY_SEARCH,
  NO_CHAT_MODEL_CHOICE,
  isChatHistorySearchState,
  isChatModelChoice,
  useChatModelSelection,
  ChatReadOnlyNotice,
  ChatHistoryList,
  chatHistoryWindowLabels,
  ChatLayout,
  ChatProgress,
  RunUsedModels,
  RunProcessDetails,
  ChatSkeleton,
  FieldSkeleton,
  useTraceDetailsLabels,
  ChatAnswer,
  ChatAnswerBody,
  ChatDownloadMenu,
  ChatGuardrailNotice,
  ChatPendingTurn,
  ChatTurn,
  EmptyState,
  PageBody,
  PageHeader,
  TargetSelectField,
  StatusBadge,
  TimedLoadingState,
  createOptimisticChatMessage,
  toast,
  withOptimisticChatStatus,
  isGuardrailBlockedError,
  type OptimisticChatMessage,
  useChatAutoScroll,
  useChatHistoryActions,
  useChatHistoryPanel,
  ApiErrorBanner,
  ApiErrorState,
  apiErrorMessage,
  ChatAttachmentProvider,
  ChatComposerSettings,
  chatModelSummary,
  chatAttachmentItems,
  chatAttachmentNoticeItem,
  type ChatAttachmentItem,
  DEFAULT_PAGE_SIZE,
  type ClarificationBusyAction,
  DISPLAY_DATE_TIME,
  formatDisplayDateTime,
} from "@production-ready/ui";

import {
  ChatHistoryTabs,
  useChatShare,
  isSharedChatRef,
  QuestionTemplatePicker,
  SharedChatContent,
  sharedChatLayoutProps,
  type SharedChatRef,
} from "../index";
import { chatSharingApi, questionTemplatesApi } from "./api-clients";
import {
  agentTarget,
  oldestCreated,
  ApiError,
  agentApi,
  type AgentProfile,
  type ApprovalRequest,
  type ClarificationKind,
  type ConfirmationAction,
  type ConfirmationAnswer,
  type ConfirmationRequest,
  type RunFileScopeBody,
  type RunState,
  request,
  runFileScope,
  type ThreadData,
  type ThreadsData,
  type ThreadSummary,
} from "./api";
import { isRunnableAgent } from "./agent-availability";
import {
  answerReview,
  cancelledClarificationKinds,
  pendingClarificationKinds,
} from "./answer-review";
import { runAnswerEvidence } from "./answer-evidence";
import { chatSubmitProgressSteps } from "./chat-progress";
import { RagAnswerReview, hasRagAnswer, type FileScopeActions } from "./RagAnswerReview";
import { AnswerFeedback, UndeliveredFeedback } from "./AnswerFeedback";
import { useAgentChatAttachments } from "./useAgentChatAttachments";
import { AnswerEvidenceBlock, RunAnswerText } from "./AnswerEvidenceView";
import { RunFileArtifacts } from "./FileArtifacts";
import { SharedThread } from "./SharedThread";
import { AnswerReviewPanel } from "./AnswerReview";
import { ClarificationCancelActions, ClarificationCancelNote } from "./ClarificationCancel";
import { ConfirmationRecordBubble, PendingConfirmationCard } from "./RunConfirmation";
import { agentConfirmationRecords, pendingConfirmation, responseRecord } from "./confirmation";
import { OutputResultTable, ToolResultTable } from "./ResultTables";
import { t } from "./messages";
import { ToolCallArguments } from "./shared";
import { processFailureLabels, runFailure } from "./process-failure";
import { CAPABILITY_PERMISSIONS, MENU_PERMISSIONS, useAuth, useCapabilities } from "./viewer";
import { answerNoticeText, answerText, isConfirmationOnly, runFileArtifacts } from "./run-artifacts";
import { TaskSteps } from "./TaskSteps";
import { toolProgressTable } from "./ToolProgressTable";
import { runProgressSteps } from "./run-history";
import { useRunTraceProgress } from "./run-trace-progress";
import { outputMissing, runOutputTable, runToolResults } from "./run-tables";
import {
  isFileSelection,
  NO_FILE_SELECTION,
  runSelection,
  selectionOf,
  selectionScope,
  type FileSelection,
} from "./file-selection";
import { PersonalDocumentsSwitch, SelectedFiles } from "./SearchScopeControls";
import { runStatusView } from "./status-labels";
import { isNullableString, isString, useWorkspaceState } from "./workspace-state";
import { isOwnDecision } from "./approval-decision";
import { randomUuid } from "../sql-screens/lib/randomUuid";
import { deletedUserLabel } from "../users-roles/userDisplayName";

/**
 * 業務利用者のチャット（#768）。使ってよい業務 Agent を選んで会話する。1 往復が 1 Run で、
 * 同じ会話の前の質問と回答は組み込み Runtime がモデルへ渡す。回答の上に処理の経過（使ったツールの段を開くと
 * 引数・結果）、回答の下に出典・承認待ちを出す。画面の型は RAG と同じ（会話は既定で全幅、履歴は必要なときに開く）。
 */

const ACTIVE_STATUSES = new Set<RunState["status"]>(["queued", "running"]);
/** 「停止」で止められる Run（回答の作成中と、ツールの承認待ち・回答前の確認の待ち。#805・#1839）。 */
const STOPPABLE_STATUSES = new Set<RunState["status"]>(["queued", "running", "waiting_approval", "waiting_confirmation"]);
/** 利用者の操作（承認・回答前の確認の答え）を待っている Run。次の質問は送らない。 */
const WAITING_STATUSES = new Set<RunState["status"]>(["waiting_approval", "waiting_confirmation"]);
const POLL_INTERVAL_MS = 1500;
/** 会話の一覧の取り直しの間隔（実行履歴の一覧と同じ）。 */
const THREADS_POLL_INTERVAL_MS = 5000;
const runIdOf = (run: RunState) => run.id;
/** 処理の段階の記録が無い Run（同じ参照を渡し、描画ごとに積み直さない）。 */
// 持ち主以外が送った往復の無い会話（#1928）。
const NO_SENDER_NAMES: Record<string, string> = {};
const NO_ATTACHMENTS: { ids: string[]; items: ChatAttachmentItem[] } = { ids: [], items: [] };
const NO_EXCLUDED_DOCUMENTS: NonNullable<ThreadData["excluded_documents"]> = [];
/** 会話の 1 回の取得の上限（応答が返らない取得で取り直しを止めない。#1160）。 */
const THREAD_FETCH_TIMEOUT_MS = 30_000;

/** 検索の範囲（過去の質問の編集をやめたときに戻す。#7236）。 */
interface SearchScope {
  files: FileSelection;
  includePersonal: boolean;
}

/** 会話の履歴のページ（どの Agent の一覧の offset か）。 */
interface HistoryPage {
  agentId: string;
  offset: number;
}

function isHistoryPage(value: unknown): value is HistoryPage {
  const page = value as HistoryPage;
  return (
    typeof page === "object" &&
    page !== null &&
    typeof page.agentId === "string" &&
    Number.isInteger(page.offset) &&
    page.offset >= 0
  );
}

export function ChatPage() {
  return <AgentChat />;
}

/** 業務 Agent の編集画面の「試す」の対象（#2515）。保存済みの下書きで実行し、下書きの会話だけを扱う。 */
export interface AgentTryTarget {
  agent: AgentProfile;
  /** 送信を止める（未保存の変更・無効の業務 Agent など。理由と操作は編集画面が会話の上に出す）。 */
  blocked?: boolean;
}

/**
 * チャットの会話（画面と、業務 Agent の編集画面の「試す」で共通。#2515）。`tryTarget` があれば、業務 Agent の選択と
 * 画面の見出しを出さず、その業務 Agent の下書きで実行する（会話の履歴は下書きの会話だけ。作業状態は `agentTry` に分ける）。
 */
export function AgentChat({ tryTarget }: { tryTarget?: AgentTryTarget } = {}) {
  const queryClient = useQueryClient();
  const scope = tryTarget ? "agentTry" : "chat";
  const capabilities = useCapabilities();
  const { user, hasPermission } = useAuth();
  // 会話の履歴は既定で閉じ、チャットを全幅にする（RAG 検索と同じ型。#664 / #889）。
  // lg 以上のインラインのパネルの開閉は作業状態に残す。lg 未満のモーダルの side sheet は残さない
  // （戻ったとき・再読込で画面を塞がない。workspace-state.md）。
  // 開閉の判定・シートの開閉は共通の useChatHistoryPanel（3 製品共通。#1161）。
  const [historyPanelOpen, setHistoryPanelOpen] = useWorkspaceState(scope, "historyOpen", false);
  const history = useChatHistoryPanel({
    inlineOpen: historyPanelOpen,
    onInlineOpenChange: setHistoryPanelOpen,
  });
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [agentId, setAgentId] = useWorkspaceState(scope, "agentId", "", isString);
  const [threadId, setThreadId] = useWorkspaceState<typeof scope, string | null>(
    scope,
    "threadId",
    null,
    isNullableString
  );
  // 開いている「共有された会話」（D-7303）。開いている間も、自分の会話の選択と入力は残す。
  const [sharedRef, setSharedRef] = useWorkspaceState<typeof scope, SharedChatRef | null>(
    scope,
    "sharedChat",
    null,
    isSharedChatRef
  );
  const sharedChat = tryTarget ? null : sharedRef;
  // 会話の履歴で「共有された会話」を見ているか。
  const [receivedShown, setReceivedShown] = useState(false);
  const [draft, setDraft] = useWorkspaceState(scope, "draft", "", isString);
  // 選んだファイル（RAG の Wiki 検索・Graph 検索と共有。送った後も残し、次の質問にも使う。D-7188）と、個人用の資料を
  // 使うか（#7274）。業務 Agent の「試す」では使わない。
  const [storedFiles, setSelectedFiles] = useWorkspaceState<typeof scope, FileSelection>(
    scope,
    "fileSelection",
    NO_FILE_SELECTION,
    isFileSelection
  );
  const selectedFiles = tryTarget ? NO_FILE_SELECTION : storedFiles;
  const [includePersonal, setIncludePersonal] = useWorkspaceState(scope, "includePersonalDocuments", true);
  // 検索できる個人用の資料が 1 件以上ある人だけに、切り替えを出す（RAG 検索と同じ）。読めないときも出さない。
  const personalUsage = useQuery({
    queryKey: ["personal-documents", "usage"],
    queryFn: () => request<{ searchable_files: number }>("/api/personal-documents/usage", undefined, "rag"),
    enabled: !tryTarget && hasPermission(MENU_PERMISSIONS.personalDocuments),
    retry: false,
  });
  const personalAvailable = Boolean(personalUsage.data?.searchable_files);
  const [modelChoice, setModelChoice] = useWorkspaceState(scope, "modelChoice", NO_CHAT_MODEL_CHOICE, isChatModelChoice);
  // 過去の質問の編集（3 製品共通。#7236）。下書きと同じく作業状態に置く。
  const [questionEdit, setQuestionEdit] = useWorkspaceState<typeof scope, ChatQuestionEdit | null>(
    scope,
    "questionEdit",
    null,
    isChatQuestionEdit
  );
  // 実行の詳細の「会話を開く」（`?agent_id=&thread_id=&run_id=`。#2343）から開いた会話。URL の会話を一度だけ選び（作業状態に
  // 残す）、URL からは外す（読み込み直しや戻るで、選び直した会話を URL の会話に戻さない）。
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedThreadId = searchParams.get("thread_id");
  const linkedAgentId = searchParams.get("agent_id");
  // その実行の分岐（やり直した質問。#7236）。
  const linkedRunId = searchParams.get("run_id");
  const [linkedRun, setLinkedRun] = useState<{ threadId: string; runId: string } | null>(null);
  const [appliedLink, setAppliedLink] = useState<string | null>(null);
  if (linkedThreadId && linkedThreadId !== appliedLink) {
    setAppliedLink(linkedThreadId);
    if (linkedAgentId) setAgentId(linkedAgentId);
    setThreadId(linkedThreadId);
    setSharedRef(null);
    setLinkedRun(linkedRunId ? { threadId: linkedThreadId, runId: linkedRunId } : null);
  } else if (!linkedThreadId && appliedLink) {
    // URL から外した後は、次に同じ会話を開いたときにも選び直す。
    setAppliedLink(null);
  }
  useEffect(() => {
    if (!linkedThreadId) return;
    const next = new URLSearchParams(searchParams);
    next.delete("thread_id");
    next.delete("agent_id");
    next.delete("run_id");
    setSearchParams(next, { replace: true });
  }, [linkedThreadId, searchParams, setSearchParams]);
  // 送った質問（#907）。Run の作成の応答を待たずに会話の欄の末尾へ出し、作られた Run に置き換える。
  // 作れなかったときは残して「再送信」を出す（入力を失わない）。
  const [pending, setPending] = useState<OptimisticChatMessage | null>(null);
  // 送った質問が過去の質問のやり直しなら、その編集（やり直した質問とその後を画面から外す。#7236）。
  const [pendingRetry, setPendingRetry] = useState<ChatQuestionEdit | null>(null);
  // 送った質問に添付したファイル（#2517）。再送信で同じ添付を送り、送った質問の下に出す。
  const [pendingAttachments, setPendingAttachments] = useState(NO_ATTACHMENTS);
  // 資料を選んで送り直した質問の範囲（#6057）。作れなかったときの「再送信」で、同じ範囲を送る。
  const pendingScopeRef = useRef<{ localId: string; scope: RunFileScopeBody } | null>(null);
  // この画面で送った（答えで作った）Run。回答前の確認のカードが送信の続きで出たら、確認事項の文へフォーカスを移す
  // （UX 契約 confirm-before-answer.md §7。履歴から開いた会話のカードでは移さない。#1839）。
  const [sentRunIds, setSentRunIds] = useState<ReadonlySet<string>>(() => new Set());
  const rememberSentRun = (runId: string) => setSentRunIds((current) => new Set(current).add(runId));

  // 「試す」は編集中の業務 Agent だけ（一覧を取らない。公開していなくても下書きで試せる）。
  const agents = useQuery({ queryKey: ["agents"], queryFn: agentApi.listAgents, enabled: !tryTarget });
  const usableAgents = useMemo(
    () => (agents.data?.agents ?? []).filter(isRunnableAgent),
    [agents.data]
  );
  // 業務 Agent を選んでいなければ、自分の最後の会話の業務 Agent から始める（会話が無ければ「既定」。#7352）。
  const lastThreads = useQuery({
    queryKey: ["threads", "last-agent"],
    queryFn: () => agentApi.listThreads(undefined, { limit: 20, offset: 0 }),
    enabled: !tryTarget && !agentId,
    staleTime: Infinity,
  });
  const agentUndecided = !tryTarget && !agentId && lastThreads.isPending;
  const lastAgentId = lastThreads.data?.items.find((item) => item.owned !== false)?.agent_id;
  // 開いている会話の業務 Agent が削除された・使えない（実行の詳細の「会話を開く」など。#3356）。既定の業務 Agent へ
  // 黙って切り替えず、会話は閲覧だけで出し、新しい会話を始めてもらう。
  const conversationAgentUnavailable =
    !tryTarget &&
    agents.isSuccess &&
    Boolean(agentId) &&
    Boolean(threadId) &&
    !usableAgents.some((agent) => agent.id === agentId);
  // 選んだ Agent が使えなくなっていたら、先頭の Agent にする（開いている会話が無いときだけ）。
  const selectedAgent = tryTarget
    ? tryTarget.agent
    : conversationAgentUnavailable || agentUndecided
      ? undefined
      : (usableAgents.find((agent) => agent.id === (agentId || lastAgentId)) ?? oldestCreated(usableAgents));
  const selectedAgentId = selectedAgent?.id ?? "";
  // 決まった業務 Agent は残す。残さないと、最後の会話が変わる（会話の削除・ほかのタブの質問）と、開いている会話が閉じる。
  // 会話が無いのに使えない業務 Agent が残っているときも置き換える。残すと、次の質問で作った会話が
  // 「使えない会話」になり、選択欄も固定なので抜けられない（#7715）。
  useEffect(() => {
    if (selectedAgentId && (!agentId || (!threadId && agentId !== selectedAgentId))) setAgentId(selectedAgentId);
  }, [agentId, selectedAgentId, setAgentId, threadId]);
  // 「試す」で別の業務 Agent を開いたら、前の業務 Agent の会話と書きかけの質問を持ち越さない。
  if (tryTarget && agentId !== tryTarget.agent.id) {
    setAgentId(tryTarget.agent.id);
    setThreadId(null);
    setModelChoice(NO_CHAT_MODEL_CHOICE);
    setQuestionEdit(null);
    setDraft("");
  }
  const tryBlocked = Boolean(tryTarget?.blocked);

  // 会話の履歴はサーバー側でページングする（3 製品共通。#1265）。ページは作業状態に残し、別の Agent に移ったら 1 ページ目から。
  const [historyPage, setHistoryPage] = useWorkspaceState<typeof scope, HistoryPage>(
    scope,
    "historyPage",
    { agentId: "", offset: 0 },
    isHistoryPage
  );
  const threadsOffset = historyPage.agentId === selectedAgentId ? historyPage.offset : 0;
  const setThreadsOffset = (offset: number) => setHistoryPage({ agentId: selectedAgentId, offset });
  const threadsQuery = (offset: number, query = "") => ({
    queryKey: ["threads", tryTarget ? "draft" : "published", selectedAgentId, offset, query],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      agentApi.listThreads(
        selectedAgentId,
        { limit: DEFAULT_PAGE_SIZE, offset },
        { draft: Boolean(tryTarget), query, signal }
      ),
    enabled: Boolean(selectedAgentId),
    // 終わっていない会話が見えている間だけ、状態を取り直す（別の会話へ移った後に終わったものも。#7383）。
    refetchInterval: (current: { state: { data?: ThreadsData } }) =>
      current.state.data?.items.some((item) => ACTIVE_STATUSES.has(item.last_status)) ? THREADS_POLL_INTERVAL_MS : false,
    // 次のページ・検索の結果を取得している間は、表示中のページを出したままにする。
    placeholderData: keepPreviousData,
  });
  const threads = useQuery(threadsQuery(threadsOffset));
  // 会話の検索（#7301）。語が無い間は上の一覧と同じ query（取得は 1 回）。
  const [storedSearch, setHistorySearch] = useWorkspaceState(
    scope,
    "historySearch",
    NO_CHAT_HISTORY_SEARCH,
    isChatHistorySearchState
  );
  const historySearch = storedSearch.target === selectedAgentId ? storedSearch : NO_CHAT_HISTORY_SEARCH;
  const historyThreads = useQuery(
    historySearch.query ? threadsQuery(historySearch.offset, historySearch.query) : threadsQuery(threadsOffset)
  );
  const thread = useQuery({
    queryKey: ["thread", threadId],
    queryFn: ({ signal }) =>
      agentApi.getThread(threadId ?? "", {
        // 取り直しは今出している分岐のまま（別のタブで切り替えても、読んでいる会話を入れ替えない。#7236）。
        runId: queryClient.getQueryData<ThreadData>(["thread", threadId])?.runs.at(-1)?.id,
        signal: AbortSignal.any([signal, AbortSignal.timeout(THREAD_FETCH_TIMEOUT_MS)]),
      }),
    enabled: Boolean(threadId),
    retry: false,
    // 実行中の Run があるあいだだけ取り直す（終わったら止める）。
    refetchInterval: (query) =>
      (query.state.data?.runs ?? []).some((run) => ACTIVE_STATUSES.has(run.status))
        ? POLL_INTERVAL_MS
        : false,
  });
  // 選んでいた会話が消えた（404）・読めなくなった（403）・別の Agent の会話なら、新しい会話に戻す。
  // 通信断・timeout・5xx などの一時的な失敗では戻さない（回答の作成中の取り直しが 1 回失敗しただけで、
  // 会話が消えて新しい会話になっていた）。読めていた会話はそのまま出し、取り直しを続ける。
  const threadMissing = Boolean(threadId) && thread.isError && isThreadGone(thread.error);
  const threadOfOtherAgent =
    thread.data !== undefined && selectedAgentId !== "" && thread.data.agent_id !== selectedAgentId;
  useEffect(() => {
    if (threadMissing || threadOfOtherAgent) setThreadId(null);
  }, [threadMissing, threadOfOtherAgent, setThreadId]);

  // 画面の前提（業務 Agent の一覧・開いている会話の内容）が揃うまでは、会話の欄に空の状態を出さず
  // 会話の形の Skeleton で覆い、送信を止める（messaging.md §11.7、#1153）。入力欄・新しい会話・履歴の開閉を
  // 無効にするのは業務 Agent の一覧の読み込み中だけ。会話の内容の読み込み中は入力欄に書ける
  // （書いている途中で無効にしてフォーカスと入力を失わせない。#1188）。
  // 会話の内容を読めなかった（一時的な失敗）ときも送信しない（内容の分からない会話に続けて送らない）。
  const agentsLoading = !tryTarget && (agents.isLoading || agentUndecided);
  const threadLoading = Boolean(threadId) && thread.isLoading;
  const threadFailed = Boolean(threadId) && thread.isError && !thread.data && !threadMissing;
  const prerequisitesLoading = agentsLoading || threadLoading;
  const threadRuns = threadId && !threadOfOtherAgent ? (thread.data?.runs ?? []) : [];
  // 過去の質問をやり直している間は、その質問とその後の往復を外す（#7236）。
  const retriedRunId = pending && pendingRetry?.conversationId === threadId ? pendingRetry?.turnId : null;
  const runs = turnsBeforeRetry(threadRuns, retriedRunId, runIdOf);
  // 利用者が選んだモデルは Run に保存されるので、会話の最後の質問から引き継ぐ（#7234）。
  const chatModels = useQuery({ queryKey: ["agent-chat-models"], queryFn: agentApi.listChatModels });
  const lastRun = runs.at(-1);
  const modelSelection = useChatModelSelection({
    choice: modelChoice,
    setChoice: setModelChoice,
    conversationId: threadId,
    models: chatModels.data,
    lastModelId: lastRun && ((lastRun.metadata.chat_model_id as string | undefined) ?? null),
  });
  // 「既定」で使うモデル。実行と同じく公開中の版（「試す」は下書き）のモデルで、空なら既定のテキストモデル（#7432）。
  const defaultModelId =
    (tryTarget
      ? undefined
      : selectedAgent?.versions?.find((version) => version.version === selectedAgent.published_version)?.model_id) ??
    selectedAgent?.model_id ??
    "";
  const defaultModelName = selectedAgent && agents.data?.model_display_names?.[defaultModelId];
  // 持ち主以外（system_admin）が送った往復の、送った人の表示名（#1928）。#3244 より前に system_admin が他の利用者の
  // 会話で送った往復は消さずに、送った人を添えて出す。
  const senderNames = thread.data?.sender_display_names ?? NO_SENDER_NAMES;
  // 会話で外している資料（#6057）。明示的に戻すまで、この会話の実行の RAG の検索に使わない。
  const excludedDocuments = thread.data?.excluded_documents ?? NO_EXCLUDED_DOCUMENTS;
  const viewingOwnThread = thread.data?.owned !== false;
  // 会話の添付（#2517・#7123）。
  const attachments = useAgentChatAttachments({
    id: threadId,
    attachments: threadRuns.flatMap((run) => run.attachments ?? []),
    readOnly: !viewingOwnThread,
  });
  const retry = useChatQuestionRetry({
    edit: questionEdit,
    setEdit: setQuestionEdit,
    conversationId: threadId,
    draft,
    setDraft,
    modelChoice,
    setModelChoice,
    attachments: attachments.sent,
    composerRef,
    onCancel: (edit) => {
      // 安全チェックが止めたやり直しをやめたら、元のやり取りに戻す。
      setPending((current) => (pendingRetry && current?.status === "blocked" ? null : current));
      // 検索の範囲も、編集の前に戻す。
      const previous = edit.previousExtras as SearchScope | undefined;
      if (!previous) return;
      setSelectedFiles(previous.files);
      setIncludePersonal(previous.includePersonal);
    },
  });
  // 処理の段階の終端が届いたら、回答・成果物を待たずに取り直す（#1359）。応答しない取得（取得中は interval が
  // 次を始めない）は打ち切って取り直す（#1160）。
  const refetchThread = thread.refetch;
  const refreshThread = () => refetchThread({ cancelRefetch: true, throwOnError: false });
  const running = runs.some((run) => ACTIVE_STATUSES.has(run.status));
  const waitingApproval = runs.some((run) => WAITING_STATUSES.has(run.status));
  const stoppableRun = [...runs].reverse().find((run) => STOPPABLE_STATUSES.has(run.status));
  const lastRunId = runs.at(-1)?.id;
  const lastRunStatus = runs.at(-1)?.status;

  // 会話の欄の自動スクロール（3 製品共通の useChatAutoScroll。#1161）。祖先（ページ・document）は動かさない。
  // 末尾を見ている間は新しい Run・状態の変化に合わせて末尾へ追い、上を読んでいる間は「最新へ」を出す。
  const autoScroll = useChatAutoScroll({
    contentKey: `${lastRunId ?? ""}:${lastRunStatus ?? ""}:${runs.at(-1)?.steps.length ?? 0}:${pending?.localId ?? ""}:${pending?.status ?? ""}`,
    resetKey: `${selectedAgentId}:${threadId ?? ""}`,
    empty: runs.length === 0 && !pending,
    enabled: !sharedChat,
  });

  // 評価を保存した Run を、会話の取り直しを待たずに差し替える（#774）。操作の応答の Run には見ている利用者から見た
  // 事実（実行者・待ちの操作の可否。#1954）が無いので、今の値に重ねて残す。
  function replaceRun(updated: RunState) {
    queryClient.setQueryData<ThreadData>(["thread", threadId], (current) =>
      current
        ? {
            ...current,
            runs: current.runs.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
          }
        : current
    );
  }

  /**
   * 待ちの操作（承認・再開・Agent 自身の確認への回答）を見ている利用者ができるか（#1928）。backend の `can_decide` が
   * 正本で、無い応答（古い取得）は「自分の会話で、ほかの利用者（system_admin）が送った往復」を操作できないとみなす。
   */
  const runDecidable = (run: RunState) => run.can_decide ?? !(viewingOwnThread && run.id in senderNames);

  // 会話・エージェントを切り替えるたびに進める。送信の要求中に切り替えたら、その応答で
  // 元の会話へ引き戻したり、切り替え先の送信中・失敗の表示を書き換えたりしない（send.reset() では
  // useMutation の onSuccess / onError は止まらない）。
  const viewGenerationRef = useRef(0);
  // 送信の要求中に「停止」を押したら、Run ができた直後に止める（Run の id は応答で分かる。#805）。
  // 押したときの viewGeneration を持ち、その送信の応答でだけ止める。
  const stopAfterCreateRef = useRef<number | null>(null);
  const cancel = useMutation({
    mutationFn: (runId: string) => agentApi.cancelRun(runId),
    onSuccess: (updated) => {
      // 取り直しを待たずに止めた状態を出し、ボタンを「送信」に戻す。
      replaceRun(updated);
      void queryClient.invalidateQueries({ queryKey: ["thread", updated.thread_id ?? threadId] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
    },
  });

  const send = useMutation({
    mutationFn: ({
      goal,
      requestId,
      clarificationCancel,
      attachmentIds,
      fileScope,
      parentRunId,
      modelId = modelSelection.modelId,
      personal = includePersonal,
    }: {
      goal: string;
      /** 入力欄と違うモデルで送るとき（編集の途中の送り直し。#7236）。 */
      modelId?: string;
      /** 画面の選択と違う、個人用の資料の扱いで送るとき（編集の途中の送り直し）。 */
      personal?: boolean;
      /** 質問を付ける 1 つ前の Run（新しい会話は無し。#7236）。 */
      parentRunId?: string;
      /** 過去の質問のやり直しなら、その編集（#7236）。 */
      retryFrom?: ChatQuestionEdit;
      generation: number;
      /** この送信の ID。「再送信」は同じ ID で送り、届いていた質問を二重に作らない（#7603）。 */
      requestId: string;
      clarificationCancel?: ClarificationKind;
      attachmentIds?: string[];
      /** 資料を選んで送り直す質問の範囲（#6057）か、選んだファイル（D-7188）。 */
      fileScope?: RunFileScopeBody;
    }) =>
      agentApi.createRun({
        goal,
        client_request_id: requestId,
        agent_id: selectedAgentId,
        thread_id: threadId ?? undefined,
        ...(threadId && parentRunId ? { parent_run_id: parentRunId } : {}),
        ...(modelId ? { model_id: modelId } : {}),
        ...(tryTarget ? { draft: true } : {}),
        ...(clarificationCancel ? { clarification_cancel: clarificationCancel } : {}),
        ...(attachmentIds?.length ? { attachment_ids: attachmentIds } : {}),
        ...(fileScope ? { file_scope: fileScope } : {}),
        ...(personal ? {} : { include_personal_documents: false }),
      }),
    onSuccess: (run, { generation, fileScope, retryFrom }) => {
      const stopRequested = stopAfterCreateRef.current === generation;
      if (stopRequested) stopAfterCreateRef.current = null;
      if (generation !== viewGenerationRef.current) {
        // 別の会話へ移った後の応答。Run は元の会話に残り、履歴から開ける。
        void queryClient.invalidateQueries({ queryKey: ["thread", run.thread_id] });
        void queryClient.invalidateQueries({ queryKey: ["threads"] });
        if (stopRequested) cancel.mutate(run.id);
        return;
      }
      if (run.thread_id) {
        // 作られた Run を会話に入れてから、送った質問（仮）を外す。取り直しを待たず、二重にも出さない（#907）。
        const createdThreadId = run.thread_id;
        queryClient.setQueryData<ThreadData>(["thread", createdThreadId], (current) => ({
          thread_id: createdThreadId,
          agent_id: current?.agent_id ?? run.agent_id,
          title: current?.title,
          runs: [
            ...turnsBeforeRetry(current?.runs ?? [], retryFrom?.turnId, runIdOf).filter((item) => item.id !== run.id),
            run,
          ],
          branches: current?.branches,
          // 送り直しで外した資料は、取り直しを待たずに入力欄の上の案内へ出す（#6057）。
          excluded_documents: [
            ...(current?.excluded_documents ?? []),
            ...(fileScope?.excluded ?? []).filter(
              (item) => !current?.excluded_documents?.some((kept) => kept.document_id === item.document_id),
            ),
          ],
        }));
        setThreadId(createdThreadId);
      }
      setPending(null);
      setPendingRetry(null);
      rememberSentRun(run.id);
      void queryClient.invalidateQueries({ queryKey: ["thread", run.thread_id] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      if (stopRequested) cancel.mutate(run.id);
    },
    onError: (error, { generation, goal, clarificationCancel, attachmentIds, retryFrom }) => {
      if (stopAfterCreateRef.current === generation) stopAfterCreateRef.current = null;
      // 選んだモデルが使えなくなった失敗なら、選び直しを求める（#7234）。
      void queryClient.invalidateQueries({ queryKey: ["agent-chat-models"] });
      if (generation !== viewGenerationRef.current) return;
      // 安全チェックが止めた質問は送信の失敗ではない（送り直しても同じ）。再送信を出さず、書き換えられるよう
      // 空の入力欄に質問を戻す（書き始めた次の質問は上書きしない。確認の取り消しの定型の文は戻さない。
      // messaging.md §11.3。#5191）。
      if (isGuardrailBlockedError(error)) {
        if (!clarificationCancel) {
          if (retryFrom) retry.resume(retryFrom, goal);
          else setDraft((current) => (current.trim() ? current : goal));
          attachments.putBack(pendingAttachments.items.filter((item) => attachmentIds?.includes(item.attachmentId ?? "")));
        }
        setPending((current) => (current ? withOptimisticChatStatus(current, "blocked") : current));
        return;
      }
      // 送れなかった質問は会話の欄に残し、理由と「再送信」を出す（入力欄には戻さない。#907）。
      setPending((current) => (current ? withOptimisticChatStatus(current, "failed") : current));
    },
  });

  /** 質問（`runId`）を通る分岐を出す。持ち主が切り替えたときは、会話で最後に使った分岐として残す（#7236）。 */
  const branchSwitch = useMutation({
    mutationFn: ({ threadId: id, runId, save }: { threadId: string; runId: string; save: boolean }) =>
      save ? agentApi.selectThreadBranch(id, runId) : agentApi.getThread(id, { runId }),
    onSuccess: async (data, { threadId: id, runId, save }) => {
      // 前の分岐の取り直しの応答で、切り替えた表示を戻さない。
      await queryClient.cancelQueries({ queryKey: ["thread", id] });
      queryClient.setQueryData<ThreadData>(["thread", id], data);
      if (save) focusChatBranchSwitch(runId);
    },
  });
  function switchBranch(runId: string) {
    if (!threadId || branchSwitch.isPending) return;
    // 会話の切り替えと同じ扱い（作成中の回答は、サーバー側で最後まで作る）。
    leaveThread();
    branchSwitch.mutate({ threadId, runId, save: !readOnlyThread });
  }
  // 実行の詳細から開いた質問が、今の分岐に無ければ、その質問の分岐を出す。
  const openedLinkRef = useRef<typeof linkedRun>(null);
  const showBranch = branchSwitch.mutate;
  useEffect(() => {
    if (!linkedRun || openedLinkRef.current === linkedRun) return;
    if (threadId !== linkedRun.threadId || thread.data?.thread_id !== threadId) return;
    openedLinkRef.current = linkedRun;
    if (thread.data.runs.some((run) => run.id === linkedRun.runId)) return;
    showBranch({ ...linkedRun, save: false });
  }, [linkedRun, threadId, thread.data, showBranch]);

  /** 次に送る質問を付ける所（編集した質問の前か、画面に出している最後の Run の後。#7236）。 */
  function branchPoint(edit: ChatQuestionEdit | null) {
    return edit
      ? { parentRunId: edit.parentId ?? "root", retryFrom: edit }
      : { parentRunId: threadRuns.at(-1)?.id };
  }

  function editQuestion(run: RunState, index: number) {
    retry.start({
      turnId: run.id,
      parentId: runs[index - 1]?.id ?? null,
      question: run.goal,
      attachments: run.attachments,
      modelId: run.metadata.chat_model_id as string | undefined,
      previousExtras: { files: selectedFiles, includePersonal } satisfies SearchScope,
    });
    // 検索の範囲も元の質問のものにする（#7236）。切り替えを出していない間は、個人用の資料の扱いを変えない。
    setSelectedFiles(runSelection(run));
    if (personalAvailable) setIncludePersonal(run.metadata.personal_documents_off !== true);
  }

  const decide = useMutation({
    mutationFn: ({ approval, approved }: { approval: ApprovalRequest; approved: boolean }) =>
      agentApi.decideApproval(approval.id, { approved }),
    onSuccess: (updatedRun, { approval, approved }) => {
      // 押した判断が自分の判断として残ったときだけ成功と案内する。ほかの操作者が先に判断した・実行が先に
      // 終わった承認は、backend が状態を変えずに 200 で返す（実行履歴・承認の画面と同じ。#1119 / #1138）。
      if (isOwnDecision(updatedRun, approval.id, approved, user?.login_user_id)) {
        toast.success(approved ? t("chat.approval.approved") : t("chat.approval.rejected"));
      } else {
        toast.info(t("approval.changedDuringReview"));
      }
      void queryClient.invalidateQueries({ queryKey: ["thread", threadId] });
    },
    // 失敗は Toast ではなく、その承認の枠の直下の固定の面に出す（押し直す操作なので残す。messaging.md §4.2。#6214）。
  });

  /**
   * 回答前の確認（#1839）に答える・確認せずに回答する。Agent 自身の確認は同じ回答の続きが動き、ツールの結果の
   * 確認は答えで次の回答ができる（会話の末尾に足す）。確認を終えるのは「確認せずに回答」だけで、質問を取り消すのは
   * 入力欄の「停止」（#2311）。
   */
  const decideConfirmation = useMutation({
    mutationFn: ({
      run,
      confirmation,
      action,
      answers,
    }: {
      run: RunState;
      confirmation: ConfirmationRequest;
      action: ConfirmationAction;
      answers?: ConfirmationAnswer[];
      generation: number;
    }) => agentApi.decideConfirmation(run.id, confirmation.id, { action, ...(answers ? { answers } : {}) }),
    onSuccess: (outcome, { generation }) => {
      const outcomeThreadId = outcome.run.thread_id ?? threadId;
      if (generation !== viewGenerationRef.current) {
        void queryClient.invalidateQueries({ queryKey: ["thread", outcomeThreadId] });
        void queryClient.invalidateQueries({ queryKey: ["threads"] });
        return;
      }
      queryClient.setQueryData<ThreadData>(["thread", outcomeThreadId], (current) =>
        current
          ? {
              ...current,
              runs: [
                ...current.runs
                  .filter((item) => item.id !== outcome.next_run?.id)
                  .map((item) => (item.id === outcome.run.id ? outcome.run : item)),
                ...(outcome.next_run ? [outcome.next_run] : []),
              ],
            }
          : current
      );
      rememberSentRun(outcome.run.id);
      if (outcome.next_run) rememberSentRun(outcome.next_run.id);
      autoScroll.scrollToLatest();
      void queryClient.invalidateQueries({ queryKey: ["thread", outcomeThreadId] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
    },
  });

  /**
   * 自分で質問し直す（#1954）。system_admin が自分の会話で実行して止まった Run は、持ち主には承認・回答できない（実行した
   * 人の権限で再開するため。#1928）。待たずに進めるときは、その Run を止めて、同じ質問を同じ会話で自分の権限の新しい
   * Run として送る（backend は操作した利用者を Run の利用者にする）。
   */
  const reask = useMutation({
    mutationFn: ({ run }: { run: RunState; generation: number }) =>
      STOPPABLE_STATUSES.has(run.status) ? agentApi.cancelRun(run.id) : Promise.resolve(run),
    onSuccess: (updated, { run, generation }) => {
      if (generation !== viewGenerationRef.current) {
        void queryClient.invalidateQueries({ queryKey: ["thread", run.thread_id] });
        return;
      }
      replaceRun(updated);
      setPending(createOptimisticChatMessage(run.goal));
      setPendingAttachments(NO_ATTACHMENTS);
      setPendingRetry(null);
      autoScroll.scrollToLatest();
      cancel.reset();
      send.mutate({ goal: run.goal, generation, requestId: randomUuid(), fileScope: selectionScope(selectedFiles), ...branchPoint(null) });
    },
  });

  function reaskAsSelf(run: RunState) {
    if (reask.isPending || send.isPending || branchSwitch.isPending || retry.edit || prerequisitesLoading || threadFailed || tryBlocked) return;
    reask.mutate({ run, generation: viewGenerationRef.current });
  }

  function onDecideConfirmation(
    run: RunState,
    confirmation: ConfirmationRequest,
    action: ConfirmationAction,
    answers?: ConfirmationAnswer[]
  ) {
    if (decideConfirmation.isPending || send.isPending || branchSwitch.isPending) return;
    decideConfirmation.mutate({ run, confirmation, action, answers, generation: viewGenerationRef.current });
  }

  function submit() {
    const goal = draft.trim();
    // 実行中・承認待ちのあいだは次の質問を送らない（前の回答を会話の履歴に含めるため）。
    // 実行中の Enter でも停止しない（停止はボタンだけ。buttons.md §3.1）。
    if (
      !goal ||
      !selectedAgentId ||
      tryBlocked ||
      running ||
      waitingApproval ||
      send.isPending ||
      prerequisitesLoading ||
      threadFailed ||
      branchSwitch.isPending ||
      attachments.uploading
    )
      return;
    // 送れなかったやり直しの後に書いた質問は、やり直しと同じ所に付ける（元の続きを戻さない。#7236）。
    const failed = pending && pendingRetry?.conversationId === threadId ? pendingRetry : null;
    const edit = retry.edit ?? failed;
    // 送った質問はすぐ会話の欄に出し、入力欄を空にする。回答の作成中も次の質問を書ける（#907）。
    // 添付は入力欄から外し、送った質問の下に出す（#2517）。
    const sentAttachments = attachments.take();
    setPendingAttachments(sentAttachments);
    setPending(createOptimisticChatMessage(goal));
    setPendingRetry(edit);
    setDraft("");
    retry.sent();
    // 送った質問は会話の欄の末尾に出す。上を読んでいても末尾へ戻る（messaging.md §11.1）。
    autoScroll.scrollToLatest();
    cancel.reset();
    send.mutate({
      goal,
      generation: viewGenerationRef.current,
      requestId: randomUuid(),
      attachmentIds: sentAttachments.ids,
      fileScope: selectionScope(selectedFiles),
      ...branchPoint(edit),
    });
  }

  /**
   * 確認の取り消し（#1441・#1445）。「データベースの検索は不要」「資料の検索は不要」を押すと、その文を利用者の発言として
   * 送り、その質問ではそのツールを使わずに続けさせる（入力欄の下書きは残す）。
   */
  function cancelClarification(kind: ClarificationKind) {
    const goal = t(`chat.clarificationCancel.${kind}`);
    if (!selectedAgentId || resendBlocked || prerequisitesLoading || threadFailed) return;
    setPending(createOptimisticChatMessage(goal));
    setPendingAttachments(NO_ATTACHMENTS);
    setPendingRetry(null);
    autoScroll.scrollToLatest();
    cancel.reset();
    send.mutate({
      goal,
      generation: viewGenerationRef.current,
      requestId: randomUuid(),
      clarificationCancel: kind,
      fileScope: selectionScope(selectedFiles),
      ...branchPoint(null),
    });
  }

  /**
   * 送れなかった質問を、もう一度送る（#907）。資料を選んで送り直した質問は同じ範囲で、ほかの質問は、いま入力欄に
   * 出ている「選んだファイル」で送る（見られなくなったファイルを外して送り直せる。D-7188）。送信の ID は前と同じ。
   * 質問が届いていて何も変えていなければサーバーが前の Run を返し、変えていれば新しい質問になる（#7603）。
   */
  function resend() {
    if (!pending || !selectedAgentId || resendBlocked) return;
    setPending(withOptimisticChatStatus(pending, "sending"));
    cancel.reset();
    const scoped = pendingScopeRef.current?.localId === pending.localId ? pendingScopeRef.current.scope : undefined;
    send.mutate({
      goal: pending.content,
      generation: viewGenerationRef.current,
      requestId: send.variables?.requestId ?? randomUuid(),
      clarificationCancel: send.variables?.clarificationCancel,
      ...(scoped
        ? { fileScope: scoped }
        : { attachmentIds: pendingAttachments.ids, fileScope: selectionScope(selectedFiles) }),
      ...branchPoint(pendingRetry),
    });
  }

  /**
   * 資料を選んで、同じ質問を送り直す（#6057）。通常の送信と同じ経路で会話の末尾に新しい実行を足し、RAG の資料の
   * 範囲だけを変える。「選んだ資料だけ」で選んだ資料は次の質問にも使い、ほかの資料も探す指定では選択を外す
   * （D-7188）。送れないときは理由を throw する（面の外に出る）。
   */
  function resendWithScope(goal: string, scope: RunFileScopeBody) {
    if (
      !goal.trim() ||
      !selectedAgentId ||
      !threadId ||
      composerBlocked ||
      send.isPending ||
      prerequisitesLoading ||
      threadFailed
    ) {
      throw new Error(t("chat.fileScope.unavailable"));
    }
    const message = createOptimisticChatMessage(goal);
    pendingScopeRef.current = { localId: message.localId, scope };
    setPending(message);
    setPendingAttachments(NO_ATTACHMENTS);
    setPendingRetry(null);
    // 編集の途中でも、画面に出している会話の末尾に、編集の前のモデルで足す（D-6053・#7236）。
    const modelId = retry.edit ? modelSelection.modelIdOf(retry.edit.previousModel) : modelSelection.modelId;
    const personal = (retry.edit?.previousExtras as SearchScope | undefined)?.includePersonal ?? includePersonal;
    retry.close();
    const source = threadRuns.find((run) => run.id === scope.source_run_id);
    setSelectedFiles(scope.method === "only" && source ? selectionOf(source, scope.selected) : NO_FILE_SELECTION);
    autoScroll.scrollToLatest();
    cancel.reset();
    send.mutate({
      goal,
      modelId,
      personal,
      generation: viewGenerationRef.current,
      requestId: randomUuid(),
      fileScope: scope,
      ...branchPoint(null),
    });
  }

  /** 会話で外している資料を戻す（次に送る質問から検索に使う）。 */
  async function restoreExcluded(documentIds: string[]) {
    if (!threadId) return [];
    const remaining = await agentApi.restoreThreadDocuments(threadId, documentIds, threadRuns.at(-1)?.id);
    queryClient.setQueryData<ThreadData>(["thread", threadId], (current) =>
      current ? { ...current, excluded_documents: remaining } : current,
    );
    return remaining;
  }

  function stop() {
    if (cancel.isPending) return;
    if (send.isPending) {
      stopAfterCreateRef.current = viewGenerationRef.current;
      return;
    }
    if (stoppableRun) cancel.mutate(stoppableRun.id);
  }

  /** 開いている会話（分岐）を離れる。前の会話の応答・失敗・編集を、移った先に持ち越さない。 */
  function leaveThread() {
    setSharedRef(null);
    viewGenerationRef.current += 1;
    retry.leave();
    setModelChoice(NO_CHAT_MODEL_CHOICE);
    setPending(null);
    setPendingRetry(null);
    send.reset();
    cancel.reset();
    decideConfirmation.reset();
    reask.reset();
    decide.reset();
    branchSwitch.reset();
  }

  function startNewThread() {
    // この会話で受け付けなかった質問は、新しい会話で送れるよう空の入力欄に戻す（D-7716）。
    if (pending?.status === "failed" && !send.variables?.clarificationCancel) {
      setDraft((current) => (current.trim() ? current : pending.content));
      attachments.putBack(pendingAttachments.items);
    }
    leaveThread();
    setThreadId(null);
    // 新しい会話はすぐ書き始められるよう、入力欄へフォーカスする（RAG と同じ）。
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function openThread(item: ThreadSummary) {
    const matchedRunId = item.match?.item_id;
    // lg 未満のシートは、会話を選んだら閉じる（SideSheet が開閉ボタンへフォーカスを戻す）。
    history.closeSheet();
    leaveThread();
    // 開き直した会話は、前に見ていた分岐ではなく、最後に使った分岐を出す（#7236）。
    queryClient.removeQueries({ queryKey: ["thread", item.thread_id], type: "inactive" });
    setThreadId(item.thread_id);
    // 検索で一致した質問の分岐を開く（最後に使った分岐は変えない。#7301）。
    setLinkedRun(matchedRunId ? { threadId: item.thread_id, runId: matchedRunId } : null);
  }

  // 会話を選んでいる間は、履歴を閉じていても今の会話の名前を出す（RAG と同じ。#664）。名前は会話の内容の応答のもの
  // （検索から開いた期間の外の会話は一覧に無い。#7301）。読み込み中と新しい会話は、一覧・最初の質問で補う。
  const currentThreadId = threadOfOtherAgent ? null : threadId;
  const currentThreadTitle = currentThreadId
    ? (thread.data?.title ??
      threads.data?.items.find((item) => item.thread_id === currentThreadId)?.title ??
      runs[0]?.goal)
    : undefined;

  // 会話の名前の変更・削除（3 製品共通の useChatHistoryActions。#1817）。回答の作成中・承認待ちの会話は backend が
  // 削除しない（409）ので、送信は止めず、消せた後に開いている会話の選択を外す。
  const historyActions = useChatHistoryActions({
    onRename: async (id, title) => {
      await agentApi.renameThread(id, title);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
        queryClient.invalidateQueries({ queryKey: ["thread", id] }),
      ]);
    },
    onDelete: (id) => agentApi.deleteThread(id),
    onDeleted: (item) => {
      if (item.id === currentThreadId) startNewThread();
      queryClient.removeQueries({ queryKey: ["thread", item.id] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
    },
     // 他の利用者の会話（system_admin が見る）の名前は持ち主だけが変えられる。削除は出す（#3244）。
    // 業務 Agent が使えない会話（履歴には並ばない）も、削除だけを出す（D-7699）。
    canRename: (item) =>
      !conversationAgentUnavailable &&
      historyThreads.data?.items.find((thread) => thread.thread_id === item.id)?.owned !== false,
  });

  // 会話の履歴に出す期間（最後の更新が直近 N 日。3 製品共通の文言。#2340）。
  const historyWindow = chatHistoryWindowLabels(threads.data?.history_days);
  // 一覧の行・読み込み中・失敗・0 件は 3 製品共通の ChatHistoryList（#1161）。
  const ownHistory = (
    <ChatHistoryList
      items={(historyThreads.data?.items ?? []).map((item) => ({
        id: item.thread_id,
        title: item.title,
        meta: user?.is_system_admin && item.owned === false
          ? // system_admin が見る他の利用者の会話には、利用者の表示名を添える（#1889）。
            t("chat.threads.owner", {
              meta: `${formatTime(item.updated_at)}・${t("chat.threads.turns", { count: item.run_count })}`,
              name: item.actor_display_name || deletedUserLabel(),
            })
          : `${formatTime(item.updated_at)}・${t("chat.threads.turns", { count: item.run_count })}`,
        badge:
          item.last_status === "completed" ? undefined : (
            <StatusBadge variant={runStatusView(item.last_status).variant} label={t(`chat.status.${item.last_status}`)} />
          ),
        match: item.match,
      }))}
      search={{
        value: historySearch.query,
        onSearch: (query) => setHistorySearch({ target: selectedAgentId, query, offset: 0 }),
        disabled: !selectedAgentId,
      }}
      stale={historyThreads.isPlaceholderData}
      currentId={sharedChat ? null : currentThreadId}
      onSelect={(item) => {
        const thread = historyThreads.data?.items.find((candidate) => candidate.thread_id === item.id);
        if (thread) openThread(thread);
      }}
      // 業務 Agent の一覧の読み込み中は会話の一覧をまだ取得できない。一覧の形だけを出す（#1153）。
      waiting={agentsLoading}
      loading={historyThreads.isLoading}
      error={historyThreads.isError && !historyThreads.data ? historyThreads.error : null}
      onRetry={() => void historyThreads.refetch()}
      retrying={historyThreads.isFetching}
      labels={{
        list: t("chat.threads.title"),
        loading: t("chat.threads.loading"),
        error: t("chat.threads.loadFailed"),
        retry: t("common.retry"),
        // 期間で絞った一覧の 0 件は期間を含めた文（3 製品共通。#2340）。
        empty: historyWindow?.empty ?? t("chat.threads.empty"),
      }}
      testIds={{
        skeleton: "chat-threads-skeleton",
        loading: "chat-threads-loading",
        error: "chat-threads-error",
        list: "chat-thread-list",
        pagination: "chat-threads-pagination",
        noMatch: "chat-threads-no-match",
      }}
      renderActions={historyActions.renderActions}
      renderEditor={historyActions.renderEditor}
      // 会話が減って今のページが空になったら、共通の OffsetPagination が最後のページへ戻す（#1265 / #1266）。
      pagination={
        historyThreads.data
          ? {
              type: "offset",
              offset: historyThreads.data.offset,
              limit: DEFAULT_PAGE_SIZE,
              total: historyThreads.data.total,
              count: historyThreads.data.items.length,
              onPageChange: (_page, nextOffset) =>
                historySearch.query
                  ? setHistorySearch({ ...historySearch, offset: nextOffset })
                  : setThreadsOffset(nextOffset),
              ariaLabel: t("chat.threads.pagination"),
            }
          : undefined
      }
    />
  );
  // 「試す」の会話は共有しない（下書きの業務 Agent の会話）。
  const historyContent = tryTarget ? ownHistory : (
    <ChatHistoryTabs
      api={chatSharingApi}
      sharedChat={sharedChat}
      onSelect={(chat) => {
        setSharedRef(chat);
        history.closeSheet();
      }}
      onReceivedShownChange={setReceivedShown}
      seesAllUsers={user?.is_system_admin}
    >
      {ownHistory}
    </ChatHistoryTabs>
  );

  // system_admin が他の利用者の会話を開いているときは閲覧だけ（#3244）。入力欄・確認への回答・評価・名前の変更を
  // 出さず、閲覧だけの案内を出す（停止・削除・承認の判断はできる）。会話の内容の読み込み中は一覧の値で決める
  // （入力欄が一瞬出て消えないように）。
  const listedOwned = threads.data?.items.find((item) => item.thread_id === currentThreadId)?.owned;
  const readOnlyThread =
    conversationAgentUnavailable ||
    (Boolean(currentThreadId) && (thread.data?.owned ?? listedOwned) === false);
  // 業務 Agent が削除された・使えない自分の会話は、質問はできないが、ダウンロードと削除はできる（D-7699）。
  const ownUnavailableThread = conversationAgentUnavailable && thread.data !== undefined && viewingOwnThread;
  // 分岐の切り替えの間は送らない（切り替える前の分岐に付けない。#7236）。
  const composerBlocked = running || waitingApproval || tryBlocked || branchSwitch.isPending;
  // 編集中は入力欄のモデルが編集する質問のものなので、再送信・確認の取り消し・質問し直しで送らない（#7236）。
  const resendBlocked = composerBlocked || send.isPending || retry.edit !== null;
  const fileScope: FileScopeActions = {
    excluded: excludedDocuments,
    resend: resendWithScope,
    restore: restoreExcluded,
  };
  // 送信と停止は同じボタン。送信の要求中・回答の作成中・承認待ちは同じ位置で「停止」になる（buttons.md §3.1、#805）。
  const stoppable = send.isPending || Boolean(stoppableRun);
  // 会話の業務 Agent は、最初の質問を送った時から変えない（D-7715）。会話を作れなければ、また選べる。
  const targetLocked = Boolean(threadId) || send.isPending;

  const targetSelector = (<>

            {agents.isLoading ? (
              // ツールバーの欄には欄の形（compact の 1 行・sm の高さ）だけを置き、経過時間は会話の領域の先頭に
              // 1 つだけ出す（狭いツールバーの欄に読み込みの表示を入れない。#4649）。
              <FieldSkeleton searchable fieldLabel={false} size="sm" testId="chat-agents-loading" />
            ) : agents.isError ? (
              // 読めなかったときは会話の欄を出さず（空の状態を出さない）、ここに失敗と再試行を出す（#1153）。
              // 対象の一覧の読み取りの失敗は、3 製品で同じ領域の失敗の表示（「詳細」は閉じる。messaging.md §11.7。#5929）。
              <ApiErrorState
                error={agents.error}
                fallback={t("common.error.load")}
                testId="chat-agents-error"
                onRetry={() => void agents.refetch()}
                retrying={agents.isFetching}
                retryLabel={t("common.retry")}
              />
            ) : usableAgents.length === 0 ? (
              <EmptyState title={t("chat.agent.empty")} />
            ) : (
              // 画面の対象を決める主な選択欄（RAG の検索・回答プロファイルと同じ形）。
              <TargetSelectField
                id="chat-agent"
                placement="composer"
                required
                label={t("chat.agent.label")}
                value={selectedAgentId}
                // 開いている会話の業務 Agent が使えず、選んでいないとき（#3356）に出す。
                placeholder={t("chat.agent.placeholder")}
                targets={usableAgents.map(agentTarget)}
                disabled={targetLocked}
                helper={targetLocked ? t("chat.agent.lockedHint") : undefined}
                onValueChange={(value) => {
                  leaveThread();
                  setAgentId(value);
                }}
              />
            )}

  </>);

  // lg 未満は上端の行を 1 段にするので、業務 Agent を変えられない間（D-7715）は会話名だけを出し、
  // 業務 Agent は「設定」の先頭に移す（#7676）。一覧を読めないときの失敗と再試行は、上端の行に残す。
  const agentInSettings =
    !history.inline && !tryTarget && targetLocked && (agents.isLoading || usableAgents.length > 0);
  // 業務 Agent の「試す」は、「AI 活用」の権限が無くても使える（#7350）。
  const templatesAvailable = hasPermission(MENU_PERMISSIONS.questionTemplates);
  const share = useChatShare({
    api: chatSharingApi,
    conversationId: currentThreadId,
    turnId: lastRunId ?? null,
    disabled: stoppable || branchSwitch.isPending,
  });
  // 出す設定が無ければ、lg 未満では「設定」を置かない。lg 以上は行を畳まないので、いつも渡す。
  const composerSettings =
    history.inline || agentInSettings || templatesAvailable || personalAvailable || modelSelection.options.length > 0 || modelSelection.unavailable
      ? {
          summary: chatModelSummary(modelSelection, defaultModelName),
          attention: modelSelection.unavailable,
          content: (
            <>
              {agentInSettings ? targetSelector : null}
              <div className="flex flex-wrap items-start gap-x-block gap-y-action">
                {templatesAvailable ? (
                  <QuestionTemplatePicker
                    api={questionTemplatesApi}
                    product="agent"
                    value={draft}
                    onInsert={setDraft}
                    textareaRef={composerRef}
                    disabled={agentsLoading}
                  />
                ) : null}
                <ChatModelSelect selection={modelSelection} defaultModelName={defaultModelName} disabled={stoppable} />
                {personalAvailable ? (
                  <PersonalDocumentsSwitch checked={includePersonal} onChange={setIncludePersonal} disabled={stoppable} />
                ) : null}
              </div>
            </>
          ),
        }
      : null;
  const removable = ownUnavailableThread && currentThreadId ? { id: currentThreadId, title: currentThreadTitle ?? "" } : null;

  // 業務 Agent の読み込み中も会話の領域を描く（寸法を予約し、読み込み後に現れて押し下げない。#1153）。
  const chatLayout =
    agentsLoading || selectedAgentId || conversationAgentUnavailable ? (
      // 骨格（履歴のパネル・シート、会話の領域の上端の行・会話の欄・入力欄の領域）は 3 製品共通の ChatLayout（#1161）。
      <ChatAttachmentProvider attachments={attachments.conversation}>
      <ChatLayout
        targetSelector={tryTarget || agentInSettings ? undefined : targetSelector}
        embedded={Boolean(tryTarget)}
        history={history}
        historyTitle={t("chat.threads.title")}
        historyCloseLabel={t("chat.threads.close")}
        historyCaption={historySearch.query && !receivedShown ? historyWindow?.searching : historyWindow?.caption}
        historyContent={historyContent}
        historyToggleDisabled={agentsLoading}
        label={t("chat.conversation")}
        // 会話を選んでいる間は、履歴を閉じていても今の会話の名前を出す（RAG と同じ。#664）。
        conversationTitle={currentThreadId ? currentThreadTitle : null}
        conversationTitleLoading={Boolean(currentThreadId)}
        download={
          // 他の利用者の会話と「試す」では出さない（持ち主だけ。#7302）。空の会話・回答の作成中は押せない。
          (readOnlyThread && !ownUnavailableThread) || tryTarget
            ? null
            : {
                disabled: !currentThreadId || !lastRunId || stoppable || branchSwitch.isPending,
                onDownload: (format) => agentApi.exportThread(currentThreadId ?? "", lastRunId ?? "", format),
              }
        }
        remove={
          // 会話の履歴に並ばないので、履歴の行と同じ「削除」を上端の行に出す（D-7699）。
          removable && { button: historyActions.renderActions(removable), action: historyActions.deleteAction(removable) }
        }
        share={
          // 自分の会話だけ。押せない間は「ダウンロード」と同じ。
          readOnlyThread || tryTarget || !hasPermission(CAPABILITY_PERMISSIONS.chatShare) ? null : share
        }
        newConversation={{
          label: t("chat.threads.new"),
          onClick: () => {
            // 新しい会話は検索の結果に無いので、普通の一覧に戻して見せる（#7301）。
            setHistorySearch(NO_CHAT_HISTORY_SEARCH);
            startNewThread();
          },
          disabled: agentsLoading,
        }}
        logLabel={t("chat.messages")}
        logRef={autoScroll.logRef}
        latest={{
          visible: autoScroll.showLatest,
          label: t("chat.latest"),
          onClick: () => autoScroll.scrollToLatest("smooth"),
        }}
        composer={
          <>
            {/* 入力欄の領域（入力欄と送信 / 停止）は 3 製品共通の ChatComposer（#1161）。送信と停止は同じボタンで、
                送信の要求中・回答の作成中・承認待ちは同じ位置で「停止」になる（buttons.md §3.1、#805）。
                IME の変換を確定する Enter では送信しない（#459）。Shift+Enter は改行。
                業務 Agent の一覧の読み込み中は書けない（書いた文字は作業状態に残す。#1153）。
                会話の内容の読み込み中は書けて、送信だけを止める（#1188）。 */}
            {readOnlyThread ? (
              // 閲覧だけの会話（#3244）。入力欄の代わりに 3 製品共通の ChatReadOnlyNotice を出し、回答の作成中・
              // 承認待ちなら停止だけを置く。
              <>
                {agentInSettings ? <ChatComposerSettings content={targetSelector} /> : null}
                <ChatReadOnlyNotice
                  // 業務 Agent が削除された・使えない会話（#3356）は、その理由と続け方を出す。
                  labels={
                    conversationAgentUnavailable
                      ? { title: t("chat.agentUnavailable.title"), message: t(ownUnavailableThread ? "chat.agentUnavailable.ownMessage" : "chat.agentUnavailable.message") }
                      : undefined
                  }
                  testIdPrefix={conversationAgentUnavailable ? "chat-agent-unavailable" : undefined}
                  onStop={stoppable ? stop : undefined}
                  stopping={cancel.isPending}
                  footer={
                    cancel.error ? (
                      <ApiErrorBanner error={cancel.error} fallback={t("chat.stopFailed")} testId="chat-stop-error" />
                    ) : null
                  }
                />
              </>
            ) : (
              <ChatComposer
                id="chat-composer"
                textareaRef={composerRef}
                value={draft}
                onValueChange={setDraft}
                onSubmit={submit}
                onStop={stop}
                running={stoppable}
                submitBlocked={composerBlocked || threadLoading || threadFailed || modelSelection.unavailable}
                settings={composerSettings}
                options={
                  <SelectedFiles
                    selection={selectedFiles}
                    onChange={setSelectedFiles}
                    disabled={stoppable}
                    onEmpty={() => composerRef.current?.focus()}
                  />
                }
                disabled={agentsLoading}
                label={t("chat.composer.label")}
                placeholder={t("chat.composer.placeholder")}
                narrowPlaceholder={t("chat.composer.narrowPlaceholder")}
                sendLabel={t("chat.send")}
                stopLabel={t("chat.stop")}
                sendTestId="chat-send"
                // 会話の添付（#2517。運用設定で有効な製品だけ）。
                attachments={attachments.composer}
                // 選んだ業務 Agent が削除されたスキルを選んでいる（#5342）。送信は止めず、実行が失敗しうることを
                // 送信の前に入力欄の上で示す（業務 Agent の一覧の unavailable_skill_ids。#5412）。
                notices={
                  <>
                  <CombinedBanner items={[retry.notice]} />
                  {/* 会話で外している資料（#6057）。新しく打つ質問にも使わないので、送る前に分かる場所に出す。
                      編集している間は、編集する質問より後で外した資料を出さない（送ると、その分岐の値が出る。#7236）。 */}
                  <ExcludedSources
                    items={(retry.edit ? [] : excludedDocuments).map((item) => ({ id: item.document_id, name: item.file_name }))}
                    labels={{
                      notice: t("fileReview.excludedNotice", { count: excludedDocuments.length }),
                      open: t("fileReview.excludedOpen"),
                      title: t("fileReview.excludedTitle", { count: excludedDocuments.length }),
                      help: t("fileReview.excludedHelp"),
                      restore: t("fileReview.restoreOne"),
                      restoreAll: t("fileReview.restoreAll"),
                      close: t("fileReview.close"),
                      error: t("fileReview.error"),
                    }}
                    onRestore={async (ids) => {
                      try {
                        await restoreExcluded(ids);
                      } catch (error) {
                        throw new Error(apiErrorMessage(error, t("fileReview.error")), { cause: error });
                      }
                    }}
                    testId="chat-excluded-sources"
                  />
                  <CombinedBanner
                    items={[
                      selectedAgent?.unavailable_skill_ids?.length
                        ? {
                            id: "skills-unavailable",
                            severity: "warning",
                            title: t("chat.agentSkillUnavailable.title"),
                            testId: "chat-agent-skills-unavailable",
                            children: t("chat.agentSkillUnavailable.message", {
                              skills: selectedAgent.unavailable_skill_ids.join("、"),
                            }),
                          }
                        : null,
                    ]}
                  />
                  </>
                }
                footer={
                  <>
                    {cancel.error ? (
                      // 停止の失敗は入力欄の下に出す（3 製品で同じ ApiErrorBanner。#1161）。
                      <ApiErrorBanner error={cancel.error} fallback={t("chat.stopFailed")} testId="chat-stop-error" />
                    ) : null}
                  </>
                }
              />
            )}
          </>
        }
        {...(sharedChat ? sharedChatLayoutProps(sharedChat) : {})}
      >
        {sharedChat ? (
          <SharedChatContent<ThreadData> api={chatSharingApi} chat={sharedChat}>
            {(data) => <SharedThread thread={data} />}
          </SharedChatContent>
        ) : (<>
        {threadLoading && !pending ? (
          // 会話の内容の読み込み中は文言と経過時間を出し、会話の形の Skeleton で寸法を予約する（3 製品で同じ。#1153）。
          <TimedLoadingState label={t("chat.loading")} testId="chat-thread-loading">
            {/* 会話の欄は最新へ自動でスクロールする。375px でも先頭の文言と経過時間が見える高さ（1 組）にする（#4649）。 */}
            <ChatSkeleton turns={1} />
          </TimedLoadingState>
        ) : agentsLoading ? (
          // 業務 Agent の一覧の読み込み中は空の状態を出さず、会話の領域の先頭に経過時間を 1 つだけ出し、
          // 会話の形の Skeleton で寸法を予約する（ツールバーの欄は形だけ。#1153・#4649）。
          <TimedLoadingState label={t("chat.agent.loading")} testId="chat-conversation-loading">
            {/* 読み込み後は短い空の状態。先頭の文言と経過時間が見える高さ（1 組）にする。 */}
            <ChatSkeleton turns={1} testId="chat-conversation-skeleton" />
          </TimedLoadingState>
        ) : threadFailed ? (
          // 会話を読めなかった（一時的な失敗）。選んだ会話のまま、理由と再試行を出す。
          // 会話の内容の読み取りの失敗は、3 製品で同じ領域の失敗の表示（「詳細」は閉じる。messaging.md §11.7。#5937）。
          <ApiErrorState
            error={thread.error}
            fallback={t("chat.loadFailed")}
            testId="chat-thread-error"
            onRetry={() => void thread.refetch()}
            retrying={thread.isFetching}
            retryLabel={t("common.retry")}
          />
        ) : runs.length === 0 && !pending ? (
          <EmptyState
            title={tryTarget ? t("agent.try.empty.title") : t("chat.empty.title")}
            hint={tryTarget ? t("agent.try.empty.hint") : t("chat.empty.hint")}
          />
        ) : (
          runs.map((run, index) => (
            <RunChatTurn
              key={run.id}
              run={run}
              questionActions={
                <ChatQuestionActions
                  turnId={run.id}
                  // 確認への答え・確認の取り消しの文は質問ではないので、編集しない。
                  onEdit={
                    readOnlyThread || !capabilities.operateRuns || responseRecord(run) || cancelledClarificationKinds(run).length
                      ? undefined
                      : () => editQuestion(run, index)
                  }
                  editDisabled={composerBlocked || send.isPending || threadLoading || threadFailed}
                  previousId={thread.data?.branches?.[run.id]?.previous_run_id}
                  nextId={thread.data?.branches?.[run.id]?.next_run_id}
                  onSwitch={switchBranch}
                  switchDisabled={branchSwitch.isPending}
                  error={
                    branchSwitch.error &&
                    [
                      thread.data?.branches?.[run.id]?.previous_run_id,
                      thread.data?.branches?.[run.id]?.next_run_id,
                    ].includes(branchSwitch.variables?.runId) ? (
                      <ApiErrorBanner error={branchSwitch.error} fallback={t("chat.loadFailed")} />
                    ) : null
                  }
                />
              }
              // 取り消しの操作は、利用者の答えを待っている最後の回答だけに出す（送信中・実行中は押せない）。
              latest={index === runs.length - 1 && !pending}
              // 閲覧だけの会話（#3244）では、確認への回答・確認の取り消しの操作・評価を出さない。
              readOnly={readOnlyThread}
              downloadable={(!readOnlyThread || ownUnavailableThread) && !tryTarget}
              cancelDisabled={resendBlocked || threadLoading || threadFailed}
              onCancelClarification={cancelClarification}
              confirmationDisabled={
                send.isPending ||
                branchSwitch.isPending ||
                threadLoading ||
                threadFailed ||
                // Agent 自身の確認への答えは Run の利用者の権限で再開するので、自分の会話でも、ほかの利用者
                // （system_admin）が送った往復には答えない（承認と同じ。backend も 404。#1928）。
                (!runDecidable(run) && pendingConfirmation(run)?.source === "agent")
              }
              confirmationBusy={
                decideConfirmation.isPending && decideConfirmation.variables?.run.id === run.id
                  ? clarificationBusyAction(decideConfirmation.variables.action)
                  : null
              }
              confirmationError={
                decideConfirmation.variables?.run.id === run.id ? decideConfirmation.error : null
              }
              onDecideConfirmation={onDecideConfirmation}
              // 入力欄に次の質問を書き始めていたら、その位置を奪わない。
              confirmationAutoFocus={sentRunIds.has(run.id) && !draft.trim()}
              // 持ち主以外（system_admin）が送った往復は、送った人の表示名を質問に添える（#1928）。
              sender={
                run.id in senderNames
                  ? t("chat.sender", { name: senderNames[run.id] || deletedUserLabel() })
                  : undefined
              }
              // 承認したツールは Run の利用者の権限で実行するため、自分の会話でも、ほかの利用者（system_admin）が
              // 送った往復の承認は判断しない（backend も 404。#1928）。
              canDecide={capabilities.decideApprovals && runDecidable(run)}
              // 自分では操作できない待ちは、待っている相手（実行した system_admin）を出し、自分で質問し直せる（#1954）。
              waitingFor={
                !runDecidable(run) && WAITING_STATUSES.has(run.status)
                  ? run.executor_display_name || senderNames[run.id] || deletedUserLabel()
                  : undefined
              }
              onReask={capabilities.operateRuns && !readOnlyThread ? () => reaskAsSelf(run) : undefined}
              reaskBusy={reask.isPending && reask.variables?.run.id === run.id}
              reaskDisabled={
                reask.isPending ||
                send.isPending ||
                branchSwitch.isPending ||
                retry.edit !== null ||
                threadLoading ||
                threadFailed
              }
              reaskError={reask.variables?.run.id === run.id ? reask.error : null}
              // 評価は会話の持ち主が付け、評価した人を残す（#774。system_admin も他の利用者の回答には付けない。#3244）。
              canRate={capabilities.operateRuns && !readOnlyThread}
              deciding={decide.isPending}
              // 判断を送れなかった承認がこの往復でまだ待ちのときだけ、その失敗を渡す（#6214）。
              decideError={
                decide.error &&
                run.approvals.some(
                  (approval) => approval.id === decide.variables?.approval.id && approval.status === "pending",
                )
                  ? decide.error
                  : null
              }
              onDecide={(approval, approved) => decide.mutate({ approval, approved })}
              onFeedbackSaved={replaceRun}
              fileScope={fileScope}
              onProgressTerminal={refreshThread}
            />
          ))
        )}
        {pending ? (
          <PendingTurn
            message={pending}
            attachments={pendingAttachments.items}
            // 予備の文は送信の失敗の文（Run の失敗の文は、Run が失敗したときだけに使う。#6214）。
            errorMessage={send.error ? apiErrorMessage(send.error, t("chat.sendFailedHint")) : null}
            resendDisabled={resendBlocked}
            onResend={resend}
          />
        ) : null}
        </>)}
      </ChatLayout>
      </ChatAttachmentProvider>
    ) : null;

  if (tryTarget) return chatLayout;

  return (
    <div className="flex min-h-full shrink-0 flex-col lg:h-full lg:min-h-0">
      <PageHeader title={t("chat.title")} subtitle={t("chat.subtitle")} />
      <PageBody className="flex min-h-0 flex-1 flex-col gap-block">


        {chatLayout ??
          (agents.isError ? (
            targetSelector
          ) : (
            // 使える業務 Agent が無い案内は会話の欄の外に単独で出る。灰色の地に直接置かず、白い箱に入れる
            // （チャットで同じ形。#6248）。
            <Card>
              <CardContent>{targetSelector}</CardContent>
            </Card>
          ))}
      </PageBody>
    </div>
  );
}

function RunChatTurn({
  run,
  questionActions,
  latest,
  readOnly,
  downloadable,
  cancelDisabled,
  onCancelClarification,
  confirmationDisabled,
  confirmationBusy,
  confirmationError,
  onDecideConfirmation,
  confirmationAutoFocus,
  canDecide,
  canRate,
  deciding,
  decideError,
  onDecide,
  onFeedbackSaved,
  fileScope,
  onProgressTerminal,
  sender,
  waitingFor,
  onReask,
  reaskBusy,
  reaskDisabled,
  reaskError,
}: {
  run: RunState;
  /** 質問の下の操作（編集してやり直す・分岐の切り替え。#7236）。 */
  questionActions: ReactNode;
  /** 持ち主以外（system_admin）が送った往復の、送った人の表示（翻訳済み。#1928）。 */
  sender?: string;
  /**
   * 自分では操作できない待ち（system_admin が実行した Run の承認・Agent 自身の確認。#1928）の、待っている相手の表示名。
   * 指定すると承認・確認の操作を出さず、待っている相手と「自分で質問し直す」を出す（#1954）。
   */
  waitingFor?: string;
  /** 自分で質問し直す（同じ質問を自分の権限の新しい Run で送る。実行の権限が無ければ無し）。 */
  onReask?: () => void;
  reaskBusy: boolean;
  reaskDisabled: boolean;
  reaskError: unknown;
  /** 会話の最後の往復か（確認の取り消しの操作を出すのは最後の回答だけ）。 */
  latest: boolean;
  /** 閲覧だけの会話（他の利用者の会話。#3244）。確認への回答と確認の取り消しの操作を出さない。 */
  readOnly: boolean;
  /** 回答の「ダウンロード」を出す（自分の会話。業務 Agent の「試す」では出さない。#7302）。 */
  downloadable: boolean;
  cancelDisabled: boolean;
  onCancelClarification: (kind: ClarificationKind) => void;
  /** 回答前の確認のカードを操作できない（送信中・会話の読み込み中）。 */
  confirmationDisabled: boolean;
  /** この往復の確認で処理中の操作。 */
  confirmationBusy: ClarificationBusyAction | null;
  confirmationError: unknown;
  /** 確認のカードが出たときに確認事項の文へフォーカスを移すか（この画面で送った往復）。 */
  confirmationAutoFocus: boolean;
  onDecideConfirmation: (
    run: RunState,
    confirmation: ConfirmationRequest,
    action: ConfirmationAction,
    answers?: ConfirmationAnswer[]
  ) => void;
  canDecide: boolean;
  canRate: boolean;
  deciding: boolean;
  /** この往復の承認・却下を送れなかった失敗（無ければ null）。承認の枠の直下に出す（#6214）。 */
  decideError: unknown;
  onDecide: (approval: ApprovalRequest, approved: boolean) => void;
  onFeedbackSaved: (run: RunState) => void;
  /** 資料を選んで送り直す操作（#6057）。 */
  fileScope: FileScopeActions;
  /** 処理の段階の終端が届いた（回答・成果物を待たずに取り直す）。 */
  onProgressTerminal: () => void;
}) {
  const answer = answerText(run.artifacts);
  const ratable = run.status === "completed" && Boolean(answer) && run.ratable !== false;
  const scopeSummary = runFileScope(run);
  // 「選んだファイル」の質問は、送り直しと違う文にする（D-7188）。
  const scopeLabel =
    scopeSummary && (run.metadata.file_scope as { source_run_id?: unknown }).source_run_id
      ? fileScopeLabel(t, scopeSummary)
      : scopeSummary && t("fileScope.chatRecord", { count: scopeSummary.selected });
  // 回答の根拠（AI に渡した根拠・回答で引用した根拠。RAG 検索と同じ塊。#2328）。
  const evidence = useMemo(() => runAnswerEvidence(run.artifacts), [run.artifacts]);
  const toolTables = runToolResults(run);
  // 業務 Agent が記録した出力の項目（#2549）。
  const outputTable = useMemo(() => runOutputTable(run), [run]);
  // ツールが作ったファイル（#5837）。
  const files = useMemo(() => runFileArtifacts(run.artifacts), [run.artifacts]);
  const pendingApprovals = run.approvals.filter((approval) => approval.status === "pending");
  // 添付を使わなかった・一部だけ使ったこと（3 製品で同じ知らせ。#7123）。同じ回答の案内の枠を増やさないよう、
  // 失敗・出力の欠落・待ちの案内があればその枠の項目にし、無ければ承認の枠の場所に出す（messaging.md §3.4.3）。
  const attachmentNotice = chatAttachmentNoticeItem(run.attachment_notices);
  const missingOutput = !outputTable && outputMissing(run);
  // 回答の確認事項（回答の対応のバッジと、確かめた条件・確認待ちの質問・業務ガイド。#1286・#2361）。作成中は出さない。
  const review = ACTIVE_STATUSES.has(run.status) ? null : answerReview(run.artifacts);
  // 確認の取り消し（#1441・#1445）。取り消した往復には補足の文を、利用者の答えを待っている最後の回答には操作を出す。
  const cancelledKinds = cancelledClarificationKinds(run);
  // 回答前の確認（#1839）。答えていない確認は最後の往復だけにカードで出し、答えた内容は利用者の側に残す。
  // 自分では答えられない Agent 自身の確認（system_admin が実行した Run。#1928）はカードを出さない（#1954）。
  const latestConfirmation = latest && !readOnly ? pendingConfirmation(run) : null;
  const confirmation =
    waitingFor !== undefined && latestConfirmation?.source === "agent" ? null : latestConfirmation;
  const toolConfirmationKind: ClarificationKind | null =
    confirmation && confirmation.source !== "agent" ? confirmation.source : null;
  const response = responseRecord(run);
  const agentRecords = agentConfirmationRecords(run);
  // 確認の取り消し（「データベースの検索は不要」など）は、カードの確認事項の種類ならカードの操作に置く。
  const cancelKinds = (
    latest && !readOnly && run.status === "completed" ? pendingClarificationKinds(run.artifacts) : []
  ).filter((kind) => kind !== toolConfirmationKind);
  // 処理の経過（3 製品共通のイベント。#1359）は Run の trace（span の木。#3226）の投影。span は共通の span の表にあり
  // （案 A）、Run の trace の API を実行中は読み直す（承認待ちの間も続ける）。読み出しが失敗・応答しない間は前の内容を
  // 残して「接続を確認しています」を出す（#1160）。
  const stoppable = STOPPABLE_STATUSES.has(run.status);
  const traceLabels = useTraceDetailsLabels();
  const progress = useRunTraceProgress(run, { active: stoppable });
  const legacyProgress = progress.legacy;
  // 処理の経過で先に終わりが届いたら、回答・成果物を会話の取り直しを待たずに取りに行く（会話の取得で終わった Run を
  // 開いたときは取り直さない）。
  const progressTerminal = progress.terminal;
  useEffect(() => {
    if (progressTerminal && stoppable) onProgressTerminal();
    // 終わりが届いたときに 1 回だけ取り直す（stoppable・関数の変化では動かさない）。
  }, [progressTerminal]);
  const failure = runFailure(run, progress.steps, "chat");
  // ツールの行に、Run の step の表の結果を中身として結ぶ（実行の詳細と同じ対応。#2294）。結果は会話の取り直し
  // （実行中は 1.5 秒ごと・終わったとき）で届く。
  const progressSteps = progress.steps;
  const progressEvents = progress.events;
  const stepsWithDetails = useMemo(
    () => runProgressSteps(run, progressEvents, progressSteps, toolProgressTable),
    [progressEvents, progressSteps, run]
  );

  // 確認の問いだけの本文は、同じ問いのカードを出す間は重ねない。カードが消えた後は、何を聞いたかを本文で残す（#7678）。
  const originalBody = answer && !(confirmation && isConfirmationOnly(run.artifacts)) ? (
<ChatAnswerBody
            testId={`chat-answer-body-${run.id}`}
            actions={
              downloadable && run.thread_id && run.status === "completed" ? (
                <ChatDownloadMenu
                  scope="answer"
                  onDownload={(format) => agentApi.exportRun(run.thread_id ?? "", run.id, format)}
                />
              ) : undefined
            }
          >
            <RunAnswerText runId={run.id} text={answer} evidence={evidence} headingLevel={4} testId={`chat-answer-${run.id}`} />
          </ChatAnswerBody>
  ) : null;
  return (
    // 1 往復の入れ物（質問の吹き出し・回答の枠）は 3 製品共通の ChatTurn / ChatAnswer（#1161）。
    <ChatTurn
      question={run.goal}
      questionSender={sender}
      questionAttachments={chatAttachmentItems(run.attachments)}
      attachmentsLabel={t("chat.attachments.list")}
      // カードで答えて作った往復は、質問の吹き出しの代わりに「回答前に確認した内容」を出す（#1839）。
      userContent={
        response ? <ConfirmationRecordBubble record={response} testId={`chat-confirmation-record-${run.id}`} /> : undefined
      }
      questionActions={questionActions}
      testId={`chat-turn-${run.id}`}
    >
      {/* 資料を選んで送り直した質問の資料の範囲（#6057）。同じ質問が並ぶ理由と、どの範囲で答えたかを残す。 */}
      {scopeLabel ? (
        <p
          className="ml-auto flex w-fit max-w-[85%] items-start gap-text text-xs text-fg-muted"
          data-testid="chat-file-scope"
        >
          <span className="pr-icon-line"><FileSearch size={14} aria-hidden="true" /></span>
          <span>{scopeLabel}</span>
        </p>
      ) : null}
      {agentRecords.map((record) => (
        // Agent 自身の確認に答えた内容は、同じ往復の利用者の側に残す（回答の枠の上）。
        <ConfirmationRecordBubble key={record.key} record={record} testId={`chat-confirmation-record-${record.key}`} />
      ))}
      <ChatAnswer live progress={<>
        <TaskSteps run={run} active={stoppable} />
        {/*
          処理の段階（考えている・ツールの呼び出し・承認待ち・回答の作成。#1147）。共通のイベントの配信で更新し（#1359）、
          完了後は回答の上に「処理の経過（N ステップ・M 秒）」を閉じて出す（実行中は開く。#2096 / #2121 / #2265。共有の ChatProgress。
          3 製品で同じ。#1145）。
        */}
        {/* 経過時間は Run の作成（送信の受付）から数え続ける（段階ごとに 0 に戻さない。#1176）。 */}
        {legacyProgress ? (
          // span の無い古い形式の記録は、処理の経過を出せないことを同じ位置に示す（空白にしない。#3226）。
          <RunProgressCard>
            <p className="text-xs text-fg-muted" data-testid="chat-progress-legacy">{traceLabels.legacy}</p>
            <RunProcessDetails traceId={progress.traceId} metadata={{ conversationId: run.thread_id ?? null, messageId: run.id }}>
              <RunUsedModels models={run.usage?.model ? [{ label: "LLM", value: run.usage.model, valueKind: "identifier" as const }] : []} />
            </RunProcessDetails>
          </RunProgressCard>
        ) : (
          <ChatProgress
              loadCallBody={progress.loadCallBody}
            progressKey={run.id}
            active={stoppable && progressTerminal === null}
            reconnecting={stoppable && progress.failed}
            cancelled={run.status === "cancelled"}
            terminalStatus={run.status === "completed" ? "done" : run.status === "failed" ? "failed" : run.status === "cancelled" ? "cancelled" : progressTerminal}
            // 処理の経過と同じ記録を詳細で繰り返さない。
            traceId={progress.traceId}
            processDetailsProps={{ metadata: { conversationId: run.thread_id ?? null, messageId: run.id } }}
            footer={<RunUsedModels models={run.usage?.model ? [{ label: "LLM", value: run.usage.model, valueKind: "identifier" as const }] : []} events={progress.events} />}
            steps={stepsWithDetails}
            startedAt={run.created_at}
            // 共通の span の表に書けなかった span がある（#3226 の案 A）。経過の一覧が全部ではないことを示す。
            partial={progress.partial}
            readTruncated={progress.readTruncated}
            droppedSpans={progress.droppedSpans}
            testId="chat-progress"
          />
        )}
      </>}>
        {failure ? (
          // 失敗は 3 製品共通の失敗のカード（止まった段・原因・次の操作・「詳細」。#2342）。進めない理由を先に
          // 読めるよう、処理の経過の直下（回答・結果の上）に 1 つだけ出す。
          <CombinedBanner
            items={[
              processFailureBannerItem({
                failure,
                labels: processFailureLabels(),
                testId: `chat-failure-${run.id}`,
              }),
              attachmentNotice,
            ]}
          />
        ) : null}
        {/*
          使ったツールは処理の経過のツールの段（表示名・状態、開くと内部名・引数・結果・データの範囲。#2294）で見る。
          同じ内容を「使ったツール」の一覧で 2 か所に出さない（#2324）。
        */}
        {cancelledKinds.length > 0 ? (
          <ClarificationCancelNote kinds={cancelledKinds} testId={`chat-clarification-cancelled-${run.id}`} />
        ) : null}
        {originalBody}
        <RunFileArtifacts runId={run.id} files={files} testId={`chat-files-${run.id}`} />
        {outputTable ? (
          <OutputResultTable data={outputTable} testId={`chat-output-${run.id}`} />
        ) : missingOutput ? (
          <div data-testid={`chat-output-missing-${run.id}`}>
            <CombinedBanner
              items={[
                { id: "output-missing", severity: "warning", children: t("chat.output.missing") },
                failure ? null : attachmentNotice,
              ]}
            />
          </div>
        ) : null}
        {toolTables.map((table) => (
          <ToolResultTable
            key={table.stepId}
            data={table.data}
            toolName={table.toolName}
            sql={table.sql}
            testId={`chat-tool-table-${table.stepId}`}
          />
        ))}
        {confirmation ? (
          <PendingConfirmationCard
            key={confirmation.id}
            confirmation={confirmation}
            disabled={confirmationDisabled}
            busyAction={confirmationBusy}
            error={confirmationError}
            autoFocus={confirmationAutoFocus}
            actions={
              toolConfirmationKind ? (
                <Button
                  type="button"
                  variant="secondary"
                  icon={SearchX}
                  // カードの操作の行と同じく、375px では全幅で縦に並べる（共通のカードのボタンと同じ）。
                  className="w-full sm:w-auto"
                  disabled={cancelDisabled || confirmationBusy !== null}
                  onClick={() => onCancelClarification(toolConfirmationKind)}
                  data-testid={`chat-clarification-cancel-${run.id}-${toolConfirmationKind}`}
                >
                  {t(`chat.clarificationCancel.${toolConfirmationKind}`)}
                </Button>
              ) : undefined
            }
            onDecide={(action, answers) => onDecideConfirmation(run, confirmation, action, answers)}
          />
        ) : null}
        {run.status === "cancelled" ? (
          // 止めた回答の状態（途中までの回答は上に残す）。色だけに頼らず、停止のアイコンを添える（#805）。
          <p className="flex items-start gap-action text-sm text-fg-muted" data-testid="chat-cancelled">
            {/* 折り返しても文字の 1 行目の中心にそろえる（#2371）。 */}
            <span className="pr-icon-line">
              <Square size={14} aria-hidden="true" />
            </span>
            <span className="min-w-0"><MessageText text={t("chat.cancelled")} /></span>
          </p>
        ) : null}

        {waitingFor !== undefined ? (
          // 自分では操作できない待ち（#1954）。操作のボタンは出さず、待っている相手を出す（messaging.md §10。info の Banner）。
          <div className="space-y-action" data-testid={`chat-waiting-for-executor-${run.id}`}>
            <CombinedBanner
              items={[
                {
                  id: "waiting-for-executor",
                  severity: "info",
                  title: t("run.waitingForExecutor", { name: waitingFor }),
                  action: onReask ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={RotateCcw}
                      loading={reaskBusy}
                      disabled={reaskDisabled && !reaskBusy}
                      onClick={onReask}
                      data-testid={`chat-reask-${run.id}`}
                    >
                      {t("chat.reaskAsSelf")}
                    </Button>
                  ) : undefined,
                  children: t("chat.waitingForExecutorHint"),
                },
                attachmentNotice,
              ]}
            />
            {reaskError ? (
              <ApiErrorBanner error={reaskError} fallback={t("chat.reaskFailed")} testId={`chat-reask-error-${run.id}`} />
            ) : null}
          </div>
        ) : null}

        {/* 承認待ちのツールの呼び出しは、回答の中の 1 つの枠に並べる（同じ回答の案内の枠は 1 つ。messaging.md §3.4.3。#5183）。添付の知らせも同じ枠に入れる（#7123）。 */}
        <CombinedBanner
          testId={`chat-approvals-${run.id}`}
          items={[
            ...(waitingFor !== undefined ? [] : pendingApprovals).map((approval, index) => ({
            id: approval.id,
            severity: "warning" as const,
            // 見出しは枠の先頭に 1 回だけ（項目ごとに同じ見出しを繰り返さない）。
            title: index === 0 ? t("chat.approval.title") : undefined,
            children: (
              <div className="space-y-action">
                <p className="break-words">
                  <MessageText text={t("chat.approval.message", { tool: approval.tool_call.name })} />
                </p>
                <ToolCallArguments call={approval.tool_call} />
                {canDecide ? (
                  <div className="flex flex-wrap gap-action">
                    <Button size="sm" icon={Check} disabled={deciding} onClick={() => onDecide(approval, true)}>
                      {t("chat.approval.approve")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={X}
                      disabled={deciding}
                      onClick={() => onDecide(approval, false)}
                    >
                      {t("chat.approval.reject")}
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs">{t("chat.approval.waiting")}</p>
                )}
              </div>
            ),
            })),
            failure || missingOutput || waitingFor !== undefined ? null : attachmentNotice,
          ]}
        />
        {/*
          承認・却下を送れなかった失敗は、押したボタンのある承認の枠の直下に出す（確認への回答の失敗と同じ
          ApiErrorBanner。Toast にしない。messaging.md §4.2・§10.1。#6214）。見出しは失敗した操作、本文は理由。
        */}
        {decideError && waitingFor === undefined ? (
          <ApiErrorBanner
            error={decideError}
            fallback={t("common.error.retryLater")}
            summary={t("run.decideFailed")}
            testId={`chat-approval-error-${run.id}`}
          />
        ) : null}

        {cancelKinds.length > 0 ? (
          <ClarificationCancelActions
            kinds={cancelKinds}
            disabled={cancelDisabled}
            onCancel={onCancelClarification}
            testId={`chat-clarification-cancel-${run.id}`}
          />
        ) : null}

        {/* 回答の確認事項は回答の本文の下・出典の上（#1286。#2123 で元の位置に戻した。#2361 で「回答の確かめ」から改名）。 */}
        {review ? (
          <AnswerReviewPanel
            // 確認のカードを出している間は、同じ確認事項を「確認待ちの質問」に重ねて出さない（#1839）。
            review={toolConfirmationKind ? { ...review, clarifications: [] } : review}
            testId={`chat-review-${run.id}`}
          />
        ) : null}

        {/*
          回答のカードの末尾は RAG 検索と同じ共通の並び（#2707）: 回答の注意書き（#2405）→ 回答の根拠
          （「AI に渡した N 件 ／ 回答で引用 M 件」。#2328）→ 回答の評価。
        */}
        <AnswerFooter
          notice={run.status === "completed" ? answerNoticeText(run.artifacts) : null}
          noticeLabel={t("answer.notice.label")}
          evidence={
            evidence || (run.withheld_evidence_count ?? 0) > 0 ? (
              <AnswerEvidenceBlock
                runId={run.id}
                evidence={evidence}
                withheldCount={run.withheld_evidence_count ?? 0}
                idPrefix={`chat-${run.id}`}
                className="border-t border-border px-action pt-text"
              />
            ) : null
          }
          feedback={
            <>
            {ratable && hasRagAnswer(run) ? (
              <RagAnswerReview key={run.id} run={run} readOnly={!canRate} onSaved={onFeedbackSaved} fileScope={canRate ? fileScope : null} />
            ) : canRate && ratable ? (
              <AnswerFeedback runId={run.id} current={run.feedback ?? null} onSaved={onFeedbackSaved} />
            ) : null}
            {canRate ? <UndeliveredFeedback run={run} onSaved={onFeedbackSaved} /> : null}
            </>
          }
          testId={`chat-answer-footer-${run.id}`}
        />

      </ChatAnswer>
    </ChatTurn>
  );
}

/**
 * 送った質問（Run の作成の応答の前・作れなかったとき。#907）。作成中の表示は Run の回答の場所と同じ形にし、
 * Run ができたら同じ位置の `ChatTurn` に置き換わる。作れなかったときは質問を残し、理由と「再送信」を出す。
 * 安全チェックが止めた質問（`blocked`）は理由と書き換えの案内だけを出す（再送信を出さない。#5191）。
 */
function PendingTurn({
  message,
  attachments,
  errorMessage,
  resendDisabled,
  onResend,
}: {
  message: OptimisticChatMessage;
  attachments: ChatAttachmentItem[];
  errorMessage: string | null;
  resendDisabled: boolean;
  onResend: () => void;
}) {
  return (
    // 1 往復の入れ物・送信中の回答の場所・失敗の出し方は 3 製品共通の ChatPendingTurn（#1161）。
    <ChatPendingTurn
      message={message}
      attachments={attachments}
      attachmentsLabel={t("chat.attachments.list")}
      failedLabel={t("chat.sendFailed")}
      testId="chat-pending-turn"
      // Run の作成の応答を待つ間も段階として出す（送信で待っていることが分かる。#1147）。
      progress={<ChatProgress key={message.localId} steps={chatSubmitProgressSteps(message.sentAtMs)} testId="chat-progress" />}
      blocked={<ChatGuardrailNotice message={errorMessage} testId="chat-guardrail-notice" />}
      failure={
        <div data-testid="chat-send-failure">
          <Banner
            severity="danger"
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={RotateCcw}
                disabled={resendDisabled}
                onClick={onResend}
              >
                {t("chat.resend")}
              </Button>
            }
          >
            {errorMessage || t("chat.sendFailedHint")}
          </Banner>
        </div>
      }
    />
  );
}

/** 確認の操作 → カードで処理中にするボタン。 */
function clarificationBusyAction(action: ConfirmationAction): ClarificationBusyAction {
  return action === "answer" ? "confirm" : action;
}

/** 会話が消えた・読めなくなった失敗か（一時的な失敗ではなく、新しい会話に戻すもの）。 */
function isThreadGone(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 403);
}

function formatTime(value: string): string {
  return formatDisplayDateTime(value, DISPLAY_DATE_TIME, value);
}
