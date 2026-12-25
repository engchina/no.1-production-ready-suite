import {
  ActionMenuButton, Button, Card, CombinedBanner, CursorPagination, DataTable, INFORMATION_TABLE_ROW_CLASS, INFORMATION_TABLE_VISIBLE_ROWS, ListCount,
  ListScrollRegion, Pagination, ProcessingIndicator, REFRESH_REVEAL_DELAY_MS, RowTitleButton, SelectField, Skeleton,
  staleContentClass, TabPanel, Tabs, useMediaQuery, usePagination, type CombinedBannerItem,
} from "@production-ready/ui";
import { GraphExplorer, GraphInspector, GraphInspectorHeader, graphRoleColors, type GraphExplorerHandle } from "@production-ready/ui/graph-explorer";
import { ArrowLeft, ArrowRight, FileText, Focus, List, Minus, Network, PanelRightOpen, Route } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { EmptyState } from "@/components/StateViews";
import { explorerLabels, layoutLabels } from "@/components/graph-labels";
import { useAuth } from "@/components/security/AuthProvider";
import { t } from "@/lib/i18n";
import { paginationLabels } from "@/lib/pagination-labels";
import type { GovernanceItem } from "./GraphGovernance";
import { GraphSource, SourceQuote, sourceHeadings } from "./GraphSource";
import { GraphFilters, allSources, filterSources } from "./GraphFilters";
import { GraphReferences } from "./GraphReferences";
import { GraphExport } from "./GraphExport";
import { connector, directionLabel, isDirected } from "./direction";
import { combine, layoutPath, publishedAssessment, publishedDescription, type Scope, type Direction, type Edge, type Layers, type Node, type Search } from "./graph";

import { MENU_PERMISSIONS } from "@/lib/permissions";
import { GraphRecommendation } from "./GraphRecommendation";
import { GraphChatButton } from "./GraphChatButton";

const labels = explorerLabels(t("graph.title"));
const empty = { value: "", label: t("graph.select") };
const LIST_PAGE_SIZES = [10, 25, 50, 100];
/** 右の詳細の幅。Wiki 検索と同じ（広い画面で 26rem。#7146）。 */
export const INSPECTOR_COLUMNS = "grid-cols-[minmax(0,1fr)_22rem] @min-[78rem]:grid-cols-[minmax(0,1fr)_26rem]";
function compactName(name: string) {
  const parts = Array.from(name);
  return parts.length > 5 ? parts.slice(0, 4).join("") + "…" : name;
}
function kind(n: Node) {
  return encodeURIComponent(JSON.stringify([n.kb_id, n.type_id, n.type_name, n.color_role]));
}
function relation(e: Edge) {
  if (e.same_identity) return "same-identity";
  return encodeURIComponent(JSON.stringify([e.kb_id, e.type_id, e.type_name, isDirected(e)]));
}
function typeLabel(n: Node | Edge) {
  if ("same_identity" in n && n.same_identity) return t("graph.sameIdentity");
  return [n.type_name || ("label" in n ? t("graph.entity") : t("graph.relations")), n.kb_name].join(" · ");
}

type Props = {
  recommendKbIds?: string[];
  onSuggest?: (source: { id: string; kb_id: string }) => void;
  onCite?: (source: { id: string; kb_id: string }, manualQuestion?: string) => void;
  scope: Scope; onStale: (reason?: "references") => void; profileId?: string; names?: Map<string, string>; question?: string; layers: Layers; busy: boolean; action: ReactNode; full: boolean;
  /** 新しい検索の実行中の表示。前の結果の案内を、今の検索の失敗と読み違えないように置き換える（#7059）。検索ボタンが見えないときだけ spinner を出す。 */
  searching?: { label: string; spinner: boolean; paths: boolean };
  onEdit?: (item: GovernanceItem) => void;
  initialView?: string;
  pathRequest?: Extract<Search, { op: "paths" }>;
  onPage: (cursor: string, view: string) => void;
  onSearch: (operation: Search) => void; onCollapse: (id: string) => void;
};

