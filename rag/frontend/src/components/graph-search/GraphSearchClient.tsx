import {
  Banner, Button, Card, CardContent, Disclosure, FieldActionRow, FilterSelect, PageBody, PageHeader, SelectField,
  resolveContentLang, Skeleton, StatusBadge, TextareaField, TimedLoadingState, useGraphFullscreen,
} from "@production-ready/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Network, Search, SlidersHorizontal } from "lucide-react";
import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { SearchAnswerProfileSelect, SearchAnswerProfileSelectSkeleton } from "@/components/search-answer-profiles/SearchAnswerProfileSelect";
import { useRequiredSearchInputs } from "@/components/search/useRequiredSearchInputs";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { isSubmitEnter } from "@/lib/keyboard";
import { useAllSearchAnswerProfiles } from "@/lib/queries";
import { isOneOf, sameShape, useWorkspaceState } from "@/lib/workspace-state";
import { collapse, expand, searchGraph, type Layers, type Scope, type Search as Operation, type Start } from "./graph";
import { GraphGovernance, type GovernanceItem } from "./GraphGovernance";
import { GraphCitationResults } from "./GraphCitationResults";
import { useGraphCitations } from "./useGraphCitations";
import { GraphResults } from "./GraphResults";

const MODES = ["question", "entity"] as const;
const STRATEGIES = ["keyword", "sql", "pgq", "vector", "hybrid", "select_ai", "citation"] as const;
type Method = { mode: (typeof MODES)[number]; strategy: (typeof STRATEGIES)[number] };
const firstMethod: Method = { mode: "question", strategy: "keyword" };
/** 画面を離れても残す入力。戻っても検索は送り直さない（RAG 検索・Wiki 検索と同じ。#7155）。 */
type SavedInput = Method & { profileId: string; kbId: string; query: string };
const firstInput: SavedInput = { ...firstMethod, profileId: "", kbId: "", query: "" };
const isSavedInput = (value: unknown): value is SavedInput => sameShape(value, firstInput) &&
  isOneOf(MODES)((value as SavedInput).mode) && isOneOf(STRATEGIES)((value as SavedInput).strategy);

