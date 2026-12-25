import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BookOpen, Eraser, GitFork, Info, List, Network, PanelRight, Plus, Search } from "lucide-react";
import { GraphInspector, GraphInspectorHeader, type GraphExplorerHandle } from "@production-ready/ui/graph-explorer";
import {
  MessageText,
  Button,
  Card,
  DataTable,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  ListCount,
  ListScrollRegion,
  ListSkeleton,
  OffsetPagination,
  Pagination,
  ProcessingIndicator,
  resolveContentLang,
  RowTitleButton,
  SearchField,
  Skeleton,
  TabPanel,
  Tabs,
  staleContentClass,
  usePagination,
} from "@production-ready/ui";
import { DataLoadFailure } from "@/components/DataLoadStates";
import { ApiErrorState, EmptyState } from "@/components/StateViews";
import { t } from "@/lib/i18n";
import { paginationLabels } from "@/lib/pagination-labels";
import { WIKI_GRAPH_SETTINGS, WIKI_PAGE_SIZE_OPTIONS } from "./wiki-graph-settings";
import { moreId, remainingNeighbors, rootCounts, wikiGraphRows, type WikiGraphNode, type WikiGraphRow } from "./wiki-graph-model";
import { documentRoots, hitRoots, originalQuery, unitNode } from "./wiki-graph-loaders";
import { useWikiGraph } from "./use-wiki-graph";
import { WikiGraphView } from "./WikiGraphView";
import { RelationInspector, SelectionSummary, WikiInspector } from "./WikiInspector";
import type { FileCount, FileScopeControl } from "@/components/search/file-scope";
import { FileScopeBar, PickFileButton } from "@/components/search/FileScopeBar";
import { sourcePick, wikiApi, type GraphDisplay, type WikiHits, type WikiKb, type WikiPick, type WikiScope } from "./wiki-api";

/** 記録する Wiki 検索の進み。`runId` は配信の最初に届く（届く前の失敗は空）。 */
export interface WikiRunUpdate {
  runId: string;
  phase: "streaming" | "done" | "error";
}
interface Props {
  full: boolean;
  fullscreenAction: ReactNode;
  scope: WikiScope;
  question: string;
  kbs: WikiKb[];
  picks?: WikiPick[];
  toggle?: (p: WikiPick) => void;
  /** 一度に選べる原文の上限（backend の `selection_limit`）。 */
  selectionLimit: number;
  /** 図に出すノードの数（共通の設定。範囲の応答の `graph_display`）。 */
  display: GraphDisplay;
  initialSelection?: string;
  onSelectUnit: (id: string) => void;
  initialOffset: number;
  onOffset: (offset: number) => void;
  /** 検索のボタンが同じ読み込みで loading のとき（経過の行の回転を止める。buttons.md §8）。 */
  searchButtonBusy?: boolean;
  /** カード下端に固定表示するフッター（選んだ原文バーなど）。 */
  footer?: ReactNode;
  /** 検索を絞るファイル（Wiki 検索だけ）。 */
  files?: FileScopeControl;
  /** 検索に当たったファイル（絞り込みの候補）を受け取る。 */
  onFiles?: (files: FileCount[]) => void;
  /**
   * 次の検索の読み出しを実行履歴に残すか（検索ボタンの 1 回だけ true を返す。#6128）。残した実行の id は
   * `onRecorded` に渡す。ページ送り・図内検索の読み出しでは呼ばない・残さない。
   */
  takeRecord?: () => boolean;
  onRecorded?: (runId: string) => void;
  /** 記録する検索の進み（実行の id が届いた・終わった・失敗した）。親が処理の経過を出す（#6247）。 */
  onRun?: (run: WikiRunUpdate) => void;
  /** 親が処理の経過を出している間は、検索中の 1 行の表示を重ねない。 */
  processShown?: boolean;
  /** 記録する検索が失敗したときの「再試行」の前に呼ぶ（親が次の読み出しを記録する検索にして、処理の経過を始め直す）。 */
  onRetrySearch?: () => void;
}

// 詳細を図の右に並べても図の操作領域を保てる幅。サイドバーを除いた実寸で判定する。
const SPLIT_MIN_WIDTH = 768;
/** 画面を開いた・検索した回の番号（読み出しの key に入れ、前の回の結果を使い回さない）。 */
let visits = 0;

function hitMatchLabel(vectorRank: number | null | undefined, keywordRank: number | null | undefined): string | null {
  if (vectorRank != null && keywordRank != null) return t("wiki.search.matchHybrid");
  if (vectorRank != null) return t("wiki.search.matchVector");
  if (keywordRank != null) return t("wiki.search.matchKeyword");
  return null;
}