export function GraphResults({ recommendKbIds, onSuggest, onCite, names, searching, full, scope, onStale, profileId, question, layers, busy, action, onEdit, initialView, pathRequest, onPage, onSearch, onCollapse }: Props) {
  const auth = useAuth();
  const owner = auth.user?.user_uuid;
  const camera = useRef<GraphExplorerHandle>(null);
  const narrow = useMediaQuery("(max-width: 64rem)");
  const [view, setView] = useState(initialView ?? (layers.base.strategy === "traversal" && layers.base.paths.length ? "paths" :
    !layers.base.nodes.length && layers.base.sources?.length ? "sources" : "graph"));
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
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<string>>(new Set());
  const [sources, setSources] = useState(allSources);
  const [listSize, setListSize] = useState(25);
  const [layoutSlot, setLayoutSlot] = useState<HTMLElement | null>(null);
  const loaded = useMemo(() => combine(layers), [layers]);
  const sourceLabels = useMemo(() => sourceHeadings(loaded, names), [loaded, names]);
  const result = useMemo(() => filterSources(loaded, sources), [loaded, sources]);
  // 質問に近い順の原文。図に出たエンティティや関係の根拠でない原文も含む。
  const originals = (loaded.sources ?? []).flatMap((id) => result.evidence.filter((ref) => ref.id === id));
  const types = useMemo(() => [...new Map(loaded.nodes.map((n) => [kind(n), {
    id: kind(n), label: typeLabel(n), size: 40, ...graphRoleColors[n.color_role],
  }])).values()], [loaded]);
  const candidates = useMemo(() => result.nodes.filter((n) => !hidden.has(n.id) && (!filter || kind(n) === filter)), [result, hidden, filter]);
  // 確認状態は認可済みの読み込み範囲で照合し、条件の引用だけを表示中の出典に限る。
  const assessments = useMemo(() => new Map(loaded.edges.map((edge) => [edge.id, publishedAssessment(loaded, edge)])), [loaded]);
  const matching = useMemo(() => !sources.status ? result.edges : result.edges.filter((edge) =>
    !edge.same_identity && (assessments.get(edge.id)?.status ?? "unknown") === sources.status), [result, sources.status, assessments]);
  const nodes = useMemo(() => {
    if (!sources.status) return candidates;
    const allowed = new Set(candidates.map((n) => n.id));
    const ids = new Set(matching.filter((e) => allowed.has(e.source) && allowed.has(e.target)
      && !hiddenKinds.has(relation(e))).flatMap((e) => [e.source, e.target]));
    return candidates.filter((n) => ids.has(n.id));
  }, [sources.status, candidates, matching, hiddenKinds]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const graphEdges = useMemo(() => matching.filter((e) => byId.has(e.source) && byId.has(e.target)), [matching, byId]);
  const edges = useMemo(() => graphEdges.filter((e) => !hiddenKinds.has(relation(e))), [graphEdges, hiddenKinds]);
  const edgeKinds = useMemo(() => {
    const keys = new Map(loaded.edges.map((e) => [relation(e), e]));
    const names = [...keys.values()].map((e) => e.type_name);
    return [...keys].map(([id, e]) => ({
      id, label: e.same_identity ? t("graph.sameIdentity") :
        [names.indexOf(e.type_name) !== names.lastIndexOf(e.type_name) ? typeLabel(e) : e.type_name ?? t("graph.relations"),
          directionLabel(e)].join(" · "),
      labelled: false,
    }));
  }, [loaded]);
  const drawnNodes = useMemo(() => nodes.map((n) => ({
    id: n.id, kind: kind(n), label: n.label, title: [n.label, typeLabel(n)].join(" · "),
    matched: Object.keys(n.ranks).length > 0, expandable: !busy && loaded.nodes.length < 300, expanded: layers.additions.has(n.id),
  })), [nodes, busy, layers, loaded.nodes.length]);
  const paths = useMemo(() => {
    const visibleEdges = new Set(edges.map((e) => e.id));
    return result.paths.filter((p) => p.nodes.every((id) => byId.has(id)) && p.edges.every((id) => visibleEdges.has(id)));
  }, [result.paths, edges, byId]);
  const drawnEdges = useMemo(() => graphEdges.map((e) => ({
    id: e.id, source: e.source, target: e.target, kind: relation(e), undirected: !isDirected(e),
    // 選択に関係する線だけに短い型名を出す。出典と完全な名前は凡例、詳細、読み上げに残す。
    title: [byId.get(e.source)?.label, typeLabel(e), byId.get(e.target)?.label].join(connector(e)),
    notice: (selected.includes(e.id) || selected.includes(e.source) || selected.includes(e.target))
      ? compactName(e.same_identity ? t("graph.sameIdentity") : e.type_name || t("graph.relations")) : undefined,
    strong: paths.some((p) => p.edges.includes(e.id)),
  })), [graphEdges, paths, byId, selected]);
  const node = byId.get(selected[0]);
  const branch = node && layers.additions.get(node.id);
  const edge = edges.find((e) => e.id === selected[0]);
  const item = node ?? edge;
  const condition = edge && publishedAssessment(result, edge)?.condition;
  const conditionFiltered = !!edge && !!assessments.get(edge.id)?.condition && !condition;
  const connected = node ? edges.filter((e) => e.source === node.id || e.target === node.id) : [];
  const description = item && !edge?.same_identity && publishedDescription(result, item);
  const evidence = result.evidence.filter((e) => item?.evidence_ids.includes(e.id));
  function changeKinds(next: ReadonlySet<string>) {
    setHiddenKinds(next);
    if (edge && next.has(relation(edge))) choose([]);
  }
  const visibleEvidence = new Set([...[...nodes, ...edges].flatMap((item) => item.evidence_ids), ...originals.map((ref) => ref.id)]);
  const endpoints = [empty, ...nodes.map((n) => ({ value: n.id, label: [n.label, n.kb_name].join(" · ") }))];
  function choose(ids: string[]) {
    setSelected(ids);
    if (ids.length) {
      if (ids.join() !== selected.join()) setTab("detail");
      setInspector(true);
      if (narrow) setSheet(true);
    }
  }
  function expand(id: string, preferNewEvidence = false, cursor?: string) {
    if (busy || loaded.nodes.length >= 300) return;
    setSheet(false);
    onSearch({ op: "neighbors", node_id: id, direction, cursor, ...(preferNewEvidence ? { prefer_new_evidence: true } : {}) });
  }
  function path(ids: readonly string[]) {
    setFrom(ids[0] ?? "");
    setTo(ids[1] ?? "");
    setView("paths");
    setSheet(false);
  }
  function edgeScope(e: Edge) {
    if (e.same_identity) return [byId.get(e.source)?.kb_name, byId.get(e.target)?.kb_name].join(" ↔ ");
    return [e.kb_name, t(`graph.review.${assessments.get(e.id)?.status ?? "unknown"}`)].join(" · ");
  }
  function edgeLabel(e: Edge) {
    return [byId.get(e.source)?.label, e.same_identity ? t("graph.sameIdentity") : e.type_name || t("graph.relations"), byId.get(e.target)?.label].join(connector(e));
  }
  function row(id: string, name: string, subtitle: string, key = id) {
    return <Button type="button" key={key} variant="ghost" data-surface-tint-hover="neutral" wrap className="w-full justify-start whitespace-normal break-all text-left"
      onClick={() => choose([id])}>
      <span className="min-w-0"><span className="block text-xs font-normal text-fg-muted">{subtitle}</span>{name}</span>
    </Button>;
  }
  // 一覧はエンティティの後に関係を並べる。確認状況は記録がある関係だけに出す。
  const listRows = [
    ...nodes.map((n) => ({ id: n.id, name: n.label, kind: n.type_name || t("graph.entity"), kb: n.kb_name, review: "",
      relations: edges.filter((e) => e.source === n.id || e.target === n.id).length as number | undefined })),
    ...edges.map((e) => ({ id: e.id, name: edgeLabel(e), kind: e.same_identity ? t("graph.sameIdentity") : e.type_name || t("graph.relations"),
      kb: e.same_identity ? edgeScope(e) : e.kb_name, review: assessments.get(e.id) ? t(`graph.review.${assessments.get(e.id)!.status}`) : "",
      relations: undefined })),
  ];
  const paging = usePagination(listRows, listSize, { resetKey: JSON.stringify([filter, sources, [...hiddenKinds], hidden.size]) });
  // ノードの関係は、Wiki 検索と同じ「向き・種類・相手の名前」の 1 行にする（#7146）。
  function relationRow(e: Edge, from: Node) {
    const other = byId.get(e.source === from.id ? e.target : e.source);
    const outgoing = e.source === from.id;
    const Icon = !isDirected(e) ? Minus : outgoing ? ArrowRight : ArrowLeft;
    return <li key={e.id} className="relative flex min-w-0 items-start gap-2 py-1">
      <span className="inline-flex min-h-[var(--control-height-sm)] max-w-[50%] shrink-0 items-center gap-1 break-all text-xs text-fg-muted">
        <Icon size={14} aria-hidden className="shrink-0" />
        <span className="sr-only">{isDirected(e) ? t(outgoing ? "wiki.search.outgoing" : "wiki.search.incoming") : directionLabel(e)}</span>
        {e.same_identity ? t("graph.sameIdentity") : e.type_name || t("graph.relations")}
      </span>
      <div className="min-w-0 flex-1">
        <Button type="button" size="sm" variant="ghost" wrap className="w-full justify-start break-all text-left" onClick={() => choose([e.id])}>{other?.label}</Button>
        {/* 別のナレッジベースの相手と、確認の記録がある関係だけ、補足を出す。補足が無いものは「記録なし・照合不可」で、「概要」に出る。 */}
        {(e.same_identity || assessments.get(e.id)) && <p className="px-2 text-xs text-fg-muted">{e.same_identity ? other?.kb_name : edgeScope(e)}</p>}
      </div>
    </li>;
  }
  const directionField = <SelectField id="graph-direction" label={t("graph.direction")} width="sm" value={direction}
    {...(view === "paths" ? { size: "md" } : { size: "sm", labelPlacement: "inline" })}
    onValueChange={setDirection} options={([ "both", "out", "in" ] as const).map((value) => ({ value, label: t(`graph.${value}`) }))} />;
  const edit = () => {
    if (!item || !onEdit) return;
    setSheet(false);
    onEdit({ item_id: item.id, build_id: item.build_id, kind: "label" in item ? "node" : "edge",
      label: "label" in item ? item.label : edgeLabel(item) });
  };
  const detail = !item ? <>
    <GraphInspectorHeader as="h2" />
    <p className="pr-graph-inspector-body text-sm text-fg-muted">{t("graph.choose")}</p>
  </> : <>
    <GraphInspectorHeader as="h2" kind={typeLabel(item)} title={node?.label ?? (edge && edgeLabel(edge))} />
    <Tabs className="pr-graph-inspector-tabs" idPrefix="graph-inspector" ariaLabel={t("graph.details")} value={tab} onChange={setTab} items={[
      { id: "detail", label: t("graph.overview") },
      // 関係の始点と終点は「概要」に出すので、関係を選んだときは出さない（#7153）。
      ...(node ? [{ id: "links", label: t("graph.relations"), count: connected.length }] : []),
      { id: "evidence", label: t("graph.evidence"), count: evidence.length },
    ]} />
    <div className="pr-graph-inspector-body text-sm">
      <TabPanel idPrefix="graph-inspector" id="detail" value={tab}>
        <div className="space-y-3 break-all">
          {!edge?.same_identity && (description ? <div className="space-y-1">
            <p className="font-semibold">{t("graph.descriptionQuote")}</p>
            <SourceQuote>{description.text}</SourceQuote>
            <GraphSource heading={sourceLabels.headings.get(description.source.id)} source={description.source} />
          </div> : <p className="text-xs text-fg-muted">{t("graph.descriptionUnavailable")}</p>)}
          {node?.ranks.graph != null && <p className="text-xs text-fg-muted">{t("graph.rank", { rank: node.ranks.graph })}</p>}
          {edge && <p>{directionLabel(edge)}</p>}
          {edge && !edge.same_identity && <p>{t("graph.review.filter")} · {t(`graph.review.${assessments.get(edge.id)?.status ?? "unknown"}`)}</p>}
          {conditionFiltered && <p className="text-sm text-fg-muted">{t("graph.review.filtered")}</p>}
          {condition && <div className="space-y-1">
            <strong>{t("graph.review.condition")}</strong>
            <SourceQuote>{condition.text}</SourceQuote>
            <GraphSource heading={sourceLabels.headings.get(condition.source.id)} source={condition.source} />
          </div>}
          {edge?.manual && <p className="font-semibold">{t("graph.edge.manual")}</p>}
          {edge && [edge.source, edge.target].map((id, i) => row(id, byId.get(id)?.label ?? id, edge.same_identity ? byId.get(id)?.kb_name ?? edgeScope(edge) :
            isDirected(edge) ? t(i ? "graph.to" : "graph.from") : t("graph.edge.endpoint"), id + i))}
        </div>
      </TabPanel>
      <TabPanel idPrefix="graph-inspector" id="links" value={tab}>
        {node && (connected.length ? <ul className="divide-y divide-border">{connected.map((e) => relationRow(e, node))}</ul> : t("graph.emptyRelations"))}
      </TabPanel>
      <TabPanel idPrefix="graph-inspector" id="evidence" value={tab}>
        {evidence.length ? evidence.map((e) => <article key={e.id} className="space-y-2 break-words border-b border-border py-3">
          <GraphSource heading={sourceLabels.headings.get(e.id)} source={e} />
          <SourceQuote>{condition && condition.source === e
            ? <>{condition.before}<mark>{condition.text}</mark>{condition.after}</> : description && description.source === e
            ? <>{description.before}<mark>{description.text}</mark>{description.after}</> : e.text}</SourceQuote>
          <div className="flex flex-wrap gap-2">
          {profileId && tab === "evidence" && <GraphReferences key={JSON.stringify([profileId, item.id, e.id, e.build_id])}
            profileId={profileId} evidence={e} onStale={() => onStale("references")} />}
          {onCite && tab === "evidence" && <Button size="sm" variant="secondary" icon={Network} disabled={busy}
            onClick={() => onCite(e)}>{t("graph.cite.open")}</Button>}
          {onSuggest && tab === "evidence" && <Button size="sm" variant="secondary" wrap icon={Route} disabled={busy}
            onClick={() => onSuggest(e)}>{t("graph.suggest.open")}</Button>}
          <GraphChatButton profileId={profileId} evidence={e} question={question} name={sourceLabels.headings.get(e.id) ?? t("graph.evidence")} />
          </div>
        </article>) : t("graph.emptyEvidence")}
      </TabPanel>
    </div>
    {(node || (onEdit && !edge?.same_identity)) && <div className="pr-graph-inspector-foot">
      {node && <>
        {view !== "paths" && directionField}
        <Button size="sm" variant="secondary" disabled={busy || loaded.nodes.length >= 300} onClick={() => expand(node.id)}>{t("wiki.graph.expandNeighbors")}</Button>
        {branch?.expandedDirection === direction && branch.next_cursor &&
          <Button size="sm" variant="secondary" disabled={busy || loaded.nodes.length >= 300}
            onClick={() => expand(node.id, branch.preferNewEvidence, branch.next_cursor ?? undefined)}>{t(branch.preferNewEvidence ? "graph.moreEvidence" : "graph.moreNeighbors")}</Button>}
        <ActionMenuButton label={t("common.objectActions.more")} ariaLabel={`${t("common.objectActions.more")}（${node.label}）`} testId="graph-node-actions" actions={[
          { id: "evidence", label: t("graph.expandEvidence"), disabled: busy || loaded.nodes.length >= 300, onSelect: () => expand(node.id, true) },
          { id: "collapse", label: t("wiki.graph.collapse"), visible: layers.additions.has(node.id), disabled: busy, onSelect: () => onCollapse(node.id) },
          { id: "path", label: t("graph.findPath"), icon: Route, onSelect: () => path(selected.filter((id) => byId.has(id))) },
          { id: "focus", label: t("wiki.graph.focusSelection"), icon: Focus, visible: view === "graph", onSelect: () => {
            camera.current?.centerNode(node.id); setSheet(false);
          } },
          { id: "edit", label: t("graph.corrections"), visible: !!onEdit, disabled: busy, onSelect: edit },
        ]} />
      </>}
      {edge && <Button size="sm" variant="secondary" disabled={busy} onClick={edit}>{t("graph.corrections")}</Button>}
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
  // 結果についての案内は 1 つの枠の項目にする（messaging.md §3.4.3）。
  const limits: (CombinedBannerItem | false)[] = [
    result.partial && { id: "partial", severity: "warning", title: t("graph.partial") },
    result.truncated && { id: "truncated", severity: "warning", title: t("graph.truncated") },
  ];
  const notices = [...limits, (layers.limitReached || loaded.nodes.length >= 300) && { id: "max", severity: "warning" as const, title: t("graph.max") }];
  // 前の案内・「ありません」と入れ替えるときはすぐ出し、入れ替える相手が無ければ早く終わる検索で点滅させない。
  const none = !loaded.nodes.length && !loaded.sources?.length;
  const replaces = none || notices.some(Boolean) || (view === "paths" && !paths.length);
  const progress = searching && <div className="p-3 empty:hidden"><ProcessingIndicator active placement="result" operationKey="graph-search" label={searching.label}
    activityIcon={searching.spinner ? "spinner" : "none"} revealDelayMs={replaces ? 0 : REFRESH_REVEAL_DELAY_MS} testId="graph-searching" /></div>;
  // 直前の図や端点名は再利用せず、経路の再検索で改めて権限を確認する。
  if (pathRequest && !loaded.nodes.length) {
    return <Card className="min-w-0 overflow-auto" aria-busy={busy}>
      {action && <div className="flex justify-end px-3 pt-1">{action}</div>}
      {progress || <CombinedBanner className="m-3" items={limits} />}
      {searching ? <Skeleton className="mx-3 h-36" /> : <EmptyState title={t("graph.noPath")} hint={t("graph.retryPathHint")} />}
      {/* 押したボタンを検索中も残し、フォーカスを保つ。 */}
      <div className="flex flex-wrap items-end justify-center gap-2 p-3">
        {directionField}
        <Button type="button" icon={Route} loading={!!searching?.paths} disabled={busy && !searching?.paths}
          onClick={() => onSearch({ op: "paths", source_id: from, target_id: to, direction })}>{t("graph.findPath")}</Button>
      </div>
    </Card>;
  }
  // 検索結果のページ送りは件数の行に置く。結果が 0 件のページでも前へ戻れるようにする（#7153）。
  const pager = <CursorPagination depth={(layers.base.page ?? 1) - 1} count={layers.base.nodes.length}
    nextCursor={layers.base.next_cursor} disabled={busy} ariaLabel={t("graph.pages")} className="ml-auto w-40"
    onPrevious={() => layers.base.previous_cursor && onPage(layers.base.previous_cursor, view)}
    onNext={(cursor) => onPage(cursor, view)} />;
  return <Card className={`@container min-w-0 overflow-clip ${column}`} aria-busy={busy}>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 border-b border-border px-3">
      <Tabs idPrefix="graph-results" ariaLabel={t("graph.title")} value={view} onChange={(next) => {
        if (next === "graph") setGraphOpened(true);
        setView(next);
      }} items={[
        { id: "graph", label: t("wiki.search.graph"), icon: Network },
        ...(loaded.sources?.length ? [{ id: "sources", label: t("graph.sources"), icon: FileText, count: originals.length }] : []), { id: "list", label: t("wiki.search.list"), icon: List },
        { id: "paths", label: t("graph.paths"), icon: Route },
      ]} />
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 py-1">
        {profileId && recommendKbIds?.length && onCite && !busy && auth.hasPermission(MENU_PERMISSIONS.chat) ?
          <GraphRecommendation key={JSON.stringify([owner, profileId, recommendKbIds, question, [...visibleEvidence]])}
            profileId={profileId} kbIds={recommendKbIds} question={question} narrow={narrow} onCite={onCite}
            onStale={() => onStale("references")} headings={sourceLabels.headings}
            evidence={result.evidence.filter((ref) => visibleEvidence.has(ref.id) && recommendKbIds.includes(ref.kb_id))} /> : null}
        {question && <GraphChatButton profileId={profileId} question={question} />}
        {!open && <Button variant="ghost" size="sm" iconOnly icon={PanelRightOpen} aria-label={t("graph.open")}
          onClick={() => narrow ? setSheet(true) : setInspector(true)} />}
        {action}
      </div>
    </div>
    {none && <div className="px-3 py-1 empty:hidden">{pager}</div>}
    {progress || <CombinedBanner className="mx-3 mt-3" items={notices} />}
    {none ? searching ? <Skeleton className="m-3 h-48" /> : <EmptyState title={t("graph.noResult")} hint={t("graph.noResultHint")} /> :
      <div className={`${staleContentClass(!!searching)} pr-graph-workspace grid min-h-0 min-w-0 flex-1 ${full ? "overflow-auto" : ""} ${fill ? "grid-rows-1" : ""} ${open ? INSPECTOR_COLUMNS : "grid-cols-1"}`}>
        <div className={`pr-graph-main min-h-0 min-w-0 space-y-2 overflow-auto p-3 ${fill ? "flex flex-col" : ""}`}>
          <div className="flex flex-wrap items-center gap-2"><div className="pr-graph-hint flex flex-wrap items-center gap-2 text-xs text-fg-muted">
            <span>{t("graph.stats", { nodes: nodes.length, edges: edges.length, evidence: visibleEvidence.size })}</span>
          </div>{pager}</div>
          <div className={`flex flex-wrap items-center gap-2 ${fill ? "shrink-0" : "pr-graph-tools"}`}>
            {/* 種類はエンティティの絞り込みなので、原文の一覧では出さない。 */}
            {view !== "sources" && <SelectField id="graph-type" label={t("graph.kind")} labelPlacement="inline" width="md" size="sm" value={filter}
              options={[{ value: "", label: t("graph.all") }, ...types.map((v) => ({ value: v.id, label: v.label }))]}
              onValueChange={(value) => { setFilter(value); choose([]); }} />}
            <GraphFilters result={loaded} labels={sourceLabels} value={sources} onChange={(value) => { setSources(value); choose([]); }}
              kinds={edgeKinds} hidden={hiddenKinds} onHidden={changeKinds} />
            {/* 配置の選択は図の部品が描く。図以外の表示では出さない。 */}
            <div ref={setLayoutSlot} className={view === "graph" ? "contents" : "hidden"} />
            <GraphExport scope={scope} camera={camera} result={result} graph={view === "graph"}
              ids={view === "paths" ? [...new Set(paths.flatMap((p) => [...p.nodes, ...p.edges]))] : [...nodes, ...edges].map((item) => item.id)} onStale={onStale} busy={busy} />
            {!!hidden.size && <Button variant="secondary" size="sm" onClick={() => setHidden(new Set())}>{t("graph.restore")}</Button>}
          </div>
          {!nodes.length && !!loaded.nodes.length && view !== "sources" && <p role="status" className="text-sm text-fg-muted">{t("graph.noneMatching")}</p>}
          <TabPanel idPrefix="graph-results" id="graph" value={view} keepMounted={graphOpened}>
            <GraphExplorer ref={camera} testId="semantic-graph" nodes={drawnNodes} edges={drawnEdges}
              layouts={{ labels: layoutLabels, defaultMode: "hierarchy", container: layoutSlot,
                path: layoutPath(result.strategy, paths, edges),
                preferenceKey: owner ? `rag.${profileId ? "graph" : "kb-graph"}.${owner}` : undefined }}
              nodeKinds={types} edgeKinds={edgeKinds} edgeFilter={{ hidden: hiddenKinds, onChange: changeKinds }} labels={labels} selectedIds={selected} onSelectionChange={choose}
              onExpand={(id) => expand(id)} onOpen={(id) => choose([id])} onCollapse={onCollapse} onConnect={path}
              onRemove={(ids) => { setHidden(new Set([...hidden, ...ids])); choose([]); }} />
          </TabPanel>
          <TabPanel idPrefix="graph-results" id="sources" value={view} className={column}>
            <ListScrollRegion className={region} label={t("graph.sources")}>
              {originals.map((ref) => <article key={ref.id} className="space-y-2 break-words border-b border-border py-3 last:border-0">
                <GraphSource heading={sourceLabels.headings.get(ref.id)} source={ref} />
                <SourceQuote>{ref.text}</SourceQuote>
                <GraphChatButton profileId={profileId} evidence={ref} question={question} name={sourceLabels.headings.get(ref.id) ?? t("graph.evidence")} />
              </article>)}
            </ListScrollRegion>
            {!originals.length && <p role="status" className="text-sm text-fg-muted">{t("graph.noneMatching")}</p>}
          </TabPanel>
          <TabPanel idPrefix="graph-results" id="list" value={view} className={column}>
            {!!listRows.length && <div className={`space-y-2 ${column}`}>
              <ListCount total={listRows.length} />
              <DataTable
                ariaLabel={t("wiki.search.list")} scrollAriaLabel={t("wiki.search.list")} scrollTestId="graph-list" className={region}
                rows={paging.pageItems} getRowKey={(item) => item.id} onRowClick={(item) => choose([item.id])}
                selectedRowKey={selected.length === 1 ? selected[0] : null} isRowSelected={(item) => selected.includes(item.id)}
                rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
                stickyHeader visibleRows={fill ? undefined : INFORMATION_TABLE_VISIBLE_ROWS} tableClassName="w-full"
                columns={[
                  { key: "name", header: t("wiki.graph.name"), rowHeader: true, render: (item) => <RowTitleButton title={item.name}
                    subtitle={<><span className="md:hidden">{[item.kind, item.kb].join(" · ")}{item.review && " · "}</span>{item.review}</>}
                    current={selected.includes(item.id)} onClick={() => choose([item.id])} /> },
                  { key: "kind", header: t("wiki.graph.kind"), narrow: "hidden", className: "[overflow-wrap:anywhere]", render: (item) => item.kind },
                  { key: "kb", header: t("wiki.search.kb"), narrow: "hidden", className: "[overflow-wrap:anywhere]", render: (item) => item.kb },
                  { key: "relations", header: t("wiki.graph.relationCount"), align: "right", className: "tnum whitespace-nowrap", render: (item) => item.relations ?? "—" },
                ]} />
              <Pagination page={paging.page} totalPages={paging.totalPages} onPageChange={paging.setPage} range={paging.range}
                pageSize={listSize} onPageSizeChange={setListSize} pageSizeOptions={LIST_PAGE_SIZES} labels={paginationLabels()} ariaLabel={t("wiki.search.list")} />
            </div>}
          </TabPanel>
          <TabPanel idPrefix="graph-results" id="paths" value={view} className={`space-y-3 ${column}`}>
            <div className="flex flex-wrap items-end gap-2">
              <SelectField id="graph-from" width="sm" label={t("graph.from")} value={from} options={endpoints} onValueChange={setFrom} />
              <SelectField id="graph-to" width="sm" label={t("graph.to")} value={to} options={endpoints} onValueChange={setTo} />
              {directionField}
              <Button type="button" icon={Route} loading={!!searching?.paths} onClick={() => onSearch({ op: "paths", source_id: from, target_id: to, direction })}
                disabled={(busy && !searching?.paths) || !byId.has(from) || !byId.has(to) || from === to}>{t("graph.findPath")}</Button>
            </div>
            {!paths.length && !searching && <p className="text-sm text-fg-muted">{t("graph.emptyPaths")}</p>}
            {!!paths.length && <ListScrollRegion className={region} label={t("graph.paths")}>
            {paths.map((p, i) => <div key={JSON.stringify([p.nodes, p.edges])} className="rounded-lg border border-border p-3">
              <strong className="text-sm">{t("graph.path", { number: i + 1 })}</strong>
              {p.edges.map((id) => {
                const e = edges.find((e) => e.id === id);
                return e && row(e.id, edgeLabel(e), edgeScope(e));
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
