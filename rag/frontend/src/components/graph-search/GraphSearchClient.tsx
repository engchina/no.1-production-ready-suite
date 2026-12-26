import {
  ApiErrorDetailList, Banner, Button, ButtonLink, Card, CardContent, ErrorState, FieldActionRow, FilterSelect, PageBody, PageHeader, presentApiError,
  Skeleton, TextareaField, TimedLoadingState, useGraphFullscreen,
} from "@production-ready/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FileKey, Network, Search } from "lucide-react";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { SearchAnswerProfileSelect, SearchAnswerProfileSelectSkeleton } from "@/components/search-answer-profiles/SearchAnswerProfileSelect";
import { useFileScope, type FileCount, type FileScope, type PickedFile } from "@/components/search/file-scope";
import { AskChatButton } from "@/components/search/AskChatButton";
import { CategoryFilterButton } from "@/components/search/CategoryFilter";
import { useCategoryScope, type ActiveCategoryFilters } from "@/components/search/category-filter";
import { FileScopeBar } from "@/components/search/FileScopeBar";
import { useRequiredSearchInputs } from "@/components/search/useRequiredSearchInputs";
import { useAuth } from "@/components/security/AuthProvider";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { isSubmitEnter } from "@/lib/keyboard";
import { useAllSearchAnswerProfiles } from "@/lib/queries";
import { canOpenRoute } from "@/lib/route-permissions";
import { APP_ROUTES } from "@/lib/routes";
import { sameShape, useWorkspaceState } from "@/lib/workspace-state";
import { addFound, clearFound, collapse, combine, expand, grow, hide, restore, searchGraph, visible, type Layers, type Result, type Scope, type Search as Operation } from "./graph";
import { GraphResults } from "./GraphResults";

/** 画面を離れても残す入力。戻っても検索は送り直さない（RAG 検索・Wiki 検索と同じ。#7155）。 */
type SavedInput = { profileId: string; kbId: string; query: string };
const firstInput: SavedInput = { profileId: "", kbId: "", query: "" };
const isSavedInput = (value: unknown): value is SavedInput => sameShape(value, firstInput);

export function GraphSearchClient() {
  const profiles = useAllSearchAnswerProfiles({ status: "ACTIVE" });
  const [input, setInput] = useWorkspaceState("graph.search", firstInput, isSavedInput);
  const { profileId, kbId } = input;
  // 選択欄は同じ項目を選び直しても知らせるので、対象が変わったときだけナレッジベースの絞り込みを戻す。
  const patch = (next: Partial<SavedInput>) => setInput((old) => ({ ...old, ...next }));
  const profile = profiles.data?.items.find((p) => p.id === profileId);
  const scope = useQuery({
    queryKey: ["graph-scope", profileId], enabled: !!profile, retry: false, refetchOnWindowFocus: "always",
    queryFn: ({ signal }) => request<{ knowledge_bases: { id: string; name: string }[]; file_limit: number }>(
      `/api/graph/profiles/${encodeURIComponent(profileId)}/scope`, { signal }),
  });
  const files = useFileScope(profileId, scope.data?.file_limit);
  const categories = useCategoryScope(profileId);
  const kbs = scope.data?.knowledge_bases ?? [];
  const kb = kbs.find((item) => item.id === kbId);
  const unavailable = scope.isSuccess && !!kbId && !kb;
  const valid = profiles.isSuccess && profile && scope.isSuccess && kbs.length > 0 && !unavailable;
  const required = useRequiredSearchInputs({
    profileId: profile?.id, profileInputId: "graph-profile", question: input.query, questionInputId: "graph-input",
  });
  const picker = <>
    {profiles.isPending ? <SearchAnswerProfileSelectSkeleton compact /> :
      profiles.isError ? <ApiErrorState error={profiles.error} fallback={t("search.searchAnswerProfileError")} onRetry={() => void profiles.refetch()} /> :
      <div className="min-w-0 flex-1 basis-52 sm:max-w-[var(--searchable-field-max-width)]">
        <SearchAnswerProfileSelect id="graph-profile" compact items={profiles.data.items} value={profile?.id ?? null} error={required.profileError}
          onChange={(id) => { if (id !== profileId) patch({ profileId: id, kbId: "" }); }} />
      </div>}
    {profile && (scope.isError ? <ApiErrorState error={scope.error} fallback={t("graph.scopeError")} onRetry={() => void scope.refetch()} /> :
      scope.isPending ? <Skeleton className="h-9 w-48" /> :
      kbs.length === 0 ? <Banner severity="warning" title={t("graph.noScope")} /> :
        <><FilterSelect id="graph-kb" label={t("wiki.search.kb")} value={kbId} defaultValue="" size="sm" width="md"
          options={[...(unavailable ? [{ value: kbId, label: t("graph.select"), disabled: true }] : []),
            { value: "", label: t("wiki.search.allKb") }, ...kbs.map((k) => ({ value: k.id, label: k.name }))]}
          onValueChange={(id) => { if (id !== kbId) patch({ kbId: id }); }} />
          <CategoryFilterButton idPrefix="graph" filters={categories.filters} onChange={categories.set} /></>)}
  </>;
  const notes = profile && scope.isSuccess && unavailable && kbs.length > 0 && <Banner severity="warning" title={t("graph.scopeChanged")} />;
  return <>
    <PageHeader wide title={t("nav.graphSearch")} subtitle={t("graph.subtitle")} />
    <PageBody wide>
      {profiles.isSuccess && !profiles.data.items.length ?
        <Card><CardContent className="pt-5"><EmptyState title={t("search.searchAnswerProfileRequired.title")} hint={t("search.searchAnswerProfileRequired.hint")} /></CardContent></Card> :
        <GraphScreen picker={picker} notes={notes} saved={input} onSave={patch} required={required} waiting={!profiles.isSuccess || !!profile}
          guide={!profiles.isError && !scope.isError && !unavailable && !(profile && scope.isSuccess && !kbs.length)}
          workspace={valid ? {
            key: JSON.stringify([profileId, kb?.id, kbs.map((k) => k.id)]),
            files,
            categories: categories.active,
            names: new Map((kb ? [kb] : kbs).map((item) => [item.id, item.name])),
            scope: { profileId, kbId: kb?.id, name: [profile.name, kb?.name].filter(Boolean).join(" / ") },
          } : undefined} />}
    </PageBody>
  </>;
}

