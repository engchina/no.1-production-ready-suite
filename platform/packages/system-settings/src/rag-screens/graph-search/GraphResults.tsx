import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  MessageText,
  ActionMenuButton, Button, Card, CombinedBanner, DataTable, INFORMATION_TABLE_ROW_CLASS, INFORMATION_TABLE_VISIBLE_ROWS, ListCount,
  ListScrollRegion, Pagination, ProcessingIndicator, REFRESH_REVEAL_DELAY_MS, RowTitleButton, SelectField, Skeleton,
  staleContentClass, TabPanel, Tabs, useMediaQuery, usePagination, type CombinedBannerItem,
} from "@production-ready/ui";
import { GraphExplorer, GraphInspector, GraphInspectorHeader, graphRoleColors, type GraphExplorerHandle } from "@production-ready/ui/graph-explorer";
import { ArrowLeft, ArrowRight, ChevronsDown, FileText, Focus, Info, List, Network, PanelRightOpen, Route } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DataLoadFailure } from "../DataLoadStates";
import { EmptyState } from "../StateViews";
import { explorerLabels, layoutLabels } from "../graph-labels";
import { useAuth } from "../../auth/AuthProvider";
import { formatNumber } from "../lib/format";
import { t } from "../lib/i18n";
import { GraphSource, SourceQuote, sourceHeadings } from "./GraphSource";
import { GraphFilters, allSources, filterSources, revealing } from "./GraphFilters";
import { GraphFind } from "./GraphFind";
import { combine, layoutPath, type Direction, type Edge, type Layers, type Node, type Result, type Search } from "./graph";
import type { FileScopeControl } from "../search/file-scope";
import { narrowedNoResultHint, useOutsideScope } from "../search/category-filter";
import { FileScopeBar, PickFileButton } from "../search/FileScopeBar";

const labels = explorerLabels(t("graph.title"));
const empty = { value: "", label: t("graph.select") };
/** 右の詳細の幅。Wiki 検索と同じ（広い画面で 26rem。#7146）。 */
export const INSPECTOR_COLUMNS = "grid-cols-[minmax(0,1fr)_22rem] @min-[78rem]:grid-cols-[minmax(0,1fr)_26rem]";
function compactName(name: string) {
  const parts = Array.from(name);
  return parts.length > 5 ? parts.slice(0, 4).join("") + "…" : name;
}
/** 選んでいないファイルだけに根拠があるエンティティの種類（凡例と、種類の絞り込みに出す）。 */
const OUTSIDE = "outside";
function typeKey(n: Node) {
  return encodeURIComponent(JSON.stringify([n.kb_id, n.type_id, n.type_name, n.color_role]));
}
function relation(e: Edge) {
  return encodeURIComponent(JSON.stringify([e.kb_id, e.type_id, e.type_name]));
}
function typeLabel(n: Node | Edge) {
  return [n.type_name || ("label" in n ? t("graph.entity") : t("graph.relations")), n.kb_name].join(" · ");
}

type Props = {
  /** 検索を絞るファイル（Graph 検索だけ）。 */
  files?: FileScopeControl;
  profileId?: string; names?: Map<string, string>; layers: Layers; busy: boolean; action: ReactNode; full: boolean;
  /** 新しい検索の実行中の表示。前の結果の案内を、今の検索の失敗と読み違えないように置き換える（#7059）。検索ボタンが見えないときだけ spinner を出す。 */
  searching?: { label: string; spinner: boolean; paths: boolean };
  pathRequest?: Extract<Search, { op: "paths" }>;
  /** 同じ検索の続き（件数を `limit` まで増やす）を足す。 */
  onMore: (limit: number) => void; growing: boolean;
  /** 名前で探す対象（ナレッジベースの図だけ）と、見つけた分を足す先。足した後の結果を返す（図を読み直すときは undefined）。 */
  find?: { kbId: string; initialName: string; onFound: (name: string, result?: Result, focus?: string) => Result | undefined };
  /** 展開・続きの失敗。図は残っている。 */
  failure?: { error: unknown; onRetry: () => void };
  /** 経路の結果から全体の図に戻るボタン（ナレッジベースの図だけ）。 */
  back?: ReactNode;
  onSearch: (operation: Search) => void; onCollapse: (id: string) => void; onHide: (ids: readonly string[]) => void; onRestore: () => void;
};