export function GraphSearchClient() {
  const profiles = useAllSearchAnswerProfiles({ status: "ACTIVE" });
  const [input, setInput] = useWorkspaceState("graph.search", firstInput, isSavedInput);
  const { profileId, kbId } = input;
  // 選択欄は同じ項目を選び直しても知らせるので、対象が変わったときだけ検索対象・検索方法を初めに戻す。
  const patch = (next: Partial<SavedInput>) => setInput((old) => ({ ...old, ...next }));
  const profile = profiles.data?.items.find((p) => p.id === profileId);
  const scope = useQuery({
    queryKey: ["graph-scope", profileId], enabled: !!profile, retry: false, refetchOnWindowFocus: "always",
    queryFn: ({ signal }) => request<{ source_recommendation?: boolean; citation_select_ai?: boolean; answer_limit?: number; vector?: boolean; knowledge_bases: { id: string; name: string; select_ai?: boolean; citation_select_ai?: boolean }[] }>(
      `/api/graph/profiles/${encodeURIComponent(profileId)}/scope`, { signal }),
  });
  const kbs = scope.data?.knowledge_bases ?? [];
  const kb = kbs.find((item) => item.id === kbId);
  const unavailable = scope.isSuccess && !!kbId && !kb;
  const planKb = kb ?? (kbs.length === 1 ? kbs[0] : undefined);
  const selectAi = !!planKb?.select_ai;
  const citeAi = (!!kb || kbs.length <= 200) && !!(kb ? kb.citation_select_ai : scope.data?.citation_select_ai);
  const valid = profiles.isSuccess && profile && scope.isSuccess && kbs.length > 0 && !unavailable;
  const required = useRequiredSearchInputs({
    profileId: profile?.id, profileInputId: "graph-profile", question: input.query, questionInputId: "graph-input",
  });
  const picker = <>
    {profiles.isPending ? <SearchAnswerProfileSelectSkeleton compact /> :
      profiles.isError ? <ApiErrorState error={profiles.error} fallback={t("search.searchAnswerProfileError")} onRetry={() => void profiles.refetch()} /> :
      <div className="min-w-0 flex-1 basis-52 sm:max-w-[var(--searchable-field-max-width)]">
        <SearchAnswerProfileSelect id="graph-profile" compact items={profiles.data.items} value={profile?.id ?? null} error={required.profileError}
          onChange={(id) => { if (id !== profileId) patch({ ...firstMethod, profileId: id, kbId: "" }); }} />
      </div>}
    {profile && (scope.isError ? <ApiErrorState error={scope.error} fallback={t("graph.scopeError")} onRetry={() => void scope.refetch()} /> :
      scope.isPending ? <Skeleton className="h-9 w-48" /> :
      kbs.length === 0 ? <Banner severity="warning" title={t("graph.noScope")} /> :
        <FilterSelect id="graph-kb" label={t("wiki.search.kb")} value={kbId} defaultValue="" size="sm" width="md"
          options={[...(unavailable ? [{ value: kbId, label: t("graph.select"), disabled: true }] : []),
            { value: "", label: t("wiki.search.allKb") }, ...kbs.map((k) => ({
              value: k.id, label: k.name, badge: k.select_ai || k.citation_select_ai ? t("graph.planAvailable") : undefined,
            }))]}
          onValueChange={(id) => { if (id !== kbId) patch({ ...firstMethod, kbId: id }); }} />)}
  </>;
  const notes = <>
    {valid && !kb && kbs.length > 200 && <p className="min-w-0 text-sm text-fg-muted">{t("graph.cite.limit")}</p>}
    {valid && citeAi && <p className="min-w-0 text-sm text-fg-muted">{t("graph.cite.hint")}</p>}
    {valid && !citeAi && (selectAi || (!kb && kbs.some((item) => item.select_ai))) && (
      <p className="min-w-0 text-sm text-fg-muted">
        {t(selectAi ? "graph.planReady" : "graph.planChoose")}
      </p>
    )}
    {profile && scope.isSuccess && unavailable && kbs.length > 0 && <Banner severity="warning" title={t("graph.scopeChanged")} />}
  </>;
  return <>
    <PageHeader wide title={t("nav.graphSearch")} subtitle={t("graph.subtitle")} />
    <PageBody wide>
      {profiles.isSuccess && !profiles.data.items.length ?
        <Card><CardContent className="pt-5"><EmptyState title={t("search.searchAnswerProfileRequired.title")} hint={t("search.searchAnswerProfileRequired.hint")} /></CardContent></Card> :
        <GraphScreen picker={picker} notes={notes} saved={input} onSave={patch} required={required} waiting={!profiles.isSuccess || !!profile}
          guide={!profiles.isError && !scope.isError && !unavailable && !(profile && scope.isSuccess && !kbs.length)}
          workspace={valid ? {
            key: JSON.stringify([profileId, kb?.id, selectAi, citeAi, scope.data.source_recommendation, scope.data.vector, scope.data.answer_limit, kbs.map((k) => k.id)]),
            recommend: scope.data.source_recommendation === true, citeAi, names: new Map((kb ? [kb] : kbs).map((item) => [item.id, item.name])),
            scope: { profileId, answerLimit: scope.data.answer_limit, selectAi, planKbId: planKb?.id, vector: scope.data.vector, kbId: kb?.id, name: [profile.name, kb?.name].filter(Boolean).join(" / ") },
          } : undefined} />}
    </PageBody>
  </>;
}

type Workspace = { scope: Scope; citeAi?: boolean; recommend?: boolean; names?: Map<string, string> };

