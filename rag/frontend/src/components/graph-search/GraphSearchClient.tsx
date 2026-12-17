import {
  Banner, Button, Card, CardContent, Disclosure, FieldActionRow, FilterSelect, PageBody, PageHeader, SelectField,
  resolveContentLang, Skeleton, TextareaField, TimedLoadingState, useGraphFullscreen,
} from "@production-ready/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Network, Search } from "lucide-react";
import { useRef, useState } from "react";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { SearchAnswerProfileSelect, SearchAnswerProfileSelectSkeleton } from "@/components/search-answer-profiles/SearchAnswerProfileSelect";
import { useGraphPermissions } from "@/components/graph-search/useGraphPermissions";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { isSubmitEnter } from "@/lib/keyboard";
import { useAllSearchAnswerProfiles } from "@/lib/queries";
import { collapse, expand, searchGraph, type Layers, type Scope, type Search as Operation, type Start } from "./graph";
import { GraphGovernance, type GovernanceItem } from "./GraphGovernance";
import { GraphCitationResults } from "./GraphCitationResults";
import { useGraphCitations } from "./useGraphCitations";
import { GraphResults } from "./GraphResults";

export function GraphSearchClient() {
  const profiles = useAllSearchAnswerProfiles({ status: "ACTIVE" });
  const [profileId, setProfile] = useState("");
  const [kbId, setKb] = useState("");
  const profile = profiles.data?.items.find((p) => p.id === profileId);
  const scope = useQuery({
    queryKey: ["graph-scope", profileId], enabled: !!profile, retry: false, refetchOnWindowFocus: "always",
    queryFn: ({ signal }) => request<{ source_recommendation?: boolean; citation_select_ai?: boolean; answer_limit?: number; vector?: boolean; knowledge_bases: { id: string; name: string; select_ai?: boolean; citation_select_ai?: boolean }[] }>(
      `/api/graph/profiles/${encodeURIComponent(profileId)}/scope`, { signal }),
  });
  const kbs = scope.data?.knowledge_bases ?? [];
  const kb = kbs.find((item) => item.id === kbId);
  const unavailable = !!kbId && !kb;
  const planKb = kb ?? (kbs.length === 1 ? kbs[0] : undefined);
  const selectAi = !!planKb?.select_ai;
  const citeAi = (!!kb || kbs.length <= 200) && !!(kb ? kb.citation_select_ai : scope.data?.citation_select_ai);
  const valid = profiles.isSuccess && profile && scope.isSuccess && kbs.length > 0 && !unavailable;
  return <>
    <PageHeader wide title={t("nav.graphSearch")} subtitle={t("graph.subtitle")} />
    <PageBody wide>
      <Card><CardContent className="flex flex-wrap items-end gap-3 pt-4">
        {profiles.isPending ? <SearchAnswerProfileSelectSkeleton compact /> :
          profiles.isError ? <ApiErrorState error={profiles.error} fallback={t("search.searchAnswerProfileError")} onRetry={() => void profiles.refetch()} /> :
          !profiles.data.items.length ? <EmptyState title={t("search.searchAnswerProfileRequired.title")} hint={t("search.searchAnswerProfileRequired.hint")} /> :
          <div className="min-w-0 flex-1 basis-60 sm:max-w-[var(--searchable-field-max-width)]">
            <SearchAnswerProfileSelect id="graph-profile" compact items={profiles.data.items} value={profile?.id ?? null}
              onChange={(id) => { setProfile(id); setKb(""); }} />
          </div>}
        {profile && (scope.isError ? <ApiErrorState error={scope.error} fallback={t("graph.scopeError")} onRetry={() => void scope.refetch()} /> :
          scope.isPending ? <Skeleton className="h-9 w-48" /> :
          kbs.length === 0 ? <Banner severity="warning" title={t("graph.noScope")} /> :
            <FilterSelect id="graph-kb" label={t("wiki.search.kb")} value={kbId} defaultValue="" size="sm" width="md"
              options={[...(unavailable ? [{ value: kbId, label: t("graph.select"), disabled: true }] : []),
                { value: "", label: t("wiki.search.allKb") }, ...kbs.map((k) => ({
                  value: k.id, label: k.name, badge: k.select_ai || k.citation_select_ai ? t("graph.planAvailable") : undefined,
                }))]}
              onValueChange={setKb} />)}
        {valid && !kb && kbs.length > 200 && <p className="min-w-0 text-sm text-fg-muted">{t("graph.cite.limit")}</p>}
        {valid && citeAi && <p className="min-w-0 text-sm text-fg-muted">{t("graph.cite.hint")}</p>}
        {valid && !citeAi && (selectAi || (!kb && kbs.some((item) => item.select_ai))) && (
          <p className="min-w-0 text-sm text-fg-muted">
            {t(selectAi ? "graph.planReady" : "graph.planChoose")}
          </p>
        )}
        {profile && scope.isSuccess && unavailable && kbs.length > 0 && <Banner severity="warning" title={t("graph.scopeChanged")} />}
      </CardContent></Card>
      {valid && <GraphWorkspace key={JSON.stringify([profileId, kb?.id, selectAi, citeAi, scope.data.source_recommendation, scope.data.vector, scope.data.answer_limit, kbs.map((k) => k.id)])}
        recommend={scope.data.source_recommendation === true} citeAi={citeAi} names={new Map((kb ? [kb] : kbs).map((item) => [item.id, item.name]))}
        scope={{ profileId, answerLimit: scope.data.answer_limit, selectAi, planKbId: planKb?.id, vector: scope.data.vector, kbId: kb?.id, name: [profile.name, kb?.name].filter(Boolean).join(" / ") }} />}
    </PageBody>
  </>;
}