type Workspace = { scope: Scope; names?: Map<string, string>; files?: FileScope; categories?: ActiveCategoryFilters };

/** 質問の欄（1 枚のカード）と結果。欄は対象を選ぶ前から出し、対象を変えても質問の文とフォーカスを保つ（#7146）。 */
function GraphScreen({ picker, notes, guide, workspace, saved, onSave, required, waiting }: {
  picker: ReactNode; notes: ReactNode; guide: boolean; workspace?: Workspace & { key: string };
  saved: SavedInput; onSave: (next: Partial<SavedInput>) => void;
  /** 未選択のプロファイルと空の質問の確認。 */
  required: ReturnType<typeof useRequiredSearchInputs>;
  /** 対象の読み込み中か、選んだ対象では検索できない（理由は別に表示している）。 */
  waiting: boolean;
}) {
  const screen = useGraphFullscreen();
  const [query, setQuery] = useState(saved.query);
  const [showForm, setShowForm] = useState(false);
  const [face, setFace] = useState<Face>("start");
  const [controls, setControls] = useState<HTMLElement | null>(null);
  const [action, setAction] = useState<HTMLElement | null>(null);
  const search = useRef<SearchHandle>(null);
  const asking = face !== "covered";
  const { key, ...props } = workspace ?? { key: "" };
  // 全画面の間に対象が失効したら、選ぶ欄と理由を全画面の中に出す。
  const setup = !screen.full || !workspace;
  const submit = () => { if (required.check()) search.current?.submit(); };
  return <section {...screen.attributes} aria-label={t("nav.graphSearch")} className={`min-w-0 ${guide && face === "start" && !screen.full ? "space-y-6" : "space-y-3"}`}>
    {screen.full && <div className="pr-graph-screen-bar">
      <strong className="truncate">{workspace?.scope.name}</strong>
      <Button size="sm" variant="secondary" aria-expanded={showForm} onClick={() => setShowForm(!showForm)}>{t("wiki.search.questionToggle")}</Button>
      {screen.action}
    </div>}
    {(asking || setup) && <Card className="pr-graph-question">
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap items-start gap-3">
          {setup && picker}
          <div ref={setControls} className="contents" />
        </div>
        {setup && notes}
        {asking && <div className={setup ? "border-t border-border pt-3" : undefined}><FieldActionRow footer={required.questionError} actions={workspace ? <div ref={setAction} className="contents" /> :
          <Button type="button" size="lg" icon={Search} disabled={waiting} onClick={submit}>{t("search.button")}</Button>}>
          <TextareaField id="graph-input" label={t("nav.graphSearch")} labelHidden className="space-y-0" width="full" rows={guide && face === "start" ? 3.5 : 2} maxLength={4096}
            {...required.questionProps} value={query} placeholder={t("graph.input")} onChange={(e) => { setQuery(e.target.value); onSave({ query: e.target.value }); }}
            onKeyDown={(e) => { if (isSubmitEnter(e) && !e.shiftKey) { e.preventDefault(); submit(); } }} />
        </FieldActionRow></div>}
      </CardContent>
    </Card>}
    {guide && face === "start" && <Card><CardContent className="pt-5">
      <EmptyState title={t("search.initialPrompt")} />
    </CardContent></Card>}
    {workspace && <GraphWorkspace ref={search} key={key} {...props} scope={workspace.scope} screen={screen}
      form={{ query, submit, required, controls, action, shown: showForm, setShown: setShowForm, setFace }} />}
  </section>;
}