/** 質問の欄（1 枚のカード）と結果。欄は対象を選ぶ前から出し、対象を変えても質問の文とフォーカスを保つ（#7146）。 */
function GraphScreen({ picker, notes, guide, workspace, saved, onSave, required, waiting }: {
  picker?: ReactNode; notes?: ReactNode; guide?: boolean; workspace?: Workspace & { key: string };
  saved?: SavedInput; onSave?: (next: Partial<SavedInput>) => void;
  /** 未選択のプロファイルと空の質問の確認（Graph 検索の画面だけ）。 */
  required?: ReturnType<typeof useRequiredSearchInputs>;
  /** 対象の読み込み中か、選んだ対象では検索できない（理由は別に表示している）。 */
  waiting?: boolean;
}) {
  const screen = useGraphFullscreen();
  const [query, setQuery] = useState(saved?.query ?? "");
  const [showForm, setShowForm] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [face, setFace] = useState<Face>("start");
  const [controls, setControls] = useState<HTMLElement | null>(null);
  const [action, setAction] = useState<HTMLElement | null>(null);
  const search = useRef<SearchHandle>(null);
  const citation = face === "citation";
  const asking = !citation && face !== "covered";
  const { key, ...props } = workspace ?? { key: "" };
  // 全画面の間に対象が失効したら、選ぶ欄と理由を全画面の中に出す。
  const setup = !screen.full || !workspace;
  const submit = () => { if (!required || required.check()) search.current?.submit(); };
  return <section {...screen.attributes} aria-label={t(citation ? "graph.citationResult.title" : "nav.graphSearch")} className={`min-w-0 ${guide && face === "start" && !screen.full ? "space-y-6" : "space-y-3"}`}>
    {(screen.full || citation) && <div className="pr-graph-screen-bar">
      <strong className="truncate">{screen.full ? workspace?.scope.name : t("graph.citationResult.title")}</strong>
      {!citation && <Button size="sm" variant="secondary" aria-expanded={showForm} onClick={() => setShowForm(!showForm)}>{t("wiki.search.questionToggle")}</Button>}
      {screen.action}
    </div>}
    {(asking || (picker && setup)) && <Card className="pr-graph-question">
      <CardContent className={`space-y-3 ${picker ? "pt-4" : "pt-3"}`}>
        <div className={`flex flex-wrap gap-3 ${picker ? "items-start" : "items-end"}`}>
          {setup && picker}
          <div ref={setControls} className="contents" />
        </div>
        {setup && notes}
        {asking && <div className={picker && setup ? "border-t border-border pt-3" : undefined}><FieldActionRow footer={required?.questionError} actions={workspace ? <div ref={setAction} className="contents" /> :
          <Button type="button" size="lg" icon={Search} disabled={waiting} onClick={submit}>{t("search.button")}</Button>}>
          <TextareaField id="graph-input" label={t("nav.graphSearch")} labelHidden className="space-y-0" width="full" rows={guide && face === "start" ? 3.5 : 2} maxLength={4096}
            {...required?.questionProps} value={query} placeholder={t("graph.input")} onChange={(e) => { search.current?.edited(); setQuery(e.target.value); onSave?.({ query: e.target.value }); }}
            onKeyDown={(e) => { if (isSubmitEnter(e) && !e.shiftKey) { e.preventDefault(); submit(); } }} />
        </FieldActionRow></div>}
      </CardContent>
    </Card>}
    {guide && face === "start" && <Card><CardContent className="pt-5">
      <EmptyState title={t("search.initialPrompt")} />
    </CardContent></Card>}
    {workspace && <GraphWorkspace ref={search} key={key} {...props} scope={workspace.scope} screen={screen}
      form={{ query, submit, required, advanced, setAdvanced, controls, action, shown: showForm, setShown: setShowForm, setFace, method: saved, onMethod: onSave }} />}
  </section>;
}

export function PublishedGraph({ id, name, publishedBuild }: { id: string; name: string; publishedBuild?: string }) {
  const [open, setOpen] = useState(false);
  const access = useGraphPermissions(id);
  if (!access.any) return null;
  return <Disclosure icon={Network} summary={t("graph.published")} description={t("graph.publishedHint")}
    data-testid="kb-published-graph" open={open} onOpenChange={setOpen}>
    {open && <GraphScreen workspace={{ key: JSON.stringify([id, publishedBuild]), scope: { kbId: id, name } }} />}
  </Disclosure>;
}