export function GraphResults({ names, files, searching, full, profileId, layers, busy, action, pathRequest, onMore, growing, find, failure, back, onSearch, onCollapse, onHide, onRestore }: Props) {
  const owner = useAuth().user?.user_uuid;
  const camera = useRef<GraphExplorerHandle>(null);
  const narrow = useMediaQuery("(max-width: 64rem)");
  const [view, setView] = useState(layers.base.strategy === "traversal" && layers.base.paths.length ? "paths" :
    !layers.base.nodes.length && layers.base.sources?.length ? "sources" : "graph");
  // 一覧や経路で開いたときは、図を初めて表示するまで画布を作らない。
  const [graphOpened, setGraphOpened] = useState(view === "graph");
  const [selected, setSelected] = useState<string[]>([]);
  // 選んだものが無い間は閉じて図を広く使い、選ぶと開く。開いた後は選択を外しても閉じない（#7143）。
  const [inspector, setInspector] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [tab, setTab] = useState("detail");
  const [direction, setDirection] = useState<Direction>(pathRequest?.direction ?? "both");
  const [from, setFrom] = useState(pathRequest?.source_id ?? "");
  const [to, setTo] = useState(pathRequest?.target_id ?? "");
  const [filter, setFilter] = useState("");
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<string>>(new Set());
  const [sources, setSources] = useState(allSources);
  const [listSize, setListSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [layoutSlot, setLayoutSlot] = useState<HTMLElement | null>(null);
  const [hits, setHits] = useState<ReadonlySet<string>>(new Set());
  const [target, setTarget] = useState<{ id: string }>();
  const loaded = useMemo(() => combine(layers), [layers]);
  const { max_nodes: most, total, next_limit: nextLimit } = layers.base;
  const { removed } = layers;
  // 外したものは数えない。
  const shown = loaded.nodes.filter((n) => !removed?.has(n.id)).length;
  const filled = shown >= most;
  const sourceLabels = useMemo(() => sourceHeadings(loaded, names), [loaded, names]);
  const result = useMemo(() => filterSources(loaded, sources), [loaded, sources]);
  // 質問に近い順の原文。図に出たエンティティや関係の根拠でない原文も含む。
  const originals = (loaded.sources ?? []).flatMap((id) => result.evidence.filter((ref) => ref.id === id));
  const documentIds = useMemo(() => loaded.evidence.map((ref) => ref.document_id), [loaded]);
  const outside = useOutsideScope(files, documentIds);
  const outsiders = useMemo(() => {
    const documents = new Map(loaded.evidence.map((ref) => [ref.id, ref.document_id]));
    return new Set(loaded.nodes.filter((n) => outside?.(n.evidence_ids.map((id) => documents.get(id)!))).map((n) => n.id));
  }, [loaded, outside]);
  const kind = useCallback((n: Node) => outsiders.has(n.id) ? OUTSIDE : typeKey(n), [outsiders]);
  const types = useMemo(() => [...new Map(loaded.nodes.map((n) => [kind(n), outsiders.has(n.id) ? {
    id: OUTSIDE, label: t("fileScope.outside"), size: 34, color: "--color-graph-default", lineColor: "--color-graph-default-line", dashed: true,
  } : {
    id: kind(n), label: typeLabel(n), size: 40, ...graphRoleColors[n.color_role],
  }])).values()], [loaded, kind, outsiders]);
  const nodes = useMemo(() => result.nodes.filter((n) => !removed?.has(n.id) && (!filter || kind(n) === filter)), [result, removed, filter, kind]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const graphEdges = useMemo(() => result.edges.filter((e) => byId.has(e.source) && byId.has(e.target)), [result, byId]);
  const edges = useMemo(() => graphEdges.filter((e) => !hiddenKinds.has(relation(e))), [graphEdges, hiddenKinds]);
  const edgeKinds = useMemo(() => {
    const keys = new Map(loaded.edges.map((e) => [relation(e), e]));
    const names = [...keys.values()].map((e) => e.type_name);
    return [...keys].map(([id, e]) => ({
      id, label: names.indexOf(e.type_name) !== names.lastIndexOf(e.type_name) ? typeLabel(e) : e.type_name ?? t("graph.relations"),
      labelled: false,
    }));
  }, [loaded]);
  const drawnNodes = useMemo(() => nodes.map((n) => {
    const branch = layers.additions.get(n.id);
    return {
      id: n.id, kind: kind(n), label: n.label, title: [n.label, typeLabel(n), outsiders.has(n.id) && t("fileScope.outside")].filter(Boolean).join(" · "),
      matched: Object.keys(n.ranks).length > 0 || hits.has(n.id),
      // 選んでいる向きの隣を出し終えたら、展開できるとは案内しない。
      expandable: !busy && !filled && (branch?.expandedDirection !== direction || !!branch.next_limit), expanded: !!branch,
    };
  }), [nodes, busy, layers, filled, hits, direction, kind, outsiders]);
  const paths = useMemo(() => {
    const visibleEdges = new Set(edges.map((e) => e.id));
    return result.paths.filter((p) => p.nodes.every((id) => byId.has(id)) && p.edges.every((id) => visibleEdges.has(id)));
  }, [result.paths, edges, byId]);
  const onPath = useMemo(() => new Set(paths.flatMap((p) => p.edges)), [paths]);
  const drawnEdges = useMemo(() => graphEdges.map((e) => ({
    id: e.id, source: e.source, target: e.target, kind: relation(e),
    // 選択に関係する線だけに短い型名を出す。出典と完全な名前は凡例、詳細、読み上げに残す。
    title: [byId.get(e.source)?.label, typeLabel(e), byId.get(e.target)?.label].join(" → "),
    notice: (selected.includes(e.id) || selected.includes(e.source) || selected.includes(e.target))
      ? compactName(e.type_name || t("graph.relations")) : undefined,
    strong: onPath.has(e.id),
  })), [graphEdges, onPath, byId, selected]);
  const node = byId.get(selected[0]);
  const branch = node && layers.additions.get(node.id);
  const edge = edges.find((e) => e.id === selected[0]);
  const item = node ?? edge;
  const connected = node ? edges.filter((e) => e.source === node.id || e.target === node.id) : [];
  const evidence = result.evidence.filter((e) => item?.evidence_ids.includes(e.id));
  function changeKinds(next: ReadonlySet<string>) {
    setHiddenKinds(next);
    if (edge && next.has(relation(edge))) choose([]);
  }
  const visibleEvidence = new Set([...[...nodes, ...edges].flatMap((item) => item.evidence_ids), ...originals.map((ref) => ref.id)]);
  const endpoints = [empty, ...nodes.map((n) => ({ value: n.id, label: [n.label, n.kb_name].join(" · ") }))];
  function choose(ids: string[]) {
    setSelected(ids);
    setTarget(undefined);
    if (ids.length) {
      if (ids.join() !== selected.join()) setTab("detail");
      setInspector(true);
      if (narrow) setSheet(true);
    }
  }
  /** 隣を足す。展開してあるエンティティでは、同じ方向の続きを足す。 */
  function expand(id: string) {
    if (busy || filled) return;
    setSheet(false);
    const old = layers.additions.get(id);
    const limit = old?.expandedDirection === direction ? old.next_limit ?? old.expandedLimit : undefined;
    onSearch({ op: "neighbors", node_id: id, direction, limit });
  }
  /** 名前で探した当たりを足し、選んで寄せる。狭い画面では、図を覆う詳細のシートを開かない。 */
  function receive(name: string, result?: Result, focus?: string) {
    const next = find?.onFound(name, result, focus);
    setHits(new Set(result?.hits));
    if (!focus) return;
    const hit = next?.nodes.find((n) => n.id === focus);
    // 上限で足せなかった当たりは選ばない（理由は図の上に出ている）。
    if (!next || !hit) return choose([]);
    // 当たりを隠している絞り込みだけを解く。
    if (filter && kind(hit) !== filter) setFilter("");
    setSources(revealing(next, sources, focus));
    setSelected([focus]);
    setInspector(true);
    setTarget({ id: focus });
  }
  // 足した当たりを図が置いた後に、1 度だけ寄せる。
  const centered = useRef<typeof target>(undefined);
  useEffect(() => {
    if (!target || centered.current === target || !byId.has(target.id)) return;
    centered.current = target;
    camera.current?.centerNode(target.id, { notify: false });
  }, [target, byId]);
  function path(ids: readonly string[]) {
    setFrom(ids[0] ?? "");
    setTo(ids[1] ?? "");
    setView("paths");
    setSheet(false);
  }
  function edgeLabel(e: Edge) {
    return [byId.get(e.source)?.label, e.type_name || t("graph.relations"), byId.get(e.target)?.label].join(" → ");
  }
  function row(id: string, name: string, subtitle: string, key = id) {
    return <Button type="button" key={key} variant="ghost" data-surface-tint-hover="neutral" wrap className="w-full justify-start whitespace-normal break-all text-left"
      onClick={() => choose([id])}>
      <span className="min-w-0"><span className="block text-xs font-normal text-fg-muted">{subtitle}</span>{name}</span>
    </Button>;
  }
  const relationCounts = new Map<string, number>();
  for (const id of edges.flatMap((e) => e.source === e.target ? [e.source] : [e.source, e.target])) relationCounts.set(id, (relationCounts.get(id) ?? 0) + 1);
  const edgeById = new Map(edges.map((e) => [e.id, e]));
  // 一覧はエンティティの後に関係を並べる。
  const listRows = [
    ...nodes.map((n) => ({ id: n.id, name: n.label, kind: [n.type_name || t("graph.entity"), outsiders.has(n.id) && t("fileScope.outside")].filter(Boolean).join(" · "), kb: n.kb_name,
      relations: (relationCounts.get(n.id) ?? 0) as number | undefined })),
    ...edges.map((e) => ({ id: e.id, name: edgeLabel(e), kind: e.type_name || t("graph.relations"), kb: e.kb_name, relations: undefined })),
  ];
  const paging = usePagination(listRows, listSize, { resetKey: JSON.stringify([filter, sources, [...hiddenKinds], removed?.size]) });
  // ノードの関係は、Wiki 検索と同じ「向き・種類・相手の名前」の 1 行にする（#7146）。
  function relationRow(e: Edge, from: Node) {
    const other = byId.get(e.source === from.id ? e.target : e.source);
    const outgoing = e.source === from.id;
    const Icon = outgoing ? ArrowRight : ArrowLeft;
    return <li key={e.id} className="relative flex min-w-0 items-start gap-action py-text">
      <span className="inline-flex min-h-[var(--control-height-sm)] max-w-[50%] shrink-0 items-center gap-text break-all text-xs text-fg-muted">
        <Icon size={14} aria-hidden className="shrink-0" />
        <span className="sr-only">{t(outgoing ? "wiki.search.outgoing" : "wiki.search.incoming")}</span>
        {e.type_name || t("graph.relations")}
      </span>
      <Button type="button" size="sm" variant="ghost" wrap className="min-w-0 flex-1 justify-start break-all text-left" onClick={() => choose([e.id])}>{other?.label}</Button>
    </li>;
  }
  const directionField = <SelectField id="graph-direction" label={t("graph.direction")} width="sm" value={direction}
    {...(view === "paths" ? { size: "md" } : { size: "sm", labelPlacement: "inline" })}
    onValueChange={setDirection} options={([ "both", "out", "in" ] as const).map((value) => ({ value, label: t(`graph.${value}`) }))} />;
  const pickFile = (ref: Result["evidence"][number]) => files && <PickFileButton control={files}
    file={{ id: ref.document_id, name: loaded.source_labels?.[ref.id]?.file_name ?? null }} />;
  const detail = !item ? <>
    <GraphInspectorHeader as="h2" />
    <p className="pr-graph-inspector-body text-sm text-fg-muted">{t("graph.choose")}</p>
  </> : <>
    <GraphInspectorHeader as="h2" kind={typeLabel(item)} title={node?.label ?? (edge && edgeLabel(edge))} />
    <Tabs className="pr-graph-inspector-tabs" idPrefix="graph-inspector" ariaLabel={t("graph.details")} value={tab} onChange={setTab} items={[
      // 関係の始点と終点は「概要」に出すので、関係を選んだときは「関係」を出さない（#7153）。
      node ? { id: "detail", label: t("graph.relations"), count: connected.length } : { id: "detail", label: t("graph.overview") },
      { id: "evidence", label: t("graph.evidence"), count: evidence.length },
    ]} />
    <div className="pr-graph-inspector-body text-sm">
      <TabPanel gap="none" idPrefix="graph-inspector" id="detail" value={tab}>
        {node ? <>
          {node.ranks.graph != null && <p className="text-xs text-fg-muted">{t("graph.rank", { rank: node.ranks.graph })}</p>}
          {connected.length ? <ul className="divide-y divide-border">{connected.map((e) => relationRow(e, node))}</ul> : t("graph.emptyRelations")}
        </> : edge && <div className="space-y-block break-all">
          {[edge.source, edge.target].map((id, i) => row(id, byId.get(id)?.label ?? id,
            t(i ? "graph.to" : "graph.from"), id + i))}
        </div>}
      </TabPanel>
      <TabPanel gap="none" idPrefix="graph-inspector" id="evidence" value={tab}>
        {evidence.length ? evidence.map((e) => <article key={e.id} className="space-y-action break-words border-b border-border py-frame">
          <GraphSource heading={sourceLabels.headings.get(e.id)} source={e} />
          <SourceQuote>{e.text}</SourceQuote>
          {pickFile(e)}
        </article>) : t("graph.emptyEvidence")}
      </TabPanel>
    </div>
    {node && <div className="pr-graph-inspector-foot">
      {view !== "paths" && directionField}
      <Button size="sm" variant="secondary" disabled={busy || filled} onClick={() => expand(node.id)}>
        {branch?.next_limit && branch.expandedDirection === direction
          ? t("graph.expandMore", { count: formatNumber((branch.total ?? 0) - branch.nodes.length + 1) }) : t("wiki.graph.expandNeighbors")}</Button>
      <ActionMenuButton label={t("common.objectActions.more")} ariaLabel={`${t("common.objectActions.more")}（${node.label}）`} testId="graph-node-actions" actions={[
        { id: "collapse", label: t("wiki.graph.collapse"), visible: layers.additions.has(node.id), disabled: busy, onSelect: () => onCollapse(node.id) },
        { id: "path", label: t("graph.findPath"), icon: Route, onSelect: () => path(selected.filter((id) => byId.has(id))) },
        { id: "focus", label: t("wiki.graph.focusSelection"), icon: Focus, visible: view === "graph", onSelect: () => {
          camera.current?.centerNode(node.id); setSheet(false);
        } },
      ]} />
    </div>}
  </>;
  const inspectorFrame = <GraphInspector label={t("graph.details")} closeLabel={t("wiki.search.closeDetail")} narrow={narrow}
    open={narrow ? sheet : inspector} onClose={() => narrow ? setSheet(false) : setInspector(false)}
    className={`pr-graph-inspector border-l border-border ${full || view === "graph" ? "" : "min-h-72 max-h-[75dvh]"}`}>{detail}</GraphInspector>;
  const open = !narrow && inspector;
  // 一覧と経路には画布がないため、全画面のときだけ残りの高さを左右に配分する。
  const fill = full && view !== "graph";
  const column = fill ? "flex min-h-0 flex-1 flex-col" : "";
  const region = fill ? "min-h-36 flex-1 max-h-none md:max-h-none" : undefined;
  // 画面に名前が無いものは出さない。
  const unbuilt = (loaded.unbuilt_kb_ids ?? []).flatMap((id) => names?.get(id) ?? []);
  const unbuiltNames = unbuilt.slice(0, 3).join("、");
  // 結果についての案内は 1 つの枠の項目にする（messaging.md §3.4.3）。
  const limits: (CombinedBannerItem | false)[] = [
    result.partial && { id: "partial", severity: "warning", title: t("graph.partial") },
    result.truncated && { id: "truncated", severity: "warning", title: t("graph.truncated") },
    !!unbuilt.length && { id: "unbuilt", severity: "info", title: t("graph.unbuilt", {
      names: unbuilt.length > 3 ? t("graph.unbuiltMore", { names: unbuiltNames, count: unbuilt.length - 3 }) : unbuiltNames }) },
  ];
  // 全部を出しきってちょうど上限になったときは案内しない。続きも枝も無ければ、空けても続きは出せない。
  const atLimit = filled && total !== shown;
  // 前の案内・「ありません」と入れ替えるときはすぐ出し、入れ替える相手が無ければ早く終わる検索で点滅させない。
  const none = !loaded.nodes.length && !loaded.sources?.length;
  const replaces = none || limits.some(Boolean) || (view === "paths" && !paths.length);
  const progress = searching && <div className="p-frame empty:hidden"><ProcessingIndicator active placement="result" operationKey="graph-search" label={searching.label}
    activityIcon={searching.spinner ? "spinner" : "none"} revealDelayMs={replaces ? 0 : REFRESH_REVEAL_DELAY_MS} testId="graph-searching" /></div>;
  // 直前の図や端点名は再利用せず、経路の再検索で改めて権限を確認する。
  if (pathRequest && !loaded.nodes.length) {
    return <Card className="min-w-0 overflow-auto" aria-busy={busy}>
      {action && <div className="flex justify-end px-frame pt-text">{action}</div>}
      {files && <FileScopeBar {...files} />}
      {progress || <div className="p-frame empty:hidden"><CombinedBanner items={limits} /></div>}
      {searching ? <div className="px-frame"><Skeleton className="h-36" /></div> : <div id="graph-stats" tabIndex={-1}><EmptyState title={t("graph.noPath")} hint={t("graph.retryPathHint")} /></div>}
      {/* 押したボタンを検索中も残し、フォーカスを保つ。 */}
      <div className="flex flex-wrap items-end justify-center gap-action p-frame">
        {directionField}
        <Button type="button" icon={Route} loading={!!searching?.paths} disabled={busy && !searching?.paths}
          onClick={() => onSearch({ op: "paths", source_id: from, target_id: to, direction })}>{t("graph.findPath")}</Button>
        {back}
      </div>
    </Card>;
  }
  // 続きは件数の行に置く。経路は全体の数を数えないので、残りを出さない。
  // 隣の数は起点を含まない。
  const remaining = total == null ? undefined : total - loaded.nodes.length + (layers.base.strategy === "traversal" ? 1 : 0);
  const more = !!nextLimit && (remaining == null || remaining > 0) && <Button size="sm" variant="secondary" icon={ChevronsDown}
    loading={growing} disabled={filled || (busy && !growing)} aria-describedby={atLimit ? "graph-max" : undefined} onClick={() => onMore(nextLimit)}>
    {remaining == null ? t("graph.morePaths") : t("graph.more", { count: formatNumber(remaining) })}</Button>;
  const counts = { nodes: formatNumber(nodes.length), edges: formatNumber(edges.length), evidence: formatNumber(visibleEvidence.size) };
  return <Card className={`@container min-w-0 overflow-clip ${column}`} aria-busy={busy}>
    <div className="flex min-w-0 items-center justify-between gap-text border-b border-border px-frame">
      <Tabs idPrefix="graph-results" ariaLabel={t("graph.title")} value={view} onChange={(next) => {
        if (next === "graph") setGraphOpened(true);
        setView(next);
      }} items={[
        { id: "graph", label: t("wiki.search.graph"), icon: Network },
        ...(loaded.sources?.length ? [{ id: "sources", label: t("graph.sources"), icon: FileText, count: originals.length }] : []), { id: "list", label: t("wiki.search.list"), icon: List },
        { id: "paths", label: t("graph.paths"), icon: Route },
      ]} />
      <div className="ml-auto flex shrink-0 items-center gap-text py-text">
        {!open && <Button variant="ghost" size="sm" iconOnly icon={PanelRightOpen} aria-label={t("graph.open")}
          onClick={() => narrow ? setSheet(true) : setInspector(true)} />}
        {action}
      </div>
    </div>
    {files && <FileScopeBar {...files} />}
    {progress || <div className="px-frame pt-frame empty:hidden"><CombinedBanner items={limits} /></div>}
    {none ? searching ? <div className="p-frame"><Skeleton className="h-48" /></div> : <EmptyState title={t(find ? "graph.noEntities" : "graph.noResult")} hint={find ? undefined : narrowedNoResultHint(files) ?? t("graph.noResultHint")} /> :
      <div className={`${staleContentClass(!!searching)} pr-graph-workspace grid min-h-0 min-w-0 flex-1 ${full ? "overflow-auto" : ""} ${fill ? "grid-rows-1" : ""} ${open ? INSPECTOR_COLUMNS : "grid-cols-1"}`}>
        <div className={`pr-graph-main min-h-0 min-w-0 space-y-action overflow-auto p-frame ${fill ? "flex flex-col" : ""}`}>
          <div className="flex flex-wrap items-center gap-action"><div className="pr-graph-hint flex flex-wrap items-center gap-action text-xs text-fg-muted">
            <span id="graph-stats" tabIndex={-1}>{layers.base.strategy === "browse" && total != null && total > nodes.length
              ? t("graph.statsOf", { ...counts, total: formatNumber(total) }) : t("graph.stats", counts)}</span>
          </div>{(more || back) && <div className="ml-auto flex flex-wrap gap-action">{more}{back}</div>}</div>
          {atLimit && <p id="graph-max" role="status" className="flex items-start gap-text text-xs text-fg-muted">
            <span className="pr-icon-line"><Info size={14} aria-hidden /></span>
            <span><MessageText text={t(nextLimit || layers.additions.size || layers.found ? "graph.maxMore" : "graph.max", { max: formatNumber(most) })} /></span>
          </p>}
          {failure && <DataLoadFailure error={failure.error} fallback={t("graph.growError")} onRetry={failure.onRetry} />}
          <div className={`flex flex-wrap items-center gap-action ${fill ? "shrink-0" : "pr-graph-tools"}`}>
            {/* 種類はエンティティの絞り込みなので、原文の一覧では出さない。 */}
            {view !== "sources" && <SelectField id="graph-type" label={t("graph.kind")} labelPlacement="inline" width="md" size="sm" value={filter}
              options={[{ value: "", label: t("graph.all") }, ...types.map((v) => ({ value: v.id, label: v.label }))]}
              onValueChange={(value) => { setFilter(value); choose([]); }} />}
            <GraphFilters result={loaded} labels={sourceLabels} value={sources} onChange={(value) => { setSources(value); choose([]); }}
              kinds={edgeKinds} hidden={hiddenKinds} onHidden={changeKinds} withoutDocument={!!files} />
            {/* 配置の選択は図の部品が描く。図以外の表示では出さない。 */}
            <div ref={setLayoutSlot} className={view === "graph" ? "contents" : "hidden"} />
            {!!removed?.size && <Button variant="secondary" size="sm" onClick={onRestore}>{t("graph.restore")}</Button>}
          </div>
          {!nodes.length && !!loaded.nodes.length && view !== "sources" && <p role="status" className="text-sm text-fg-muted"><MessageText text={t("graph.noneMatching")} /></p>}
          <TabPanel gap="none" idPrefix="graph-results" id="graph" value={view} keepMounted={graphOpened}>
            <GraphExplorer ref={camera} testId="semantic-graph" nodes={drawnNodes} edges={drawnEdges}
              toolbar={find && <GraphFind kbId={find.kbId} initialName={find.initialName} onFound={receive} />}
              layouts={{ labels: layoutLabels, container: layoutSlot,
                path: layoutPath(result.strategy, paths),
                preferenceKey: owner ? `rag.${profileId ? "graph" : "kb-graph"}.${owner}` : undefined }}
              nodeKinds={types} edgeKinds={edgeKinds} edgeFilter={{ hidden: hiddenKinds, onChange: changeKinds }} labels={labels} selectedIds={selected} onSelectionChange={choose}
              onExpand={(id) => expand(id)} onOpen={(id) => choose([id])} onCollapse={onCollapse} onConnect={path}
              onRemove={(ids) => { onHide(ids); choose([]); }} />
          </TabPanel>
          <TabPanel idPrefix="graph-results" id="sources" value={view} gap="none" className={column}>
            <ListScrollRegion className={region} label={t("graph.sources")}>
              {originals.map((ref) => <article key={ref.id} className="space-y-action break-words border-b border-border py-frame last:border-0">
                <GraphSource heading={sourceLabels.headings.get(ref.id)} source={ref} />
                <SourceQuote>{ref.text}</SourceQuote>
                {pickFile(ref)}
              </article>)}
            </ListScrollRegion>
            {!originals.length && <p role="status" className="text-sm text-fg-muted"><MessageText text={t("graph.noneMatching")} /></p>}
          </TabPanel>
          <TabPanel idPrefix="graph-results" id="list" value={view} gap="none" className={column}>
            {!!listRows.length && <div className={`space-y-action ${column}`}>
              <ListCount total={listRows.length} />
              <DataTable
                ariaLabel={t("wiki.search.list")} scrollAriaLabel={t("wiki.search.list")} scrollTestId="graph-list" className={region}
                rows={paging.pageItems} getRowKey={(item) => item.id} onRowClick={(item) => choose([item.id])}
                selectedRowKey={selected.length === 1 ? selected[0] : null} isRowSelected={(item) => selected.includes(item.id)}
                rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
                stickyHeader visibleRows={fill ? undefined : INFORMATION_TABLE_VISIBLE_ROWS} tableClassName="w-full"
                // ナレッジベースの詳細（find）では、後ろに別の区画が続くので伸ばさない。
                growToViewport={!fill && !find}
                columns={[
                  { key: "name", header: t("wiki.graph.name"), rowHeader: true, render: (item) => <RowTitleButton title={item.name}
                    subtitle={[item.kind, item.kb].join(" · ")} wideFrom="md"
                    current={selected.includes(item.id)} onClick={() => choose([item.id])} /> },
                  { key: "kind", header: t("wiki.graph.kind"), narrow: "hidden", className: "[overflow-wrap:anywhere]", render: (item) => item.kind },
                  { key: "kb", header: t("wiki.search.kb"), narrow: "hidden", className: "[overflow-wrap:anywhere]", render: (item) => item.kb },
                  { key: "relations", header: t("wiki.graph.relationCount"), align: "right", className: "tnum whitespace-nowrap", render: (item) => item.relations ?? "—" },
                ]} />
              <Pagination page={paging.page} totalPages={paging.totalPages} onPageChange={paging.setPage} range={paging.range}
                pageSize={listSize} onPageSizeChange={setListSize} pageSizeOptions={PAGE_SIZE_OPTIONS} ariaLabel={t("wiki.search.list")} />
            </div>}
          </TabPanel>
          <TabPanel idPrefix="graph-results" id="paths" value={view} gap="block" className={column}>
            <div className="flex flex-wrap items-end gap-action">
              <SelectField id="graph-from" width="sm" label={t("graph.from")} value={from} options={endpoints} onValueChange={setFrom} />
              <SelectField id="graph-to" width="sm" label={t("graph.to")} value={to} options={endpoints} onValueChange={setTo} />
              {directionField}
              <Button type="button" icon={Route} loading={!!searching?.paths} onClick={() => onSearch({ op: "paths", source_id: from, target_id: to, direction })}
                disabled={(busy && !searching?.paths) || !byId.has(from) || !byId.has(to) || from === to}>{t("graph.findPath")}</Button>
            </div>
            {!paths.length && !searching && <p className="text-sm text-fg-muted"><MessageText text={t(pathRequest ? "graph.noPath" : "graph.emptyPaths")} /></p>}
            {!!paths.length && <ListScrollRegion className={region} label={t("graph.paths")}>
            {paths.map((p, i) => <div key={JSON.stringify([p.nodes, p.edges])} className="rounded-lg border border-border p-frame">
              <strong className="text-sm">{t("graph.path", { number: i + 1 })}</strong>
              {p.edges.map((id) => {
                const e = edgeById.get(id);
                return e && row(e.id, edgeLabel(e), e.kb_name);
              })}
            </div>)}
            </ListScrollRegion>}
          </TabPanel>
        </div>
        {!narrow && inspectorFrame}
      </div>}
    {narrow && inspectorFrame}
  </Card>;
}