/** ナレッジベースの公開中の Graph の図。開いたらすぐ全体を読み、中は名前で探す（D-7176）。 */
export function GraphFigure({ id, name }: { id: string; name: string }) {
  const screen = useGraphFullscreen();
  return <section {...screen.attributes} aria-label={t("graph.figure")} className="min-w-0 space-y-3">
    {screen.full && <div className="pr-graph-screen-bar">
      <strong className="truncate">{name}</strong>
      {screen.action}
    </div>}
    <GraphWorkspace scope={{ kbId: id, name }} names={new Map([[id, name]])} screen={screen} />
  </section>;
}

/** 質問の欄の見せ方。start: 検索の前、results: 欄と結果、covered: 全画面で欄を閉じている。 */
type Face = "start" | "results" | "covered";
type QuestionForm = {
  query: string; submit: () => void;
  required: ReturnType<typeof useRequiredSearchInputs>;
  controls: HTMLElement | null; action: HTMLElement | null;
  shown: boolean; setShown: (shown: boolean) => void; setFace: (face: Face) => void;
};
/** 質問の欄（カード側）から、検索を実行する。 */
type SearchHandle = { submit: () => void };

const browse: Extract<Operation, { op: "search" }> = { op: "search", mode: "browse", question: "" };

/** `ids` のファイルと `filters` の分類に絞った検索（空なら全部）。続きの件数は引き継がない。 */
function within(input: Extract<Operation, { op: "search" }>, ids: string[], filters: ActiveCategoryFilters = {}): Operation {
  return { op: "search", mode: input.mode, question: input.question, ...(ids.length && { document_ids: ids }), ...(Object.keys(filters).length && { filters }) };
}

/** 同じ検索の続き（件数だけを増やした要求）か。 */
function continues(base: Operation | undefined, input: Operation) {
  return !!input.limit && JSON.stringify({ ...base, limit: 0 }) === JSON.stringify({ ...input, limit: 0 });
}

/** 通信障害（権限の失効ではないので、読んである図を残して再試行できる）。 */
function transient(error: unknown) {
  return error instanceof ApiError && (error.status === 0 || error.status === 408 || error.status >= 500);
}

/** 検索の失敗。認証情報が原因と分かるときだけ、直し方を権限に合わせて出す（messaging.md §3.4.1）。 */
function SearchFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { hasPermission } = useAuth();
  if (!(error instanceof ApiError && error.errorCode === "GRAPH_CREDENTIAL_UNAVAILABLE"))
    return <ApiErrorState error={error} fallback={t("graph.error")} onRetry={onRetry} />;
  const canFix = canOpenRoute(APP_ROUTES.settingsGraphCredential, hasPermission);
  return <ErrorState message={t("graph.credentialError") + t(canFix ? "graph.credentialFix" : "graph.credentialAsk")}
    onRetry={onRetry} retryLabel={t("common.retry")}
    details={<ApiErrorDetailList details={presentApiError(error, "").details} defaultOpen={false} />}
    action={canFix && <ButtonLink linkComponent={Link} variant="secondary" size="sm" icon={FileKey}
      to={APP_ROUTES.settingsGraphCredential}>{t("settings.graph.openCredential")}</ButtonLink>} />;
}