/** 質問の欄の見せ方。start: 検索の前、results: 欄と結果、covered: 全画面で欄を閉じている、citation: 原文の参照関係。 */
type Face = "start" | "results" | "covered" | "citation";
type QuestionForm = {
  query: string; submit: () => void;
  /** あれば、空の質問は押したときに欄の下で知らせる。 */
  required?: ReturnType<typeof useRequiredSearchInputs>;
  /** 「詳細条件」の開閉。対象を変えても保つ。 */
  advanced: boolean; setAdvanced: (open: boolean) => void;
  controls: HTMLElement | null; action: HTMLElement | null;
  shown: boolean; setShown: (shown: boolean) => void; setFace: (face: Face) => void;
  method?: Method; onMethod?: (method: Method) => void;
};
/** 質問の欄（カード側）から、検索の実行と文の変更を伝える。 */
type SearchHandle = { submit: () => void; edited: () => void };

function GraphWorkspace({ ref, scope, citeAi, recommend, names = new Map<string, string>(), screen, form }: Workspace & {
  ref: Ref<SearchHandle>; screen: ReturnType<typeof useGraphFullscreen>; form: QuestionForm;
}) {
  const { query, setFace } = form;
  const [editing, edit] = useState<{ item?: GovernanceItem }>();
  const access = useGraphPermissions(scope.kbId);
  const kb = scope.profileId || !access.governance ? undefined : scope.kbId;
  const [{ mode, strategy }, setMethod] = useState<Method>(() => {
    const { mode, strategy } = form.method ?? firstMethod;
    // 残した検索方法が今の対象で使えなければ、既定の方法にする。
    const usable = ["keyword", "sql", "pgq"].includes(strategy) || (mode === "question" &&
      (strategy === "citation" ? !!citeAi : strategy === "select_ai" ? !!scope.selectAi : !!scope.vector));
    return { mode, strategy: usable ? strategy : "keyword" };
  });
  const [useAliases, setUseAliases] = useState(false);
  const [documentId, setDocumentId] = useState("");
  const documents = useQuery({
    enabled: useAliases && !!scope.kbId, retry: false, gcTime: 0, refetchOnWindowFocus: "always",
    queryKey: ["graph-alias-documents", scope.profileId, scope.kbId],
    queryFn: ({ signal }) => request<{ items: { id: string; name: string }[]; partial: boolean }>(scope.profileId
      ? "/api/graph/alias-documents?" + new URLSearchParams({ profile_id: scope.profileId, kb_id: scope.kbId! })
      : `/api/knowledge-bases/${encodeURIComponent(scope.kbId!)}/graph/alias-documents`, { signal }),
  });
  const checkingDoc = !!documentId && documents.isFetching;
  const invalidDoc = !!documentId && (!documents.isSuccess ||
    !documents.data.items.some((item) => item.id === documentId));
  const [expired, setExpired] = useState<false | "references" | "export">(false);
  const [layers, setLayers] = useState<Layers>();
  const [lastSearch, setLastSearch] = useState<Operation>();
  const [pageView, setPageView] = useState<string>();
  const [baseInput, setBaseInput] = useState<Operation>();
  const [generation, setGeneration] = useState(0);
  const revision = useRef(0);
  // 入力を元の文に戻しても、以前の候補を復元しない。応答の署名は図や再試行用の入力に残さない。
  const [allowStarts, setAllowStarts] = useState(false);
  const search = useMutation({
    // オフライン中の要求を保留すると、対象を変えた後の再接続でも実行される。
    networkMode: "always",
    gcTime: 0,
    mutationFn: async ({ start, ...input }: Operation & { start?: Start }) => {
      if (!navigator.onLine) throw new ApiError(0, [t("graph.searchOffline")]);
      const { select_ai_start_ids: ids, select_ai_start_token: token, ...result } = await searchGraph(scope, input, start);
      return { result, ids, token, input };
    },
    retry: false,
    onMutate: () => revision.current,
    onError: (_error, _input, started) => {
      if (started === revision.current) setLayers(undefined);
    },
    onSuccess: ({ result, input }, _sent, started) => {
      if (started !== revision.current) return;
      setExpired(false);
      form.setShown(false);
      if (input.op === "search") setLastSearch(input);
      if (input.op === "neighbors" && layers && (!input.cursor || layers.additions.has(input.node_id))) {
        const updated = expand(layers, input.node_id, result, input.direction, input.cursor, input.prefer_new_evidence);
        if (updated.base === result) {
          setBaseInput(input);
          setPageView(undefined);
          setGeneration((n) => n + 1);
        }
        setLayers(updated);
      } else {
        if (!input.cursor) setPageView(undefined);
        setBaseInput(input);
        setLayers({ base: result, additions: new Map() });
        setGeneration((n) => n + 1);
      }
    },
  });
  function invalidate(reason: false | "references" | "export") {
    // 失効や公開の前に開始した検索・隣接展開・ページ移動の応答で古い図を復元しない。
    revision.current += 1;
    search.reset();
    setLayers(undefined);
    setLastSearch(undefined);
    setBaseInput(undefined);
    setPageView(undefined);
    setExpired(reason);
  }
  const citation = useGraphCitations(scope.profileId, names, () => invalidate("references"));
  const usePlan = scope.selectAi && mode === "question";
  // 通信障害なら経路だけを再取得する。端点が失効した場合は元の検索に戻す。
  const retryPath = search.variables?.op === "paths" && search.error instanceof ApiError &&
    (search.error.status === 0 || search.error.status === 408 || search.error.status >= 500);
  const previous = search.variables?.op === "search" || retryPath ? search.variables : lastSearch;
  // モデルを呼ぶ検索は、失敗しても同じ要求を送り直すボタンを出さない。
  const usesModel = previous?.op === "search" && ["vector", "hybrid", "select_ai"].includes(previous.strategy);
  function changeMethod(next: Method) {
    setAllowStarts(false);
    setMethod(next);
    form.onMethod?.(next);
  }
  function changeDocument(id: string) {
    setAllowStarts(false);
    setDocumentId(id);
    setLayers(undefined);
    setBaseInput(undefined);
    setLastSearch(undefined);
    setExpired(false);
    search.reset();
  }
  function submit(browse: boolean) {
    if (search.isPending || invalidDoc || checkingDoc || (!browse && !query.trim())) return;
    if (strategy === "citation") {
      if (!browse && citeAi && !documentId) {
        setAllowStarts(false);
        void citation.open(query.trim());
      }
      return;
    }
    if (browse) form.required?.clear();
    setAllowStarts(!browse && strategy === "select_ai");
    search.mutate({ op: "search", mode: browse ? "browse" : mode, question: browse ? "" : query.trim(), strategy: browse ? "keyword" : strategy,
      ...(!browse && documentId && { alias_document_id: documentId }) });
  }
  const current = search.data;
  const start = allowStarts && usePlan && scope.profileId && scope.planKbId && !invalidDoc && !checkingDoc &&
    current?.result === layers?.base && current?.result.fallback_reason === "start" && current.ids?.length && current.token &&
    current.input.op === "search" && current.input.mode === "question" && current.input.strategy === "select_ai" &&
    current.input.question === query.trim() && (current.input.alias_document_id ?? "") === documentId
    ? { ids: current.ids, kbId: scope.planKbId, submit: (id: string) => {
      if (search.isPending || !current.token || !current.ids?.includes(id)) return;
      setAllowStarts(false);
      search.mutate({ ...current.input, start: { select_ai_start_id: id, select_ai_start_token: current.token } });
    } } : undefined;
  // 展開・ページ送りは今の結果を保つ操作なので、結果を入れ替える検索（経路を含む）のときだけ前の結果の案内を実行中の表示に替える。
  const sent = search.isPending ? search.variables : undefined;
  const formOpen = !screen.full || form.shown || !layers?.base.nodes.length || invalidDoc;
  const paths = sent?.op === "paths" && !sent.cursor;
  // スピナーは押したボタンが担う。質問の欄を閉じていて検索ボタンが無いときだけ表示の側で回す（§3.7）。
  const searching = paths ? { label: t("graph.paths.running"), spinner: false, paths } :
    sent?.op !== "search" || sent.cursor ? undefined :
    { label: t(sent.start ? "graph.start.running" : "graph.searching"), spinner: !formOpen, paths };
  const face: Face = citation.view ? "citation" : !formOpen ? "covered" :
    layers || search.isPending || search.isError || expired || invalidDoc ? "results" : "start";
  useLayoutEffect(() => {
    setFace(face);
    return () => setFace("start");
  }, [face, setFace]);
  useImperativeHandle(ref, () => ({ submit: () => submit(false), edited: () => setAllowStarts(false) }));
  if (citation.view) {
    const { view } = citation;
    return <>
      {view.kind === "loading" && <TimedLoadingState operationKey="graph-citations" label={t("graph.cite.loading")}><Skeleton className="h-48 w-full" /></TimedLoadingState>}
      {view.kind === "failed" && <>
        <Banner severity="warning" title={view.reason === "offline" ? t("graph.searchOffline") :
          view.reason === "stale" ? t("graph.references.stale") : t(`graph.cite.${view.reason}`)} />
        <Button variant="secondary" onClick={citation.close}>{t("graph.citationResult.back")}</Button>
      </>}
      {view.kind === "result" && <>
        {view.question && <p lang={resolveContentLang(undefined, view.question)} className="line-clamp-2 break-words text-sm" title={view.question}>{view.question}</p>}
        <GraphCitationResults data={view.data} names={names} full={screen.full} onBack={citation.close}
          profileId={scope.profileId} answerLimit={scope.answerLimit} question={view.question ??
            (lastSearch?.op === "search" && lastSearch.mode === "question" ? lastSearch.question : undefined)} />
      </>}
    </>;
  }
  const methods = <>
    <SelectField id="graph-mode-input" width="sm" size="sm" labelPlacement="inline" label={t("graph.mode")} value={mode} onValueChange={(value) => changeMethod({ mode: value,
      // 選んだ検索方法は、次の検索対象でも使えるなら保つ。
      strategy: value === "entity" && !["keyword", "sql", "pgq"].includes(strategy) ? "keyword" : strategy })}
      options={([ "question", "entity" ] as const).map((value) => ({ value, label: t(`graph.${value}`) }))} />
    <SelectField id="graph-strategy" width="md" size="sm" labelPlacement="inline" label={t("graph.strategy")} value={strategy} onValueChange={(value) => changeMethod({ mode, strategy: value })}
      options={[{ value: "keyword", label: t("graph.keyword") },
        { value: "sql", label: t("graph.sql") }, { value: "pgq", label: t("graph.pgq") },
        ...(scope.vector && mode === "question" ? [
          { value: "vector" as const, label: t("graph.vector") },
          { value: "hybrid" as const, label: t("graph.hybrid") }] : []),
        ...(citeAi && mode === "question" && !documentId ? [{ value: "citation" as const, label: t("graph.cite.strategy") }] : []),
        ...(usePlan ? [{ value: "select_ai" as const, label: t("graph.select_ai") }] : [])]} />
    {scope.kbId && strategy !== "citation" && <Button size="sm" variant="secondary" aria-pressed={useAliases} disabled={search.isPending}
      onClick={() => { setAllowStarts(false); setUseAliases(!useAliases); if (documentId) changeDocument(""); }}>
      {t("graph.alias.context")}
    </Button>}
  </>;
  const methodDetails = <>
    {strategy !== "citation" && useAliases && !documents.isError && (documents.isFetching ? <Skeleton className="h-10" /> :
        !documents.data?.items.length ? <p className="text-sm">{t("graph.alias.noDocs")}</p> : <>
          <SelectField id="graph-alias-doc" label={t("graph.alias.choose")} value={documentId} disabled={search.isPending}
            options={[...(invalidDoc ? [{ value: documentId, label: t("graph.select"), disabled: true }] : []),
              { value: "", label: t("graph.alias.none") }, ...documents.data.items.map((item, i) => ({
              value: item.id, label: t("graph.choice", { index: i + 1, label: item.name }),
            }))]} onValueChange={changeDocument} />
          <p className="text-xs text-fg-muted">{t("graph.alias.hint")}</p>
          {documents.data.partial && <Banner severity="warning" title={t("graph.alias.partial")} />}
        </>)}
    {(strategy === "sql" || strategy === "pgq") && <p className="text-sm text-fg-muted">{t("graph.fixedHint")}</p>}
  </>;
  return <>
    {form.controls && createPortal(<>
          {!scope.profileId && methods}
          {kb && <Button size="sm" variant="secondary" disabled={search.isPending} onClick={() => edit({})}>{t("graph.changeList")}</Button>}
          <Button type="button" size="sm" variant="secondary" icon={Network} disabled={strategy === "citation" || search.isPending || invalidDoc || checkingDoc} onClick={() => submit(true)}>{t("graph.browse")}</Button>
      <div className="w-full space-y-3 empty:hidden">
        {/* 検索対象と検索方法は、RAG 検索と同じ「詳細条件」に入れる（#7159）。ナレッジベース詳細は 1 行に並べる。 */}
        {scope.profileId && <Disclosure data-testid="graph-advanced" summaryProps={{ "data-testid": "graph-advanced-toggle" }}
          size="sm" surface="sunken" icon={SlidersHorizontal} summary={t("search.filters.advanced")}
          meta={!form.advanced && (mode !== firstMethod.mode || strategy !== firstMethod.strategy || useAliases) ?
            <StatusBadge variant="info" label={t("search.filters.active")} /> : undefined}
          open={form.advanced} onOpenChange={form.setAdvanced}>
          {form.advanced && <div className="space-y-3">
            <div className="flex flex-wrap items-end gap-3">{methods}</div>
            {methodDetails}
          </div>}
        </Disclosure>}
        {strategy !== "citation" && useAliases && !documents.isFetching && (documents.isError || invalidDoc) && <>
          <Banner severity="warning" title={t("graph.alias.unavailable")} />
          <div className="flex flex-wrap gap-2">
            {invalidDoc && <Button variant="secondary" disabled={search.isPending} onClick={() => changeDocument("")}>
              {t("graph.alias.clear")}
            </Button>}
            <Button variant="secondary" onClick={() => void documents.refetch()}>{t("common.retry")}</Button>
          </div>
        </>}
        {!scope.profileId && methodDetails}
      </div>
    </>, form.controls)}
    {form.action && createPortal(<Button type="button" size="lg" icon={Search} loading={search.isPending && !paths} disabled={paths || invalidDoc || checkingDoc || (!form.required && !query.trim())}
      onClick={form.submit}>{t("search.button")}</Button>, form.action)}
    {expired && <Banner severity="warning" title={t(expired === "references" ? "graph.references.stale" : "graph.exportFailed")} />}
    {!invalidDoc && (search.isError ? <ApiErrorState error={search.error} fallback={t("graph.error")} onRetry={usesModel || search.variables.cursor ? undefined : () => search.mutate(previous ?? search.variables)} /> :
      search.isPending && !layers ? <TimedLoadingState operationKey="graph-search" label={t("graph.searching")}><Skeleton className="h-48 w-full" /></TimedLoadingState> :
      layers && <GraphResults
        recommendKbIds={recommend && names.size <= 200 ? [...names.keys()] : undefined}
        onSuggest={scope.profileId && names.size > 1 && names.size <= 200 ? (source) => void citation.open(source, true) : undefined}
        onCite={scope.profileId && names.size <= 200 ? (source, manualQuestion) => void citation.open(source, false, manualQuestion) : undefined} start={start} searching={searching} full={screen.full} scope={scope} onStale={(reason) => invalidate(reason ?? "export")} key={generation} answerLimit={scope.answerLimit} profileId={scope.profileId} question={lastSearch?.op === "search" && lastSearch.mode === "question" ? lastSearch.question : undefined} layers={layers} busy={search.isPending} action={screen.full ? null : screen.action}
        initialView={pageView} pathRequest={baseInput?.op === "paths" ? baseInput : undefined}
        onPage={(cursor, view) => {
          if (baseInput && !search.isPending) {
            setPageView(view);
            search.mutate({ ...baseInput, cursor });
          }
        }}
        onEdit={kb ? (item) => edit({ item }) : undefined}
        onSearch={(input) => { if (!search.isPending) search.mutate(input); }}
        onCollapse={(id) => setLayers(collapse(layers, id))} />)}
    <p role="status" className="sr-only">
      {!invalidDoc && search.isSuccess && baseInput?.op === "paths" && layers?.base.nodes.length === 0 && t("graph.noPath")}
    </p>
    {kb && editing && <GraphGovernance kbId={kb} item={editing.item} onClose={() => edit(undefined)}
      onPublish={() => invalidate(false)} />}
  </>;
}
