import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { MessagesSquare, Plus, Search, X } from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  FieldActionRow,
  FieldSkeleton,
  FilterSelect,
  Skeleton,
  TimedLoadingState,
  PageBody,
  PageHeader,
  SelectedSources,
  useGraphFullscreen,
  SelectField,
  TextareaField,
} from "@production-ready/ui";
import {
  SearchAnswerProfileSelect,
  SearchAnswerProfileSelectSkeleton,
} from "@/components/search-answer-profiles/SearchAnswerProfileSelect";
import { AnswerProcess } from "@/components/search/AnswerProcess";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { useRequiredSearchInputs } from "@/components/search/useRequiredSearchInputs";
import { useAuth } from "@/components/security/AuthProvider";
import { searchProcessSteps } from "@/lib/answer-process";
import { isSubmitEnter } from "@/lib/keyboard";
import { t } from "@/lib/i18n";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { useAllSearchAnswerProfiles } from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";
import { useRagTraceProgress } from "@/lib/trace-progress";
import { readWorkspace, removeWorkspace, writeWorkspace } from "@/lib/workspace-state";
import { request } from "@/lib/api";
import { useFileScope, type FileCount, type PickedFile } from "@/components/search/file-scope";
import { WikiExplorer, type WikiRunUpdate } from "./WikiExplorer";
import {
  isWikiDraft,
  WIKI_RETURN_STATE,
  wikiApi,
  wikiSelectionLimit,
  type WikiDraft,
  type WikiKb,
  type WikiPick,
  type WikiScope,
} from "./wiki-api";