export function PublishedGraph({ id, name, publishedBuild }: { id: string; name: string; publishedBuild?: string }) {
  const [open, setOpen] = useState(false);
  const access = useGraphPermissions(id);
  if (!access.any) return null;
  return <Disclosure summaryProps={{ "data-surface-tint-hover": "neutral" }} icon={Network} summary={t("graph.published")} description={t("graph.publishedHint")}
    data-testid="kb-published-graph" open={open} onOpenChange={setOpen}>
    {open && <GraphWorkspace key={JSON.stringify([id, publishedBuild])} scope={{ kbId: id, name }} />}
  </Disclosure>;
}

function GraphWorkspace({ scope, citeAi, recommend, names = new Map<string, string>() }: { scope: Scope; citeAi?: boolean; recommend?: boolean; names?: Map<string, string> }) {
  const screen = useGraphFullscreen();
  const [editing, edit] = useState<{ item?: GovernanceItem }>();
  const access = useGraphPermissions(scope.kbId);
  const kb = scope.profileId || !access.governance ? undefined : scope.kbId;
  const [showForm, setShowForm] = useState(false);
  const [mode, setMode] = useState<"question" | "entity">("question");
  const [strategy, setStrategy] = useState<"auto" | "keyword" | "sql" | "pgq" | "vector" | "hybrid" | "select_ai" | "citation">("auto");
  const [query, setQuery] = useState("");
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
    // オフライン中の有料要求を保留すると、対象を変えた後の再接続でも実行される。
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
      setShowForm(false);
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
  const [confirm, setConfirm] = useState(false);
  const usePlan = scope.selectAi && mode === "question";
  // 通信障害なら経路だけを再取得する。端点が失効した場合は課金のない元の検索に戻す。
  const retryPath = search.variables?.op === "paths" && search.error instanceof ApiError &&
    (search.error.status === 0 || search.error.status === 408 || search.error.status >= 500);
  const previous = search.variables?.op === "search" || retryPath ? search.variables : lastSearch;
  const paid = previous?.op === "search" && ["vector", "hybrid", "select_ai"].includes(previous.strategy);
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
        setConfirm(true);
      }
      return;
    }
    setAllowStarts(!browse && strategy === "select_ai");
    search.mutate({ op: "search", mode: browse ? "browse" : mode, question: browse ? "" : query.trim(), strategy: browse ? "auto" : strategy,
      ...(!browse && documentId && { alias_document_id: documentId }) });
    if (["vector", "hybrid", "select_ai"].includes(strategy)) setStrategy("auto");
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
  if (citation.view) {
    const { view } = citation;
    return <section {...screen.attributes} aria-label={t("graph.citationResult.title")} className="min-w-0 space-y-3">
      <div className="pr-graph-screen-bar">
        <strong className="truncate">{screen.full ? scope.name : t("graph.citationResult.title")}</strong>
        {screen.action}
      </div>
      {view.kind === "loading" && <TimedLoadingState operationKey="graph-citations" label={t("graph.cite.loading")}><Skeleton className="h-48 w-full" /></TimedLoadingState>}
      {view.kind === "failed" && <>
        <Banner severity="warning" title={view.reason === "offline" ? t("graph.searchOffline") :
          view.reason === "stale" ? t("graph.references.stale") : t(`graph.cite.${view.reason}`)} />
        {(view.reason === "failed" || view.reason === "stale" || view.reason === "unavailable") && <p className="text-sm">{t("graph.cite.sent")}</p>}
        <Button variant="secondary" onClick={citation.close}>{t("graph.citationResult.back")}</Button>
      </>}
      {view.kind === "result" && <>
        {view.question && <p lang={resolveContentLang(undefined, view.question)} className="line-clamp-2 break-words text-sm" title={view.question}>{view.question}</p>}
        <GraphCitationResults data={view.data} names={names} full={screen.full} onBack={citation.close}
          profileId={scope.profileId} answerLimit={scope.answerLimit} question={view.question ??
            (lastSearch?.op === "search" && lastSearch.mode === "question" ? lastSearch.question : undefined)} />
      </>}
    </section>;
  }
  return <section {...screen.attributes} aria-label={t("nav.graphSearch")} className="min-w-0 space-y-3">
    {screen.full && <div className="pr-graph-screen-bar">
      <strong className="truncate">{scope.name}</strong>
      <Button size="sm" variant="secondary" aria-expanded={showForm} onClick={() => setShowForm(!showForm)}>{t("wiki.search.questionToggle")}</Button>
      {screen.action}
    </div>}
    {(!screen.full || showForm || !layers?.base.nodes.length || invalidDoc) && <Card className="pr-graph-question">
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap items-end gap-3">
          <SelectField id="graph-mode-input" width="sm" label={t("graph.mode")} value={mode} onValueChange={(value) => { setAllowStarts(false); setConfirm(false); setMode(value); setStrategy("auto"); }}
            options={([ "question", "entity" ] as const).map((value) => ({ value, label: t(`graph.${value}`) }))} />
          <SelectField id="graph-strategy" width="md" label={t("graph.strategy")} value={strategy} onValueChange={(value) => { setAllowStarts(false); setConfirm(false); setStrategy(value); }}
            options={[{ value: "auto", label: t("graph.auto") }, { value: "keyword", label: t("graph.keyword") },
              { value: "sql", label: t("graph.sql") }, { value: "pgq", label: t("graph.pgq") },
              ...(scope.vector && mode === "question" ? [
                { value: "vector" as const, label: t("graph.vector") },
                { value: "hybrid" as const, label: t("graph.hybrid") }] : []),
              ...(citeAi && mode === "question" && !documentId ? [{ value: "citation" as const, label: t("graph.cite.strategy") }] : []),
              ...(usePlan ? [{ value: "select_ai" as const, label: t("graph.select_ai") }] : [])]} />
          {scope.kbId && strategy !== "citation" && <Button variant="secondary" aria-pressed={useAliases} disabled={search.isPending}
            onClick={() => { setAllowStarts(false); setUseAliases(!useAliases); if (documentId) changeDocument(""); }}>
            {t("graph.alias.context")}
          </Button>}
          {kb && <Button variant="secondary" disabled={search.isPending} onClick={() => edit({})}>{t("graph.changeList")}</Button>}
          <Button type="button" variant="secondary" icon={Network} disabled={strategy === "citation" || search.isPending || invalidDoc || checkingDoc} onClick={() => submit(true)}>{t("graph.browse")}</Button>
        </div>
        {strategy !== "citation" && useAliases && !documents.isFetching && (documents.isError || invalidDoc) && <>
          <Banner severity="warning" title={t("graph.alias.unavailable")} />
          <div className="flex flex-wrap gap-2">
            {invalidDoc && <Button variant="secondary" disabled={search.isPending} onClick={() => changeDocument("")}>
              {t("graph.alias.clear")}
            </Button>}
            <Button variant="secondary" onClick={() => void documents.refetch()}>{t("common.retry")}</Button>
          </div>
        </>}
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
        {(strategy === "vector" || strategy === "hybrid") && <Banner severity="warning" title={t("graph.embeddingCost")} />}
        {strategy === "select_ai" && <Banner severity="warning" title={t("graph.cost")} />}
        <FieldActionRow actions={<Button type="button" icon={Search} loading={search.isPending} disabled={invalidDoc || checkingDoc || !query.trim()}
          onClick={() => submit(false)}>{t("search.button")}</Button>}>
          <TextareaField id="graph-input" label={t("nav.graphSearch")} labelHidden width="full" rows={2} maxLength={4096}
            value={query} placeholder={t("graph.input")} onChange={(e) => { setAllowStarts(false); setConfirm(false); setQuery(e.target.value); }}
            onKeyDown={(e) => { if (isSubmitEnter(e) && !e.shiftKey) { e.preventDefault(); submit(false); } }} />
        </FieldActionRow>
        {confirm && strategy === "citation" && <div className="space-y-2" role="region" aria-label={t("graph.cite.confirm")}>
          <p className="break-words text-sm"><strong>{t("graph.cite.range", { count: names.size })}</strong> {Array.from(names.values()).join(" · ")}</p>
          <Banner severity="warning" title={t("graph.cite.cost")} />
          <div className="flex flex-wrap gap-2">
            <Button icon={Search} onClick={() => {
              setConfirm(false);
              setStrategy("auto");
              void citation.open(query.trim());
            }}>{t("graph.cite.confirm")}</Button>
            <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
          </div>
        </div>}
      </CardContent>
    </Card>}
    {expired && <Banner severity="warning" title={t(expired === "references" ? "graph.references.stale" : "graph.exportFailed")} />}
    {!invalidDoc && (search.isError ? <ApiErrorState error={search.error} fallback={t("graph.error")} onRetry={paid || search.variables.cursor ? undefined : () => search.mutate(previous ?? search.variables)} /> :
      search.isPending && !layers ? <TimedLoadingState operationKey="graph-search" label={t("graph.searching")}><Skeleton className="h-48 w-full" /></TimedLoadingState> :
      layers && <GraphResults
        recommendKbIds={recommend && names.size <= 200 ? [...names.keys()] : undefined}
        onSuggest={scope.profileId && names.size > 1 && names.size <= 200 ? (source) => {
          setConfirm(false);
          void citation.open(source, true);
        } : undefined}
        onCite={scope.profileId && names.size <= 200 ? (source, manualQuestion) => { setConfirm(false); void citation.open(source, false, manualQuestion); } : undefined} start={start} full={screen.full} scope={scope} onStale={(reason) => invalidate(reason ?? "export")} key={generation} answerLimit={scope.answerLimit} profileId={scope.profileId} question={lastSearch?.op === "search" && lastSearch.mode === "question" ? lastSearch.question : undefined} layers={layers} busy={search.isPending} action={screen.full ? null : screen.action}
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
  </section>;
}