/** 検索の実行と結果。`form` が無ければ（ナレッジベースの図）、開いたときに全体を読む。 */
function GraphWorkspace({ ref, scope, names = new Map<string, string>(), files, categories, screen, form }: Workspace & {
  ref?: Ref<SearchHandle>; screen: ReturnType<typeof useGraphFullscreen>; form?: QuestionForm;
}) {
  const setFace = form?.setFace;
  const [layers, setLayers] = useState<Layers>();
  const [lastSearch, setLastSearch] = useState<Operation>();
  const [baseInput, setBaseInput] = useState<Operation>();
  const [generation, setGeneration] = useState(0);
  // 対象を変えるとこの部品ごと捨てる。前の対象の応答が遅れて届いても、今の候補を替えない。
  const [candidates, setCandidates] = useState<FileCount[]>([]);
  // 図を読み直して名前の欄を作り直すときに、探していた名前を引き継ぐ。
  const [name, setName] = useState("");
  // 押したボタンが結果と入れ替わって消えたときに、フォーカスを移す先。
  const landing = useRef<string>(undefined);
  const search = useMutation({
    // オフライン中の要求を保留すると、対象を変えた後の再接続でも実行される。
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (input: Operation) => {
      if (!navigator.onLine) throw new ApiError(0, [t("graph.searchOffline")]);
      return { result: await searchGraph(scope, input), input };
    },
    retry: false,
    onError: (error, input) => {
      if (!transient(error) || !(input.op === "neighbors" || continues(baseInput, input))) setLayers(undefined);
    },
    onSuccess: ({ result, input }) => {
      form?.setShown(false);
      if (input.op === "search") {
        setLastSearch(input);
        setCandidates(result.files ?? []);
      }
      const more = continues(baseInput, input);
      const updated = !layers ? undefined : more ? grow(layers, result) :
        input.op === "neighbors" ? expand(layers, input.node_id, result, input.direction, input.limit) : undefined;
      // 版が替わっていて足せない隣を、図の代わりに出さない。
      if (layers && !updated && input.op === "neighbors" && whole) {
        run(whole);
        return;
      }
      if (!updated) {
        setBaseInput(input);
        setGeneration((n) => n + 1);
      }
      setLayers(updated ?? { base: result, additions: new Map() });
    },
  });
  const mutate: (input: Operation) => void = search.mutate;
  const kbFigure = !form;
  useEffect(() => { if (kbFigure) mutate(browse); }, [kbFigure, mutate]);
  // 全体を出している（か、経路の前に出していた）ときの、読み直しの要求。読み足した件数を保つ。
  const whole = lastSearch?.op === "search" && lastSearch.mode === "browse" ? lastSearch : undefined;
  function receive(name: string, result?: Result, focus?: string) {
    if (!layers) return;
    setName(name);
    const next = result ? addFound(layers, result, focus) : clearFound(layers);
    if (!next) {
      run(whole ?? browse, "graph-find");
      return;
    }
    setLayers(next);
    // 上限で図に出せなかった当たりへは移らない。
    return visible(next).some((node) => node.id === focus) ? combine(next) : undefined;
  }
  /** 結果の中の操作。終わったときに押したボタンが無ければ、件数の行か、読み直す前の名前の欄へフォーカスを移す。 */
  function run(input: Operation, focus = "graph-stats") {
    landing.current = focus;
    mutate(input);
  }
  useEffect(() => {
    if (search.isPending || !landing.current) return;
    const lost = document.activeElement === document.body || document.activeElement?.matches(":disabled");
    if (lost) document.getElementById(landing.current)?.focus();
    landing.current = undefined;
  }, [search.isPending]);
  // 通信障害なら経路だけを再取得する。端点が失効した場合は元の検索に戻す。
  const retryPath = search.variables?.op === "paths" && transient(search.error);
  const previous = search.variables?.op === "search" || retryPath ? search.variables : lastSearch;
  function submit(whole: boolean) {
    if (!form || search.isPending || (!whole && !form.query.trim())) return;
    if (whole) form.required.clear();
    mutate(within(whole ? browse : { op: "search", mode: "question", question: form.query.trim() }, files?.ids ?? [], categories));
  }
  /** 選んだファイルで、直前の検索をやり直す。経路を出していたときも、元の検索に戻る。 */
  function changeFiles(next: PickedFile[]) {
    const last = search.variables?.op === "search" ? search.variables : lastSearch;
    if (!files || search.isPending) return;
    files.set(next);
    if (last?.op === "search") mutate(within(last, next.map((file) => file.id), last.filters));
  }
  const asked = previous?.op === "search" && previous.mode === "question" ? previous.question : undefined;
  const control = files && { scope: files, candidates, categories: lastSearch?.op === "search" ? lastSearch.filters : undefined, onChange: changeFiles, busy: search.isPending,
    action: scope.profileId && <AskChatButton profileId={scope.profileId} question={asked} /> };
  // 展開と続きは今の結果を保つ操作なので、結果を入れ替える検索（経路を含む）のときだけ前の結果の案内を実行中の表示に替える。
  const sent = search.isPending ? search.variables : undefined;
  const growing = !!layers && !!sent && continues(baseInput, sent);
  const formOpen = !form || !screen.full || form.shown || !(layers?.base.nodes.length || layers?.base.sources?.length);
  const paths = sent?.op === "paths" && !growing;
  // スピナーは押したボタンが担う。質問の欄を閉じていて検索ボタンが無いときだけ表示の側で回す（§3.7）。
  const searching = paths ? { label: t("graph.paths.running"), spinner: false, paths } :
    sent?.op !== "search" || growing ? undefined :
    { label: t("graph.searching"), spinner: !formOpen, paths };
  const face: Face = !formOpen ? "covered" :
    layers || search.isPending || search.isError ? "results" : "start";
  useLayoutEffect(() => {
    setFace?.(face);
    return () => setFace?.("start");
  }, [face, setFace]);
  useImperativeHandle(ref, () => ({ submit: () => submit(false) }));
  const back = kbFigure && <Button size="sm" variant="secondary" icon={Network} loading={sent?.op === "search"}
    disabled={search.isPending && sent?.op !== "search"} onClick={() => run(whole ?? browse)}>{t("graph.backToWhole")}</Button>;
  return <>
    {form?.controls && createPortal(<Button type="button" size="sm" variant="secondary" icon={Network} disabled={search.isPending}
      onClick={() => submit(true)}>{t("graph.browse")}</Button>, form.controls)}
    {form?.action && createPortal(<Button type="button" size="lg" icon={Search} loading={search.isPending && !paths} disabled={paths}
      onClick={form.submit}>{t("search.button")}</Button>, form.action)}
    {/* 結果が無い間も欄を残す。検索中に消すと、続けて失敗したときにフォーカスを失う。 */}
    {!layers && (search.isError || search.isPending) && control && files.files.length + candidates.length > 0 &&
      <Card><FileScopeBar {...control} /></Card>}
    {search.isError && !layers ? <>
      <SearchFailure error={search.error} onRetry={() => run(previous ?? search.variables)} />
      {retryPath && back}
    </> :
      search.isPending && !layers ? <TimedLoadingState operationKey="graph-search" label={t("graph.searching")}><Skeleton className="h-48 w-full" /></TimedLoadingState> :
      layers && <GraphResults
        names={names} files={control} searching={searching} full={screen.full} key={generation} profileId={scope.profileId} layers={layers} busy={search.isPending} action={screen.full ? null : screen.action}
        pathRequest={baseInput?.op === "paths" ? baseInput : undefined} growing={growing}
        find={form ? undefined : { kbId: scope.kbId!, initialName: name, onFound: receive }}
        failure={search.isError ? { error: search.error, onRetry: () => run(search.variables) } : undefined}
        back={baseInput?.op === "paths" && back}
        onMore={(limit) => { if (baseInput && !search.isPending) run({ ...baseInput, limit }); }}
        onSearch={(input) => { 
          if (search.isPending) return;
          if (input.op === "paths") setName("");
          run(input);
        }}
        onCollapse={(id) => setLayers(collapse(layers, id))}
        onHide={(ids) => setLayers(hide(layers, ids))} onRestore={() => setLayers(restore(layers))} />}
    <p role="status" className="sr-only">
      {search.isSuccess && baseInput?.op === "paths" && layers?.base.nodes.length === 0 && t("graph.noPath")}
    </p>
  </>;
}