interface SearchState {
  profileId: string;
  kb: string;
  query: string;
  submitted: string;
  root: string;
  appliedKb?: string;
  offset?: number;
  selectedUnit?: string;
  /** 最後に記録した Wiki 検索の実行（チャットへ渡す。#6128）。 */
  runId?: string;
  items: WikiPick[];
}
const initial: SearchState = {
  profileId: "",
  kb: "",
  query: "",
  submitted: "",
  root: "",
  items: [],
};
function isSearch(value: unknown): value is SearchState {
  return (
    isWikiDraft(value) &&
    (!("selectedUnit" in value) || typeof value.selectedUnit === "string") &&
    (!("offset" in value) || (typeof value.offset === "number" && Number.isSafeInteger(value.offset) && value.offset >= 0)) &&
    (!("appliedKb" in value) || typeof value.appliedKb === "string") &&
    (!("runId" in value) || value.runId === undefined || typeof value.runId === "string") &&
    "kb" in value &&
    typeof value.kb === "string" &&
    "query" in value &&
    typeof value.query === "string" &&
    "submitted" in value &&
    typeof value.submitted === "string" &&
    "root" in value &&
    typeof value.root === "string"
  );
}
/** 保存して戻す Wiki 検索の入力（結果に付く値は持たない。#6132）。 */
function inputsOnly(state: SearchState): SearchState {
  return { ...initial, profileId: state.profileId, kb: state.kb, query: state.query };
}
export function WikiWorkspace({ knowledgeBaseId, kbName }: { knowledgeBaseId?: string; kbName?: string }) {
  const screen = useGraphFullscreen();
  const [showQuestion, setShowQuestion] = useState(false);
  const auth = useAuth();
  const navigate = useNavigate();
  const client = useQueryClient();
  const manual = !knowledgeBaseId;
  const canChat =
    auth.hasPermission(MENU_PERMISSIONS.chat) && auth.hasPermission(MENU_PERMISSIONS.wikiSearch);
  const location = useLocation();
  // Wiki 検索は RAG 検索と同じく、戻ったときは入力（質問・プロファイル・ナレッジベースの範囲）だけを戻し、
  // 検索は送り直さない（結果・選んだ原文・チャットへ渡す選択は初期化。#6132）。ナレッジベース詳細は全部を戻す。
  // チャットの「Wiki 検索に戻る」で戻ったときだけ、チャットへ渡した原文の選択を戻す（選び直すための操作）。
  const [state, setState] = useState(() => {
    const saved = readWorkspace("wiki.search", initial, isSearch, knowledgeBaseId);
    if (!manual) return saved;
    const inputs = inputsOnly(saved);
    const returned = (location.state as Record<string, unknown> | null)?.[WIKI_RETURN_STATE] === true;
    const draft = returned ? readWorkspace<WikiDraft | null>("chat.wikiSources", null, (v): v is WikiDraft | null => v === null || isWikiDraft(v)) : null;
    return draft && !draft.knowledgeBaseId && draft.profileId === inputs.profileId ? { ...inputs, items: draft.items } : inputs;
  });
  const [run, setRun] = useState(0);
  // 記録する検索（検索ボタンの 1 回）の処理の経過（RAG 検索と同じ部品・同じ仕組み。#6247）。`seq` は検索の回（`run`）。
  const [progress, setProgress] = useState<{
    seq: number;
    runId: string | null;
    phase: WikiRunUpdate["phase"];
    startedAtMs: number;
    endedAtMs: number | null;
  } | null>(null);
  // 検索ボタンの 1 回だけを実行履歴に残す（Wiki 検索の画面だけ。#6128）。ページ送り・図の操作・再読込では残さない。
  const recordNext = useRef(false);
  const resultsRef = useRef<HTMLDivElement>(null);
  const profiles = useAllSearchAnswerProfiles({ status: "ACTIVE" }, manual);
  const profileId = state.profileId;
  const scope: WikiScope = manual
    ? { kind: "profile", id: profileId, kb: state.appliedKb ?? state.kb }
    : { kind: "kb", id: knowledgeBaseId! };
  const available = useQuery({
    queryKey: ["wiki-kbs", profileId],
    queryFn: ({ signal }) => wikiApi.scope({ kind: "profile", id: profileId }, signal),
    enabled: manual && !!profileId,
    retry: false,
  });
  // 一度に選べる原文の上限（#5981）と図に出す数（#7177）は、範囲の応答で受け取る。
  const kbScope = useQuery({
    queryKey: ["wiki-kb-scope", knowledgeBaseId],
    queryFn: ({ signal }) => wikiApi.scope({ kind: "kb", id: knowledgeBaseId! }, signal),
    enabled: !manual,
    retry: false,
  });
  const limits = manual ? available.data : kbScope.data;
  const limitKnown = Boolean(limits);
  const selectionLimit = wikiSelectionLimit(limits?.selection_limit);
  const files = useFileScope(manual ? profileId : "", limits?.file_limit);
  // 検索し直すと結果の部品は作り直されるので、候補はここで保つ。
  const [found, setFound] = useState<{ profileId: string; files: FileCount[] }>({ profileId: "", files: [] });
  const receiveFiles = useCallback((next: FileCount[]) => setFound({ profileId, files: next }), [profileId]);
  // 保存済みの選択が上限を超えていたら、先頭から上限までにする（画面・保存・チャットへ渡す内容のすべて）。
  const items = useMemo(
    () => (limitKnown && state.items.length > selectionLimit ? state.items.slice(0, selectionLimit) : state.items),
    [limitKnown, selectionLimit, state.items],
  );
  const chatProfiles = useQuery({
    queryKey: ["wiki-chat-profiles", knowledgeBaseId],
    queryFn: ({ signal }) =>
      request<WikiKb[]>(`/api/wiki-search/profiles-for-kb/${encodeURIComponent(knowledgeBaseId!)}`, {
        signal,
      }),
    enabled: !manual && canChat && items.length > 0,
    retry: false,
  });
  const isSearching = useIsFetching({ queryKey: ["wiki-explorer", scope, state.submitted ? "search" : "docs"] }) > 0;
  const scopePending = manual && !!profileId && available.isPending && !profiles.isPending;
  const kbProfiles = chatProfiles.data ?? [];
  const chatProfile = manual
    ? profileId
    : (kbProfiles.find((p) => p.id === profileId)?.id ?? (kbProfiles.length === 1 ? kbProfiles[0].id : ""));
  useEffect(() => {
    writeWorkspace("wiki.search", manual ? inputsOnly(state) : { ...state, items }, knowledgeBaseId);
  }, [state, items, knowledgeBaseId, manual]);
  useEffect(() => {
    // 検索を実行したときだけ、画面下に隠れた経過時間または結果の見出しへ移動する。
    const region = resultsRef.current;
    if (!run || !region) return;
    const target = region.querySelector('[role="timer"]') ?? region.querySelector("h2");
    if (target && target.getBoundingClientRect().bottom > window.innerHeight) {
      region.scrollIntoView({ block: "start", inline: "nearest" });
    }
  }, [run]);
  const noKbs = manual && !!profileId && available.isSuccess && !available.data.knowledge_bases.length;
  const patch = (next: Partial<SearchState>) => setState((s) => ({ ...s, ...next }));
  const required = useRequiredSearchInputs({
    profileId, profileInputId: "wiki-search-profile", question: state.query, questionInputId: "wiki-question",
  });
  const search = () => {
    if (isSearching || (manual && !required.check())) return;
    // 検索できるナレッジベースが無いときは結果の欄が出ず、始めた処理の経過を終える読み出しが走らない。
    if (!scope.id || noKbs || (manual && !available.isSuccess)) return;
    // 検索し直したら、詳細の関係・原文も読み直す（検索と図は検索の回ごとに読む）。
    void client.invalidateQueries({ queryKey: ["wiki-explorer"], refetchType: "none" });
    if (screen.full) setShowQuestion(false);
    patch({ submitted: state.query.trim(), root: "", selectedUnit: "", offset: 0, appliedKb: state.kb,
      ...(scope.kind === "profile" && scope.kb !== state.kb ? { items: [] } : {}) });
    start();
  };
  /** 次の回の検索を始める（Wiki 検索では実行履歴に残し、処理の経過を出す）。 */
  function start() {
    recordNext.current = manual;
    if (manual) setProgress({ seq: run + 1, runId: null, phase: "streaming", startedAtMs: Date.now(), endedAtMs: null });
    setRun(run + 1);
  }
  /** 選んだファイルで、直前の検索をやり直す（#7187）。 */
  function changeFiles(next: PickedFile[]) {
    if (isSearching) return;
    files.set(next);
    patch({ root: "", selectedUnit: "", offset: 0 });
    start();
  }
  // 前の検索の配信が後から終わっても、今の検索の経過を書き換えない（`seq` で見分ける）。
  const onRun = (seq: number) => (update: WikiRunUpdate) => {
    const at = Date.now();
    setProgress((p) =>
      p && p.seq === seq
        ? { ...p, runId: update.runId || p.runId, phase: update.phase, endedAtMs: update.phase === "streaming" ? null : at }
        : p,
    );
  };
  // 処理の経過の行（共通の span の表の snapshot を実行の trace の API で読む。実行中は読み直し、終わったら 1 回だけ読む）。
  const trace = useRagTraceProgress({
    key: progress?.runId ?? null,
    active: progress?.phase === "streaming",
    fetchSnapshot: (signal) => wikiApi.runTrace(progress?.runId ?? "", signal),
  });
  const processRunning = progress?.phase === "streaming";
  const processSteps = progress ? searchProcessSteps(trace.steps, progress.phase) : [];
  const processView = progress ? (
    <AnswerProcess
      // 最初の工程が届くまでは「検索の準備」を今の工程にする（止まって見えない）。
      steps={
        !processRunning || processSteps.length > 0
          ? processSteps
          : [{ id: "prepare", label: t("answer.progress.preparing"), status: "running", startedAt: new Date(progress.startedAtMs).toISOString() }]
      }
      progressKey={!processRunning || processSteps.length > 0 ? "steps" : "prepare"}
      active={processRunning}
      terminalStatus={progress.phase === "done" ? "done" : progress.phase === "error" ? "failed" : trace.terminal}
      startedAt={processRunning ? progress.startedAtMs : undefined}
      elapsedMs={processRunning || progress.endedAtMs == null ? undefined : progress.endedAtMs - progress.startedAtMs}
      traceId={processRunning ? undefined : trace.traceId}
      partial={trace.partial}
      readTruncated={trace.readTruncated}
      droppedSpans={trace.droppedSpans}
      testId="wiki-run-progress"
    />
  ) : null;
  // 選ぶ・外す。上限に達している間は足さない（自動で入れ替えない）。
  const pick = (p: WikiPick) =>
    setState((s) => {
      const kept = s.items.slice(0, selectionLimit);
      if (kept.some((x) => x.id === p.id)) return { ...s, items: kept.filter((x) => x.id !== p.id) };
      return kept.length < selectionLimit ? { ...s, items: [...kept, p] } : s;
    });
  const unpick = (ids: readonly string[]) =>
    setState((s) => ({ ...s, items: s.items.slice(0, selectionLimit).filter((x) => !ids.includes(x.id)) }));
  function chat() {
    if (!canChat || !chatProfile || !items.length) return;
    const draft: WikiDraft = { profileId: chatProfile, items, knowledgeBaseId, selectionLimit, ...(manual && state.runId ? { runId: state.runId } : {}) };
    removeWorkspace("chat.graphSource");
    writeWorkspace("chat.wikiSources", draft);
    writeWorkspace("chat.composer", state.submitted);
    for (const f of ["chat.conversationId", "chat.faqChoice", "chat.clarifyChoice"] as const)
      removeWorkspace(f);
    navigate(`${APP_ROUTES.chat}?search_answer_profile_id=${encodeURIComponent(chatProfile)}`);
  }
  const availableKbs = available.data?.knowledge_bases ?? [];
  const showResults = Boolean(scope.id && limits && (!manual || state.submitted));
  const displayItems = useMemo(
    () =>
      items.map((item) => ({
        ...item,
        location:
          item.label && item.label !== item.location
            ? [item.label, item.location].filter(Boolean).join(" · ")
            : item.location,
      })),
    [items],
  );
  const selectedFooter =
    (manual || canChat) && items.length > 0 ? (
      <div className="space-y-2" data-testid="wiki-selected">
        {!manual && chatProfiles.isPending && (
          <TimedLoadingState label={t("wiki.search.loadingProfiles")} operationKey={knowledgeBaseId}>
            <FieldSkeleton />
          </TimedLoadingState>
        )}
        {!manual && kbProfiles.length > 1 && (
          <SelectField
            id="wiki-chat-profile"
            label={t("searchAnswerProfiles.scope.label")}
            placeholder={t("searchAnswerProfileSelect.placeholder")}
            value={chatProfile}
            required
            options={kbProfiles.map((k) => ({ value: k.id, label: k.name }))}
            onValueChange={(id) => patch({ profileId: id })}
          />
        )}
        {!manual && chatProfiles.isError && (
          <ApiErrorState
            error={chatProfiles.error}
            fallback={t("search.searchAnswerProfileError")}
            onRetry={() => void chatProfiles.refetch()}
          />
        )}
        {!manual && chatProfiles.isSuccess && kbProfiles.length === 0 && (
          <p className="text-sm text-fg-muted">{t("wiki.search.noChatProfile")}</p>
        )}
        <SelectedSources
          items={displayItems}
          label={t("wiki.search.selected")}
          count={t("wiki.search.selectedCount", { count: items.length, limit: selectionLimit })}
          removeLabel={(name) => t("fileReview.remove", { name })}
          focusAfterLast={() => document.getElementById("wiki-question")?.focus()}
          onRemove={(id) => unpick([id])}
          action={
            // 狭い画面では操作を 1 行にまとめてタグの下へ回す（タグの欄を全幅に使う）。
            <div className="flex flex-wrap items-center justify-end gap-2 max-sm:w-full">
              {/* 「すべて外す」は Wiki 検索だけ（ナレッジベース詳細の欄は、件数と上限のほかは変えない）。 */}
              {manual && (
                <Button
                  variant="ghost"
                  icon={X}
                  onClick={() => {
                    patch({ items: [] });
                    document.getElementById("wiki-question")?.focus();
                  }}
                >
                  {t("wiki.search.removeAll")}
                </Button>
              )}
              {canChat && (
                <Button icon={MessagesSquare} disabled={!chatProfile} onClick={chat}>
                  {t("wiki.search.ask")}
                </Button>
              )}
            </div>
          }
        />
      </div>
    ) : undefined;
  const scopeName = manual ? profiles.data?.items.find((item) => item.id === profileId)?.name : kbName;
  const inputs = (
    <div className="space-y-3">
      {manual && !screen.full && (
        <div className="flex flex-wrap items-start gap-2">
          {/* ナレッジベースの範囲はプロファイルを狭める条件なので、プロファイルの欄のすぐ右に置く（#6132）。 */}
          <div className="min-w-0 flex-1 basis-60 sm:max-w-[var(--searchable-field-max-width)]">
            {profiles.isPending ? (
              <SearchAnswerProfileSelectSkeleton compact />
            ) : profiles.isError ? (
              <ApiErrorState
                error={profiles.error}
                fallback={t("search.searchAnswerProfileError")}
                onRetry={() => void profiles.refetch()}
              />
            ) : (
              <SearchAnswerProfileSelect
                id="wiki-search-profile"
                compact
                items={profiles.data?.items ?? []}
                value={profileId || null}
                error={required.profileError}
                onChange={(id) => {
                  setState({ ...initial, profileId: id, query: state.query });
                  // 前のプロファイルの検索の経過は持ち越さない（配信が続いていても、検索ボタンを止めない）。
                  setProgress(null);
                }}
              />
            )}
          </div>
          {availableKbs.length > 1 && (
            <FilterSelect
              id="wiki-search-kb"
              label={t("wiki.search.kb")}
              value={state.kb}
              defaultValue=""
              size="sm"
              width="md"
              options={[
                { value: "", label: t("wiki.search.allKb") },
                ...availableKbs.map((k) => ({ value: k.id, label: k.name })),
              ]}
              onValueChange={(kb) => patch({ kb })}
            />
          )}
        </div>
      )}
      <div className={screen.full ? undefined : "border-t border-border pt-3"}>
      <FieldActionRow
        footer={required.questionError}
        actions={
          <Button
            size="lg"
            icon={Search}
            // 処理の経過が今の工程を回して見せている間は、ボタンは回さず押せないだけにする（回転は 1 つ）。
            loading={isSearching && !processRunning}
            // 未選択と空の質問は、押したときに欄の下で知らせる。対象の読み込み中と失敗は、別に表示が出ている。
            disabled={noKbs || processRunning || !profiles.isSuccess || (!!profileId && !available.isSuccess)}
            onClick={search}
          >
            {t("search.button")}
          </Button>
        }
      >
        <TextareaField
          id="wiki-question"
          label={t("nav.wikiSearch")}
          labelHidden
          width="full"
          rows={manual ? (showResults ? 2 : 3.5) : 2}
          {...required.questionProps}
          value={state.query}
          placeholder={t("search.placeholder")}
          maxLength={8000}
          className="space-y-0"
          onChange={(e) => patch({ query: e.target.value })}
          onKeyDown={(e) => {
            if (isSubmitEnter(e) && !e.shiftKey) {
              e.preventDefault();
              search();
            }
          }}
        />
      </FieldActionRow>
      </div>
    </div>
  );
  // プロファイルが 1 件も無いときは、RAG 検索と同じ案内と作成の導線だけを出す（#6243）。
  if (manual && profiles.isSuccess && profiles.data.items.length === 0) {
    return (
      <Card>
        <CardContent className="pt-5">
          <EmptyState
            title={t("search.searchAnswerProfileRequired.title")}
            hint={t("search.searchAnswerProfileRequired.hint")}
            action={
              <Button onClick={() => navigate(`${APP_ROUTES.searchAnswerProfiles}?id=new`)} icon={Plus}>
                {t("search.searchAnswerProfileRequired.cta")}
              </Button>
            }
          />
        </CardContent>
      </Card>
    );
  }
  return (
    <section {...screen.attributes} aria-label={t("nav.wikiSearch")} className={manual && !showResults && !screen.full ? "space-y-6" : "space-y-3"}>
      {screen.full && (
        <div className="pr-graph-screen-bar">
          <strong className="truncate">{scopeName}</strong>
          {manual && <Button variant="secondary" size="sm" aria-expanded={showQuestion} onClick={() => setShowQuestion(!showQuestion)}>{t("wiki.search.questionToggle")}</Button>}
          {screen.action}
        </div>
      )}
      {/* ナレッジベース詳細は図の上の欄でナレッジベースの中を検索する（#5922）。質問の欄は Wiki 検索だけ。 */}
      {manual && (!screen.full || showQuestion) && (
        <Card>
          <CardContent className="pt-4">{inputs}</CardContent>
        </Card>
      )}
      {manual && (profiles.isPending || scopePending) && (
        <TimedLoadingState label={t(profiles.isPending ? "wiki.search.loadingProfiles" : "wiki.search.loadingScope")} operationKey={profileId} testId="wiki-scope-progress">
          <Skeleton className="h-20 w-full" />
        </TimedLoadingState>
      )}
      {!manual && kbScope.isPending && <Skeleton className="h-64 w-full" />}
      {[available, kbScope].map((query, index) => query.isError && (
        <ApiErrorState
          key={index}
          error={query.error}
          fallback={t("wiki.graph.error")}
          onRetry={() => void query.refetch()}
        />
      ))}
      {noKbs ? (
        <Card>
          <CardContent className="pt-5">
            <EmptyState title={t("wiki.search.noScope")} />
          </CardContent>
        </Card>
      ) : showResults && limits ? (
        <div ref={resultsRef} className="wiki-screen-results scroll-mt-24 space-y-3">
          {/* 処理の経過は、RAG 検索と同じく結果の上の同じ場所に、実行中も終わった後も出す（#6247）。 */}
          {(!screen.full || showQuestion || processRunning) && processView}
          <WikiExplorer
            full={screen.full}
            fullscreenAction={!screen.full && screen.action}
            key={JSON.stringify([scope, run, state.submitted])}
            scope={scope}
            kbs={availableKbs}
            question={manual ? state.submitted : ""}
            initialOffset={state.offset ?? 0}
            onOffset={(offset) => patch({ offset, root: "", selectedUnit: "" })}
            picks={items}
            // ナレッジベース詳細は、チャットへ渡せるときだけ選ぶ操作を出す。
            toggle={manual || canChat ? pick : undefined}
            selectionLimit={selectionLimit}
            display={limits.graph_display}
            initialSelection={state.selectedUnit}
            onSelectUnit={(selectedUnit) => patch({ selectedUnit })}
            searchButtonBusy={isSearching}
            footer={selectedFooter}
            onFiles={manual ? receiveFiles : undefined}
            files={manual ? { scope: files, candidates: found.profileId === profileId ? found.files : [], onChange: changeFiles, busy: isSearching } : undefined}
            takeRecord={() => {
              const record = recordNext.current;
              recordNext.current = false;
              return record;
            }}
            onRecorded={(runId) => patch({ runId })}
            onRun={onRun(run)}
            // 失敗した検索の再試行も 1 回の検索として記録し、処理の経過を始め直す（RAG 検索の再試行と同じ）。
            onRetrySearch={manual ? () => {
              recordNext.current = true;
              setProgress({ seq: run, runId: null, phase: "streaming", startedAtMs: Date.now(), endedAtMs: null });
            } : undefined}
            processShown={processRunning}
          />
        </div>
      ) : (
        manual && !profiles.isPending && !profiles.isError && !scopePending && !available.isError && (
          <>
            {/* 検索前の案内は RAG 検索と同じ箱と文にする。プロファイルが未選択でも同じ案内を出す（#6243・#7159）。 */}
            <Card>
              <CardContent className="pt-5">
                <EmptyState title={t("search.initialPrompt")} />
              </CardContent>
            </Card>
            {/* チャットから戻ったときの選択は、検索する前でも見て外したりチャットへ渡したりできる（#6132）。 */}
            {selectedFooter && <Card><CardContent className="pt-3">{selectedFooter}</CardContent></Card>}
          </>
        )
      )}
    </section>
  );
}
export function WikiSearchClient() {
  return (
    <>
      <PageHeader wide title={t("nav.wikiSearch")} subtitle={t("wiki.search.subtitle")} />
      <PageBody wide>
        <WikiWorkspace />
      </PageBody>
    </>
  );
}