/**
 * Wiki の関係図と一覧（#5922）。「一覧」はいま図にある節点の表で、関係図と同じ集合の別の見方（Neo4j Browser の
 * Graph / Table。画布の内容を読み上げで追える。#5953）。
 *
 * - ナレッジベース詳細: 参照の多い文書から始め、図内検索の当たりを足す。
 * - Wiki 検索: 当たった原文を関連の高い順に、続けてその隣を図に出す。原文を選ぶ（上限は backend の
 *   `selection_limit`）のはチャットへ渡すためで、図には印だけを付ける（#7177）。
 *
 * どちらも「関係図」から始め、「さらに表示」で続きを足す。数は共通の設定（`display`）。
 */
export function WikiExplorer({ full, fullscreenAction, scope, question, kbs, picks, toggle, selectionLimit, display, initialSelection, onSelectUnit, initialOffset, onOffset, searchButtonBusy = false, footer, files, onFiles, takeRecord, onRecorded, onRun, processShown = false, onRetrySearch }: Props) {
  const base = ["wiki-explorer", scope] as const;
  // 検索・図の読み出しは、開いた回・検索の回ごとに読み直す（前の回の結果で図を始めない。#7177）。
  const [visit] = useState(() => (visits += 1));
  const searchMode = Boolean(question.trim());
  const knowledgeBase = scope.kind === "kb";
  const box = useRef<HTMLDivElement>(null);
  const camera = useRef<GraphExplorerHandle>(null);
  const resultsListRef = useRef<HTMLUListElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [view, setView] = useState("graph");
  const [offset, setOffset] = useState(initialOffset);
  const [pageSize, setPageSize] = useState<number>(WIKI_GRAPH_SETTINGS.resultPage);
  const [listSize, setListSize] = useState<number>(WIKI_GRAPH_SETTINGS.resultPage);
  const [selection, setSelection] = useState<string[]>(initialSelection ? [initialSelection] : []);
  // 図と一覧は、選んだものが無い間は詳細を閉じ、選ぶと開く。開いた後は選択を外しても閉じない。検索結果は一覧の横で
  // 読む画面なので、利用者が閉じるまで開いておく（#7143）。
  const [inspector, setInspector] = useState<boolean | null>(initialSelection ? true : null);
  const [sheet, setSheet] = useState(false);
  const [find, setFind] = useState("");
  const [cursor, setCursor] = useState(0);
  // 図に無くても詳細に出す原文（検索結果の行・詳細の関係の相手・上限で図に入らない当たり）。
  const [inspected, setInspected] = useState<WikiGraphNode | null>(null);
  // チェックボックスで選ぶ途中（原文を照合している）の行と、その失敗。
  const [picking, setPicking] = useState<readonly string[]>([]);
  // 失敗は行ごと（`id`）に持ち、その行の再試行の間は失敗の表示を残して「再試行」を回す（#5955）。
  const [pickFailure, setPickFailure] = useState<{ id: string; error: unknown; retry: () => void } | null>(null);
  const limitId = useId();
  const maxId = useId();
  const client = useQueryClient();
  const graph = useWikiGraph(scope, display);
  const picked = useMemo(() => new Set((picks ?? []).map((item) => item.id)), [picks]);
  // 照合の途中の行も数える（上限の直前で続けて押しても、上限を超えて足さない）。
  const selectionFull = (picks?.length ?? 0) + picking.length >= selectionLimit;

  useLayoutEffect(() => {
    const panel = box.current;
    if (!panel) return;
    const measure = () => setNarrow(panel.clientWidth < SPLIT_MIN_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  // 下端に固定する欄の高さ。結果の枠・詳細の操作・フォーカスの位置を、この欄の上に収める（globals.css。#7144）。
  const selectedBar = useRef<HTMLDivElement>(null);
  const hasFooter = Boolean(footer);
  useLayoutEffect(() => {
    const shell = box.current;
    const bar = selectedBar.current;
    if (!shell || !bar) return;
    const apply = () => shell.style.setProperty("--wiki-selected-height", `${bar.offsetHeight}px`);
    // 高さを変えるとほかの枠の大きさも変わるので、次の描画で書く（同じ描画の中で測り直しを繰り返させない）。
    let frame = 0;
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(apply); });
    apply();
    observer.observe(bar);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      shell.style.removeProperty("--wiki-selected-height");
    };
  }, [hasFooter]);

  const documents = files?.scope.ids;
  // 最後の読み出しが記録する検索だったか（失敗の「再試行」をどちらでやり直すかを決める）。
  const recordedSearch = useRef(false);
  const hits = useQuery({
    queryKey: [...base, "search", visit, question, offset, pageSize],
    queryFn: async (context) => {
      recordedSearch.current = takeRecord?.() ?? false;
      if (!recordedSearch.current) return wikiApi.hits(scope, question, offset, pageSize, context.signal, documents);
      // 記録する読み出しは取り消さない（直後に表示件数などで key が変わっても、記録した実行の id を受け取る）。
      // `context.signal` も読まない: 読むと、観測する部品が外れたとき（開発時の StrictMode の再マウントを含む）に query が
      // 取り消され、記録しない検索に置き換わる（配信だけが裏で続き、失敗しても結果が出る）。
      // 配信の最初に届く実行の id で、親が処理の経過を読み始める（#6247）。
      let runId = "";
      try {
        const data = await wikiApi.recordedHits(scope, question, offset, pageSize, (id) => {
          runId = id;
          onRun?.({ runId: id, phase: "streaming" });
        }, documents);
        onRun?.({ runId: data.run_id ?? runId, phase: "done" });
        if (data.run_id) onRecorded?.(data.run_id);
        return data;
      } catch (error) {
        onRun?.({ runId, phase: "error" });
        throw error;
      }
    },
    placeholderData: keepPreviousData,
    enabled: searchMode,
    retry: false,
  });
  useEffect(() => { if (hits.data) onFiles?.(hits.data.files); }, [hits.data, onFiles]);
  // 図の候補の先頭。Wiki 検索は当たった原文の全部（一覧のページに関係なく同じ）とその隣を 1 回で、
  // ナレッジベース詳細は参照の多い文書を読む（#7177）。
  // 図は検索 1 回に 1 つ。最初に読めた当たりで決め、一覧のページ送りの結果や失敗では変えない。
  const [figureHits, setFigureHits] = useState<WikiHits | null>(null);
  if (hits.data && !figureHits) setFigureHits(hits.data);
  const first = useQuery({
    queryKey: [...base, "figure", visit],
    queryFn: async ({ signal }) => searchMode ? hitRoots(await wikiApi.neighborhood(scope, figureHits!.hit_ids, signal))
      : documentRoots(await wikiApi.documentGraph(scope, 0, display.initial_nodes, undefined, signal)),
    enabled: !searchMode || Boolean(figureHits?.hit_ids.length),
    retry: false,
  });
  const found = useQuery({
    queryKey: [...base, "find", visit, find],
    queryFn: ({ signal }) => wikiApi.hits(scope, find, 0, WIKI_GRAPH_SETTINGS.resultPage, signal),
    enabled: knowledgeBase && !searchMode && Boolean(find.trim()),
    retry: false,
  });

  const { add, place, run, reveal, start } = graph;
  const placed = useRef(false);
  useEffect(() => {
    if (!first.data || placed.current) return;
    placed.current = true;
    void start(first.data, figureHits?.hit_ids);
  }, [figureHits, first.data, start]);
  // 図内検索の当たりへ移る。図が上限で入らない当たりは、詳細を開いて見せる（#7177）。
  const showMatch = useCallback(async (node: WikiGraphNode) => {
    const drawn = await reveal(node);
    camera.current?.focusNode(node.id);
    setInspected(node);
    setSelection([node.id]);
    if (drawn) return;
    setInspector(true);
    if (narrow) setSheet(true);
  }, [narrow, reveal]);
  // 図内検索の当たりを今の図に足し、強調する（ナレッジベース詳細。#5881 で消えた検索）。当たりと図にある原文の
  // 間の関係も一緒に引く（#5953）。
  const added = useRef("");
  useEffect(() => {
    if (!found.data || added.current === find) return;
    added.current = find;
    const nodes = found.data.items.map((hit) => unitNode(hit));
    setCursor(0);
    // 足した当たりが画面の外に出ないように、全体を収めた表示にしてから足す（画布は、全体を収めたままなら足した後も収め直す）。
    camera.current?.fit();
    void run(async () => {
      await place(nodes, WIKI_GRAPH_SETTINGS.knowledgeBaseSearch, { matched: nodes.map((node) => node.id) });
      if (nodes[0]) await showMatch(nodes[0]);
    });
  }, [find, found.data, place, run, showMatch]);

  function moveMatch(step: number) {
    const items = found.data?.items ?? [];
    if (!items.length) return;
    const next = (cursor + step + items.length) % items.length;
    setCursor(next);
    void run(() => showMatch(unitNode(items[next])));
  }

  const nodes = graph.state.nodes;
  const hitRows: WikiGraphNode[] = useMemo(() => (hits.data?.items ?? []).map((hit) => unitNode(hit)), [hits.data]);
  // 選択は図の節点。図に無い原文（検索結果の行・詳細から開いた関係の相手・上限で入らない当たり）も詳細に出せる。
  const known = (id: string) => nodes.get(id) ?? (inspected?.id === id ? inspected : undefined) ?? (searchMode ? hitRows.find((row) => row.id === id) : undefined);
  const selectedNodes = selection.map((id) => known(id) ?? (id.startsWith("more:") ? moreNode(id) : undefined)).filter((node): node is WikiGraphNode => Boolean(node));
  const selectedEdge = selection.length === 1 ? graph.state.edges.get(selection[0]) : undefined;
  const node = selectedNodes.length === 1 ? selectedNodes[0] : undefined;
  function moreNode(id: string): WikiGraphNode | undefined {
    const owner = nodes.get(id.slice("more:".length));
    return owner ? { id, kind: "more", label: "", owner: owner.id, remaining: remainingNeighbors(graph.state, owner.id), document_id: owner.document_id, document_name: owner.document_name } : undefined;
  }

  function choose(ids: string[], shown?: WikiGraphNode) {
    setSelection(ids);
    if (ids.length) setInspector(true);
    const unit = ids.length === 1 ? shown ?? known(ids[0]) : undefined;
    onSelectUnit(unit?.kind === "unit" ? unit.id : "");
  }
  /**
   * 一覧・詳細から選ぶ。図に無いものも詳細に出す。ナレッジベース詳細は図にも足す（上限なら詳細だけ）。
   * Wiki 検索は図に足さない（図に足すのは「関連を展開」）。
   */
  function pick(item: WikiGraphNode) {
    if (!nodes.has(item.id)) {
      setInspected(item);
      if (!searchMode) add([item]);
    }
    choose([item.id], item);
    if (narrow) setSheet(true);
    requestAnimationFrame(() => camera.current?.focusNode(item.id));
  }
  /**
   * 検索結果の行のチェックボックス（#5981）。選ぶときは原文を照合してから選択に足す（詳細と同じ照会を使い回す）。
   * 上限に達している間は足さない（自動で入れ替えない）。
   */
  const latestPicked = useRef(picked);
  const latestSelection = useRef(selection);
  const latestNarrow = useRef(narrow);
  useEffect(() => { latestPicked.current = picked; }, [picked]);
  useEffect(() => { latestSelection.current = selection; }, [selection]);
  useEffect(() => { latestNarrow.current = narrow; }, [narrow]);
  function togglePick(row: WikiGraphNode) {
    if (!toggle) return;
    const chosen = picks?.find((item) => item.id === row.id);
    if (chosen) return toggle(chosen);
    if (selectionFull || picking.includes(row.id)) return;
    // ほかの行を選ぶときは前の行の失敗を消す。同じ行の再試行では照合が終わるまで残す。
    setPickFailure((old) => (old?.id === row.id ? old : null));
    setPicking((old) => [...old, row.id]);
    client.fetchQuery(originalQuery(scope, row.id))
      .then(
        (original) => {
          setPickFailure((old) => (old?.id === row.id ? null : old));
          if (!latestPicked.current.has(row.id)) {
            toggle(sourcePick(original));
            if (!latestNarrow.current && latestSelection.current.length === 0) {
              setInspected(row);
              choose([row.id], row);
              setInspector(true);
            }
          }
        },
        (error: unknown) => setPickFailure({ id: row.id, error, retry: () => togglePick(row) }),
      )
      .finally(() => setPicking((old) => old.filter((id) => id !== row.id)));
  }
  function changePage(next: number) {
    setOffset(next);
    onOffset(next);
    setSelection([]);
  }


  // 「一覧」はいま図にある節点（名前の順）。図を置き換えたときだけ 1 ページ目へ戻す。
  const rows = useMemo(() => wikiGraphRows(graph.state), [graph.state]);
  const listPaging = usePagination(rows, listSize, { resetKey: graph.state.generation });
  const mainQuery = searchMode ? hits : first;
  const workingLabel = mainQuery.isFetching ? t(searchMode ? "wiki.search.loadingHits" : "wiki.graph.loadingSample")
    : found.isFetching ? t("wiki.graph.searching")
    : graph.pending || first.isFetching ? t("wiki.graph.expanding") : undefined;
  const title = searchMode ? t("wiki.search.results") : t("wiki.graph.browseTitle");
  const showInspector = !narrow && (inspector ?? view === "results");
  const navItems = useMemo(
    () => (view === "results" ? hitRows : view === "list" ? listPaging.pageItems.map((row) => row.node) : []),
    [hitRows, listPaging.pageItems, view],
  );
  const navIndex = node ? navItems.findIndex((item) => item.id === node.id) : -1;
  function moveNav(delta: number) {
    const next = navItems[navIndex + delta];
    if (next) pick(next);
  }
  const atLimit = nodes.size >= display.max_nodes;
  const outsideGraph = view !== "results" && node && node.kind !== "more" && !nodes.has(node.id)
    ? t(atLimit ? "wiki.search.outsideGraphFull" : "wiki.search.outsideGraphNotice") : undefined;

  const detail = selectedEdge ? (
    <RelationInspector scope={scope} edge={selectedEdge} edges={graph.state.edges} nodes={nodes} onPick={pick} />
  ) : node ? (
    <WikiInspector
      scope={scope}
      node={node}
      remaining={remainingNeighbors(graph.state, node.kind === "more" ? node.owner! : node.id)}
      expanded={[...graph.state.owners.values()].includes(node.id)}
      // 「選択を中心に表示」は、見えているノードも中心に置く（ツールバーの同じ名前のボタンと同じ動き。#6055）。
      focus={view === "graph" && nodes.has(node.id) ? () => { camera.current?.centerNode(node.id); if (narrow) setSheet(false); } : undefined}
      select={pick}
      expand={() => { if (!nodes.has(node.id) && node.kind !== "more") add([node]); graph.expand(node.kind === "more" ? moreId(node.owner!) : node.id); setView("graph"); if (narrow) setSheet(false); }}
      collapse={() => graph.collapse(node.id)}
      picks={picks}
      toggle={toggle}
      selectionLimit={selectionLimit}
      outsideGraph={outsideGraph}
      pickFile={files && node.kind !== "more" && <PickFileButton control={files} file={{ id: node.document_id, name: node.document_name || null }} />}
    />
  ) : selectedNodes.length > 1 ? (
    <SelectionSummary nodes={selectedNodes} onPick={pick} />
  ) : (
    <>
      <GraphInspectorHeader />
      <p className="pr-graph-inspector-body text-sm text-fg-muted">{t("wiki.search.selectHint")}</p>
    </>
  );

  const inspectorFrame = (
    <GraphInspector label={t("wiki.search.detail")} closeLabel={t("wiki.search.closeDetail")} narrow={narrow}
      open={narrow ? sheet : showInspector} onClose={() => (narrow ? setSheet(false) : setInspector(false))}
      className={`wiki-explorer-detail bg-surface ${view === "graph" ? "pr-graph-inspector" : ""}`}
      actions={!narrow && navItems.length > 1 && navIndex >= 0 && (
        <>
          <Button iconOnly icon={ArrowUp} size="sm" variant="ghost" aria-label={t("wiki.search.previousItem")} disabled={navIndex <= 0} onClick={() => moveNav(-1)} />
          <Button iconOnly icon={ArrowDown} size="sm" variant="ghost" aria-label={t("wiki.search.nextItem")} disabled={navIndex >= navItems.length - 1} onClick={() => moveNav(1)} />
        </>
      )}>
      {detail}
    </GraphInspector>
  );

  const toolbar = knowledgeBase && !searchMode ? (
    <>
      <div className="w-full min-w-0 sm:w-auto" data-testid="wiki-graph-find">
        <SearchField id="wiki-graph-find" label={t("wiki.graph.search")} width="lg" value={find}
          onSearch={(value) => { setFind(value.trim()); added.current = ""; }} debounceMs={400}
          placeholder={t("wiki.graph.search")} clearLabel={t("wiki.search.clearFind")} aria-describedby="wiki-graph-find-scope" />
      </div>
      {find && found.data && (
        <div className="flex items-center gap-1" data-testid="wiki-graph-find-nav">
          <span className="px-1 text-xs tabular-nums text-fg-muted" aria-live="polite">
            {found.data.items.length ? `${cursor + 1} / ${found.data.items.length}` : t("wiki.graph.noMatch")}
          </span>
          <Button size="md" variant="secondary" disabled={!found.data.items.length} onClick={() => moveMatch(-1)}>{t("wiki.graph.previousMatch")}</Button>
          <Button size="md" variant="secondary" disabled={!found.data.items.length} onClick={() => moveMatch(1)}>{t("wiki.graph.nextMatch")}</Button>
        </div>
      )}
      <Button size="md" variant="secondary" icon={Eraser} disabled={!nodes.size} onClick={() => { graph.clear(); setSelection([]); }}>{t("wiki.graph.clearCanvas")}</Button>
      <p id="wiki-graph-find-scope" className="w-full text-xs text-fg-muted">{t("wiki.graph.searchScope")}</p>
    </>
  ) : null;

  // 検索が終わるまで・当たりが無いときの面（検索結果・関係図・図の一覧で同じ）。
  const hitsFallback = (skeleton: ReactNode) => hits.isPending ? skeleton : hits.isError && !hits.data ? (
    <ApiErrorState error={hits.error} fallback={t("wiki.graph.error")} onRetry={() => {
      // 記録する検索の失敗だけ、記録する検索としてやり直す（ページ送りの読み出しの失敗は記録しない）。
      if (recordedSearch.current) onRetrySearch?.();
      void hits.refetch();
    }} />
  ) : hits.data.total === 0 ? (
    <EmptyState title={t("search.noResults")} hint={t(documents?.length ? "fileScope.noResultHint" : "search.noResultsHint")} />
  ) : null;
  const candidateLimit = figureHits?.candidate_limit ? <p className="text-xs text-fg-muted">{t("wiki.search.candidateLimit", { count: figureHits.candidate_limit })}</p> : null;
  // 図の候補を読み込んで、最初に置くまで（当たりが決まった後の一覧の失敗は、図に出さない）。
  const figureFallback = (skeleton: ReactNode) => (searchMode && !figureHits?.total ? hitsFallback(skeleton) : null) ?? (first.isError && !first.data ? (
    <ApiErrorState error={first.error} fallback={t("wiki.graph.error")} onRetry={() => void first.refetch()} />
  ) : graph.state.generation === 0 ? skeleton : null);
  const counts = rootCounts(graph.state);
  // 狭い幅の Wiki 検索は、タブが 3 つで段からあふれるので図の件数を付けない（件数は図と一覧の上にも出る）。
  const figureCount = narrow && searchMode ? undefined : nodes.size || undefined;

  const graphPanel = figureFallback(
    // 読み込み中は画布の形の Skeleton（凡例の行と画布）。
    <div className="grid gap-2" aria-hidden data-testid="wiki-graph-skeleton">
      <Skeleton className="h-9 w-2/3 max-w-[32rem]" />
      <Skeleton className="pr-graph-surface h-[40rem] w-full max-sm:h-[65dvh]" />
    </div>,
  ) ?? (
    <div className="grid gap-2">
      {counts.shown + counts.remaining > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="pr-graph-hint min-w-0 text-xs text-fg-muted" data-testid="wiki-graph-range">
            <p><MessageText text={t(searchMode ? "wiki.search.figureHint" : "wiki.graph.sampleHint", { count: counts.shown, total: graph.state.roots.total })} /></p>
            {candidateLimit}
          </div>
          {counts.remaining > 0 && (
            <Button size="sm" variant="secondary" icon={Plus} loading={graph.pending} disabled={atLimit} aria-describedby={atLimit ? maxId : undefined}
              onClick={() => void graph.showMore()}>{t("wiki.graph.showMore", { count: counts.remaining })}</Button>
          )}
        </div>
      )}
      {atLimit && (
        <p id={maxId} role="status" className="flex items-start gap-1 text-xs text-fg-muted" data-testid="wiki-graph-max">
          <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span><MessageText text={t("wiki.graph.maxNodes", { count: display.max_nodes })} /></span>
        </p>
      )}
      {graph.failure && <DataLoadFailure error={graph.failure.error} fallback={t("wiki.graph.expandError")} onRetry={graph.failure.retry} />}
      {found.isError && <DataLoadFailure error={found.error} fallback={t("wiki.graph.searchError")} onRetry={() => void found.refetch()} />}
      {!nodes.size && !searchMode && first.data?.total === 0 ? (
        <EmptyState title={t("wiki.graph.empty")} />
      ) : (
        <>
          {!nodes.size && <p className="text-sm text-fg-muted"><MessageText text={t(searchMode ? "wiki.search.cleared" : "wiki.graph.cleared")} /></p>}
          <WikiGraphView
            ref={camera}
            scope={scope}
            state={graph.state}
            selected={selection}
            onSelect={choose}
            onExpand={graph.expand}
            onCollapse={graph.collapse}
            onRemove={(ids) => {
              graph.remove(ids);
              setSelection((old) => old.filter((id) => !ids.includes(id)));
            }}
            onKeepOnly={graph.keep}
            onConnect={graph.connect}
            onOpen={(id) => { choose([id]); if (narrow) setSheet(true); }}
            toolbar={toolbar}
            picked={picked}
            outside={documents?.length ? files?.scope.outside : undefined}
          />
        </>
      )}
    </div>
  );

  // 「一覧」: いま図にある節点の表。行を選ぶと図と同じ節点が選ばれ、詳細が出る。
  // 選んだ原文は図と同じ「選んだ原文」の種類で出す（図の印を一覧でも読める）。
  const kindLabel = (node: WikiGraphNode) => [
    t(node.kind === "unit" && picked.has(node.id) ? "wiki.graph.kind.picked" : `wiki.graph.kind.${node.kind}`),
    files?.scope.outside([node.document_id]) && t("fileScope.outside"),
  ].filter(Boolean).join(" · ");
  const listPanel = figureFallback(<ListSkeleton rows={{ base: 5, md: 8 }} />) ?? (!rows.length ? (
    <EmptyState title={t(!searchMode && first.data?.total === 0 ? "wiki.graph.empty" : searchMode ? "wiki.search.cleared" : "wiki.graph.cleared")} />
  ) : (
    <div className="grid gap-2">
      {searchMode && graph.failure && <DataLoadFailure error={graph.failure.error} fallback={t("wiki.graph.expandError")} onRetry={graph.failure.retry} />}
      <ListCount total={rows.length} />
      <DataTable<WikiGraphRow>
        ariaLabel={t("wiki.graph.nodesList")}
        rows={listPaging.pageItems}
        getRowKey={(row) => row.node.id}
        onRowClick={(row) => pick(row.node)}
        selectedRowKey={selection.length === 1 ? selection[0] : null}
        isRowSelected={(row) => selection.includes(row.node.id)}
        rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
        stickyHeader
        visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
        scrollAriaLabel={t("wiki.graph.nodesList")}
        scrollTestId="wiki-node-list"
        tableClassName="w-full"
        columns={[
          {
            key: "name",
            header: t("wiki.graph.name"),
            rowHeader: true,
            render: (row) => (
              <RowTitleButton
                title={row.node.label}
                // 狭い画面では列を畳み、種類と所属の文書を名前の下に出す。
                subtitle={<span className="md:hidden">{[kindLabel(row.node), row.node.kind === "document" ? "" : row.node.document_name].filter(Boolean).join(" · ")}</span>}
                current={selection.includes(row.node.id)}
                onClick={() => pick(row.node)}
              />
            ),
          },
          { key: "kind", header: t("wiki.graph.kind"), narrow: "hidden", render: (row) => kindLabel(row.node) },
          {
            key: "document",
            header: t("wiki.graph.memberDocument"),
            // 原文・章節の行がある一覧では、文書の名前が語の途中で折り返さない幅を取る（文書だけの一覧は
            // 全行「—」なので取らない。#5976）。
            narrow: "hidden",
            headerClassName: listPaging.pageItems.some((row) => row.node.kind !== "document") ? "md:w-[40%]" : undefined,
            className: "[overflow-wrap:anywhere]",
            render: (row) => (row.node.kind === "document" ? "—" : row.node.document_name),
          },
          { key: "relations", header: t("wiki.graph.relationCount"), align: "right", className: "tnum whitespace-nowrap", render: (row) => row.relations },
        ]}
      />
      <Pagination page={listPaging.page} totalPages={listPaging.totalPages} onPageChange={listPaging.setPage} range={listPaging.range}
        pageSize={listSize} onPageSizeChange={setListSize} pageSizeOptions={[...WIKI_PAGE_SIZE_OPTIONS]} labels={paginationLabels()} ariaLabel={t("wiki.graph.nodesList")} />
    </div>
  ));

  // 「検索結果」（Wiki 検索だけ）: サーバー側のページングの結果の一覧。行のチェックボックスで原文を選び、行を押すと詳細を開く。
  const showKbMeta = kbs.length > 1;
  const resultsPanel = !hits.data?.total ? hitsFallback(<ListSkeleton rows={{ base: 6, md: 8 }} />) : (
    <div className={`wiki-explorer-results-panel grid gap-2 ${staleContentClass(hits.isPlaceholderData)}`} aria-busy={hits.isFetching || undefined}>
      <ListCount total={hits.data.total} />
      {candidateLimit}
      {/* 押せない理由は常に出す（吹き出しに隠さない。messaging.md §3.8）。上限に達しても自動で入れ替えない。 */}
      {toggle && selectionFull && (
        <p id={limitId} role="status" className="flex items-start gap-1 text-xs text-fg-muted" data-testid="wiki-selection-limit">
          <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span>{t("wiki.search.selectionLimit", { count: selectionLimit })}{t("wiki.search.selectionLimitHint")}</span>
        </p>
      )}
      {pickFailure && <DataLoadFailure error={pickFailure.error} fallback={t("wiki.graph.sourceError")} onRetry={pickFailure.retry} retrying={picking.includes(pickFailure.id)} />}
      <ListScrollRegion label={t("wiki.search.resultsList")} testId="wiki-result-list" className="wiki-explorer-results-scroll">
        <ul ref={resultsListRef} className="divide-y divide-border">
          {hitRows.map((row, index) => {
            const hit = hits.data.items[index];
            const active = selection.includes(row.id);
            const checked = picked.has(row.id) || picking.includes(row.id);
            const blocked = !checked && selectionFull;
            const matchLabel = hitMatchLabel(hit.vector_rank, hit.keyword_rank);
            const kbNames = showKbMeta || hit.knowledge_base_ids.length > 1 ? hit.knowledge_base_ids : [];
            return (
              <li key={row.id} data-surface-tint={active ? "accent" : undefined}
                className={`flex min-w-0 items-stretch border-l-2 ${active ? "border-l-accent-fg bg-accent-muted" : "border-l-transparent hover:bg-surface-hover"}`}>
                {toggle && (
                  // チェックボックスの押せる範囲は、行の高さ × タッチの最小の幅（44px）。
                  <label className="flex min-w-[var(--control-height-touch)] shrink-0 cursor-pointer items-start justify-center pt-3 has-[:disabled]:cursor-not-allowed">
                    <input type="checkbox" checked={checked} disabled={blocked} aria-busy={picking.includes(row.id) || undefined}
                      aria-label={t("wiki.search.pickRow", { name: row.label })} aria-describedby={blocked ? limitId : undefined}
                      className="cursor-pointer accent-accent-emphasis disabled:cursor-not-allowed" onChange={() => togglePick(row)} />
                  </label>
                )}
                <button type="button" aria-pressed={active}
                  className={`grid min-w-0 flex-1 gap-0.5 py-2 pr-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring ${toggle ? "" : "pl-3"}`}
                  onClick={() => pick(row)}
                  onKeyDown={(event) => {
                    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                    if (!step) return;
                    const buttons = resultsListRef.current?.querySelectorAll<HTMLButtonElement>("button");
                    const next = buttons?.[index + step];
                    if (next) {
                      event.preventDefault();
                      next.focus();
                    }
                  }}>
                  <span className="grid min-w-0 gap-0.5">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="shrink-0 text-xs tabular-nums text-fg-muted">{offset + index + 1}</span>
                      <strong className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{row.label}</strong>
                    </span>
                    {hit.excerpt && (
                      <span lang={resolveContentLang(undefined, hit.excerpt)} className="line-clamp-2 text-xs font-normal leading-relaxed text-fg-muted">
                        {hit.excerpt}
                      </span>
                    )}
                    <span className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-fg-muted">
                      <BookOpen size={14} className="shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{row.document_name}</span>
                      {typeof hit.relation_count === "number" && hit.relation_count > 0 && (
                        <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-fg-muted">
                          <GitFork size={14} aria-hidden />
                          {t("wiki.search.edgeCount", { count: hit.relation_count })}
                        </span>
                      )}
                      {matchLabel && <span className="shrink-0 text-xs text-fg-muted">{matchLabel}</span>}
                    </span>
                    {kbNames.map((id) => (
                      <span key={id} className="min-w-0 truncate text-xs font-normal text-fg-muted">{kbs.find((k) => k.id === id)?.name ?? id}</span>
                    ))}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </ListScrollRegion>
      <OffsetPagination offset={offset} limit={pageSize} total={hits.data.total} count={hitRows.length}
        onPageChange={(_, next) => changePage(next)} onPageSizeChange={(size) => { setPageSize(size); changePage(0); }}
        pageSizeOptions={[...WIKI_PAGE_SIZE_OPTIONS]} labels={paginationLabels()} ariaLabel={t("wiki.search.resultsList")} />
    </div>
  );

  return (
    <Card>
      <div ref={box} data-mode={knowledgeBase ? "embedded" : "standalone"} className={`wiki-explorer-shell flex min-w-0 flex-col bg-surface ${full ? "min-h-0 flex-1 overflow-auto" : ""}`}>
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 pt-2">
          <h2 className="sr-only">{title}</h2>
          <Tabs idPrefix="wiki-view" ariaLabel={title} value={view} onChange={setView} className="min-w-0"
            // 最初に開く「関係図」を先頭に置く。
            // 狭い幅は、3 つのタブと全画面のボタンが 1 段に入るようにアイコンと図の件数を出さない（#7144・#7177）。
            items={[
              { id: "graph", label: t("wiki.search.graph"), icon: narrow ? undefined : Network, count: figureCount },
              ...(searchMode ? [{ id: "results", label: t("wiki.search.hits"), icon: narrow ? undefined : Search, count: hits.data?.total }] : []),
              { id: "list", label: t("wiki.search.list"), icon: narrow ? undefined : List, count: figureCount },
            ]} />
          <div className="flex shrink-0 items-center gap-1">
            {!narrow && !showInspector && (
              <Button variant="ghost" size="sm" iconOnly icon={PanelRight} aria-label={t("wiki.search.openDetail")} onClick={() => setInspector(true)} />
            )}
            {fullscreenAction}
          </div>
        </header>
        {files && <FileScopeBar {...files} />}
        {workingLabel && !(narrow && sheet) && !(processShown && mainQuery.isFetching) && (
          <div className="shrink-0 px-3 pt-3">
            <ProcessingIndicator active label={workingLabel} testId="wiki-wait-results" reserveSlowLine={false}
              activityIcon={searchButtonBusy && mainQuery.isFetching ? "none" : "spinner"} />
          </div>
        )}
        <div
          className={view === "graph" ? "wiki-explorer-split pr-graph-workspace" : "wiki-explorer-split"}
          data-view={view}
          data-inspector={showInspector ? "open" : "closed"}
          data-full={full ? "true" : undefined}
        >
          <div className="wiki-explorer-main pr-graph-main p-3">
            {searchMode && <TabPanel id="results" value={view} idPrefix="wiki-view" className="wiki-explorer-results-tabpanel">{resultsPanel}</TabPanel>}
            <TabPanel id="graph" value={view} idPrefix="wiki-view">{graphPanel}</TabPanel>
            <TabPanel id="list" value={view} idPrefix="wiki-view">{listPanel}</TabPanel>
          </div>
          {!narrow && inspectorFrame}
        </div>
        {/* シートを開いている間も描いたままにする（消すと、閉じたときにフォーカスを戻す先の「詳細を開く」が無い。#6066）。 */}
        {narrow && (node || selectedEdge || selectedNodes.length > 1) && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-sm">{node ? node.label : selectedEdge ? t("wiki.graph.selectedEdge") : t("wiki.graph.multiSelected", { count: selectedNodes.length })}</span>
            <Button size="sm" variant="secondary" icon={Search} className="shrink-0" onClick={() => setSheet(true)}>{t("wiki.graph.openDetail")}</Button>
          </div>
        )}
        {footer && (
          <div ref={selectedBar} className="wiki-selected-footer shrink-0 border-t border-border bg-surface px-3 py-2.5">
            {footer}
          </div>
        )}
        {narrow && inspectorFrame}
      </div>
    </Card>
  );
}
