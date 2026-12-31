import { conceptKinds, conceptGraph, conceptGraphHas } from "./conceptModel";
import { type Ref, useImperativeHandle, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWorkspaceState } from "../components/WorkspaceState";
import {
  AlertTriangle,
  BookOpen,
  Boxes,
  CalendarClock,
  Circle,
  Columns3,
  Database,
  Layers,
  ListOrdered,
  MessageSquare,
  Network,
  Route,
  ShieldCheck,
  Sigma,
  Table2,
  Tag,
  type LucideIcon,
} from "lucide-react";
import {
  ViewportPortal,
  useReactFlow,
  useReactFlowStoreApi,
  useViewportStore,
  type Viewport,
  type Edge,
  type Node,
  type NodeChangeset,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { Button, fieldControlClassName, CollapsedListToggle, TabPanel, Tabs, useCollapsedList, normalizeForMatch } from "@production-ready/ui";
import { GRAPH_OVERVIEW_MIN_ZOOM, GRAPH_READABLE_MIN_ZOOM, graphReadableViewport, directedGraphBundles, applyGraphNodeDimensionChanges, applyGraphNodePositionChanges, GRAPH_EDGE_LABEL_PROPS, GRAPH_EDGE_MARKER, GRAPH_NODE_CARD_SIZE, GraphCanvas, GraphCanvasFrame, GraphCanvasProvider, GraphCanvasControls, graphEdgeStyle, GraphLegend, GraphLegendSwatch, graphNeighborIds, GraphNodeCard, GraphPointNode, GraphParallelEdge, GraphSearchNavigation, selectGraphEdgeHandles, type GraphEdgeHandleSelection, type GraphNodeDimensions, type GraphRect } from "@production-ready/ui/graph";
import { useValuesChanged } from "../lib/render-sync";

import { t } from "../lib/i18n";
import {
  layoutOntologyGraphSemanticMatrix,
  ontologyGraphObjectClusterKey,
  type GraphPoint,
  type OntologyGraphSemanticLane,
  type OntologyGraphSemanticLaneId,
} from "./graphLayout";
import { cssVar, edgeStroke, graphStatusEdge, kindOf, nodeFill, nodeFillVar, nodeStroke } from "./graphPalette";
import {
  cardinalityShortLabel,
  isOntologyContainmentEdge,
  isOntologyDetailNodeKind,
  isOntologyJoinEdge,
  isOntologyMappingEdge,
  ontologyGraphForViewMode,
  ontologyGraphWithDetailVisibility,
  type OntologyGraphViewMode,
} from "./graphView";
import { graphValidationMark, ontologyNodeDisplay, ontologyNodeKindLabel, ontologyNodeSearchValues } from "./nodeDisplay";
import { ontologyRelationshipKindLabel } from "./relationshipKind";
import { OntologyConceptExplorer } from "./OntologyConceptExplorer";
import type { GraphExplorerHandle } from "@production-ready/ui/graph-explorer";
import type { OntologyGraph, OntologyNode } from "./types";
import { collapsedListLabels } from "../lib/pagination-labels";

interface OntologyGraphCanvasProps {
  graph: OntologyGraph;
  workspaceKey?: string;
  onSearchNode?: (id: string) => void;
  onRestoreSelection?: (node: string | null, edge: string | null, members?: readonly string[]) => void;
  locateControls?: Ref<{ reveal: () => void }>;
  revealEdge?: { id: string } | null;
  onEdgeVisibility?: (shown: boolean) => void;
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  selectedMembers?: readonly string[];
  onSelectNode?: (nodeId: string | null) => void;
  onSelectEdge?: (edgeId: string, members?: readonly string[]) => void;
  /** 決定論 NL Playground 等のハイライト。指定時は非対象を減光し、対象の枠を強調する。 */
  highlightNodeIds?: string[];
  highlightEdgeIds?: string[];
  viewMode?: OntologyGraphViewMode;
  defaultViewMode?: OntologyGraphViewMode;
  onViewModeChange?: (mode: OntologyGraphViewMode) => void;
}

const NODE_WIDTH = GRAPH_NODE_CARD_SIZE.width;
const NODE_HEIGHT = GRAPH_NODE_CARD_SIZE.height;
const GRAPH_VIEW_MODES: Array<{ id: OntologyGraphViewMode; labelKey: string; icon: LucideIcon }> = [
  { id: "grounding", labelKey: "nl2sql.ontology.graphMode.grounding", icon: Route },
  { id: "all", labelKey: "nl2sql.ontology.graphMode.all", icon: Network },
  { id: "physical_er", labelKey: "nl2sql.ontology.graphMode.physicalEr", icon: Table2 },
];
const LANE_LABEL_KEYS: Record<OntologyGraphSemanticLaneId, string> = {
  business: "nl2sql.ontology.graphLane.business",
  attribute: "nl2sql.ontology.graphLane.attribute",
  physical: "nl2sql.ontology.graphLane.physical",
  detail: "nl2sql.ontology.graphLane.detail",
};

const KIND_ICONS: Record<string, LucideIcon> = {
  schema: Database,
  table: Table2,
  view: Layers,
  column: Columns3,
  business_entity: Boxes,
  object_type: Boxes, interface: Layers, function: Sigma, action_type: Route, shared_property: Tag, value_type: BookOpen, enumeration: ListOrdered, object_set: Boxes,
  business_event: CalendarClock,
  property: Tag,
  metric: Sigma,
  business_term: BookOpen,
  business_rule: ShieldCheck,
  enum_value: ListOrdered,
  question_intent: MessageSquare,
  validation_finding: AlertTriangle,
};

function nodeShape(node: OntologyNode): string {
  if (node.kind === "metric") return "18px";
  if (node.kind === "validation_finding") return "3px";
  return "8px";
}

interface OntologyNodeData extends Record<string, unknown> {
  node: OntologyNode;
  point: boolean;
  group?: { label: string; remaining: number };
  highlighted: boolean;
  /** グラフ内検索の一致(接地ハイライトとは別チャネル: リングで表現)。 */
  searchMatched: boolean;
  dimmed: boolean;
  stats?: {
    columnCount: number;
    joinCount: number;
  };
}

/** smoothstep の pathOptions(stepPosition 等)を持てる Edge のローカル拡張。 */
type OntologyFlowEdge = Edge & {
  members?: readonly string[];
  pathOptions?: { borderRadius?: number; offset?: number; stepPosition?: number };
};

/** 凡例と kind フィルタで使う表示グループ。 */
const LEGEND_GROUPS: Array<{
  id: string;
  labelKey: string;
  swatchKind: string;
  kinds: string[];
}> = [
  {
    id: "business",
    labelKey: "nl2sql.ontology.legend.business",
    swatchKind: "business_entity",
    kinds: ["business_entity", "business_event", "business_term", "business_rule"],
  },
  {
    id: "physical",
    labelKey: "nl2sql.ontology.legend.physical",
    swatchKind: "table",
    kinds: ["schema", "table", "view"],
  },
  {
    id: "attribute",
    labelKey: "nl2sql.ontology.legend.attribute",
    swatchKind: "property",
    kinds: ["property", "column", "enum_value"],
  },
  {
    id: "metric",
    labelKey: "nl2sql.ontology.legend.metric",
    swatchKind: "metric",
    kinds: ["metric"],
  },
];

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** アイコン + 業務名 + 技術名のカード。型=塗り/状態=枠のチャネル分離は graphPalette を踏襲。
 *  memo 化でドラッグ中の無関係ノード再レンダを防ぐ。 */
const OntologyNodeCard = memo(function OntologyNodeCard({
  data,
  selected,
}: NodeProps<Node<OntologyNodeData>>) {
  const { node, highlighted, searchMatched, dimmed, stats } = data;
  const Icon = KIND_ICONS[node.kind] ?? Circle;
  const display = ontologyNodeDisplay(node, { highlighted });
  const emphasizedBorder = selected || highlighted || node.validation_status === "blocked";
  const showStats =
    (node.kind === "table" || node.kind === "view") &&
    Boolean(stats && (stats.columnCount > 0 || stats.joinCount > 0));
  const statLabels = showStats ? [
    t("nl2sql.ontology.nodeStats.columns", { count: stats?.columnCount ?? 0 }),
    ...(stats?.joinCount ? [t("nl2sql.ontology.nodeStats.joins", { count: stats.joinCount })] : []),
  ] : [];
  const hoverTitle = [
    graphValidationMark(node.validation_status, display.primaryLabel),
    display.secondaryLabel,
    node.description_ja || node.description || "",
  ]
    .filter(Boolean)
    .join("\n");
  if (data.point) {
    const label = data.group?.label ?? graphValidationMark(node.validation_status, display.primaryLabel);
    return (
      <GraphPointNode label={label} caption={data.group ? undefined : statLabels.join(" · ")}
        count={data.group?.remaining} selected={selected} matched={searchMatched}
        fill={data.group ? "var(--color-graph-metric)" : nodeFill(node)}
        stroke={highlighted ? cssVar("--color-accent-fg") : nodeStroke(node, false)}
        style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
        data-graph-dimmed={dimmed || undefined}
        title={data.group ? label : [display.kindLabel, hoverTitle].filter(Boolean).join("\n")}
        data-testid={data.group ? "ontology-group-point" : `ontology-node-card-${node.id}`}
        data-ontology-node-kind={data.group ? undefined : node.kind}
        data-ontology-node-grounded={highlighted ? "true" : "false"}>
        {!data.group && <span className="sr-only">{display.kindLabel} {display.secondaryLabel}</span>}
      </GraphPointNode>
    );
  }
  return (
    <GraphNodeCard
      icon={Icon}
      kindLabel={display.kindLabel}
      primary={graphValidationMark(node.validation_status, display.primaryLabel)}
      secondary={display.secondaryLabel}
      stats={statLabels}
      fill={kindOf(node.kind) === "physical" || node.kind === "column" ? cssVar("--color-graph-default") : nodeFill(node)}
      iconFill={nodeFill(node)}
      stroke={highlighted ? cssVar("--color-accent-fg") : nodeStroke(node, false)}
      emphasized={emphasizedBorder}
      radius={nodeShape(node)}
      selected={selected}
      matched={searchMatched}
      dimmed={dimmed}
      kindLabelTestId="ontology-node-kind-label"
      data-testid={`ontology-node-card-${node.id}`}
      data-ontology-node-kind={node.kind}
      // 接地(ハイライト)は枠色と opacity で表すため、テストから検証できる印を残す。
      data-ontology-node-grounded={highlighted ? "true" : "false"}
      title={hoverTitle}
    />
  );
});

// 型マップはモジュールレベル定数にする(インライン定義だと毎レンダで全要素が再マウントされる)
const NODE_TYPES = { ontology: OntologyNodeCard };
const EDGE_TYPES = { ontologyParallel: GraphParallelEdge };

/**
 * 凡例: 表示中グラフに存在する種別グループのみを表示し、クリックで種別フィルタを
 * トグルする(Bloom 流)。凡例=フィルタなので role="group" + aria-pressed を付ける。
 */
function OntologyGraphLegend({
  presentGroupIds,
  disabledGroupIds,
  onToggleGroup,
}: {
  presentGroupIds: Set<string>;
  disabledGroupIds: Set<string>;
  onToggleGroup: (groupId: string) => void;
}) {
  const groups = LEGEND_GROUPS.filter((group) => presentGroupIds.has(group.id));
  if (groups.length === 0) return null;
  return (
    <GraphLegend
      label={t("nl2sql.ontology.legendLabel")}
      items={groups.map((group) => ({ id: group.id, label: t(group.labelKey), marker: <GraphLegendSwatch fill={cssVar(nodeFillVar(group.swatchKind))} />, hint: t("nl2sql.ontology.legendToggleHint") }))}
      disabledIds={disabledGroupIds} onToggle={onToggleGroup} testId="ontology-graph-legend"
    >
        <span className="inline-flex items-center gap-text whitespace-normal px-text">
          <span
            className="h-px w-5 shrink-0 border-t"
            style={{ borderColor: cssVar("--color-graph-line") }}
            aria-hidden="true"
          />
          {t("nl2sql.ontology.legend.mapping")}
        </span>
    </GraphLegend>
  );
}

const normalize = normalizeForMatch;

function objectNodeStats(graph: OntologyGraph): Map<string, { columnCount: number; joinCount: number }> {
  const stats = new Map<string, { columnCount: number; joinCount: number }>();
  const ensure = (key: string) => {
    const current = stats.get(key) ?? { columnCount: 0, joinCount: 0 };
    stats.set(key, current);
    return current;
  };
  for (const node of graph.nodes) {
    if (node.kind !== "column") continue;
    const objectKey = ontologyGraphObjectClusterKey(node);
    if (objectKey) ensure(objectKey).columnCount += 1;
  }
  const objectKeyByNodeId = new Map(
    graph.nodes
      .map((node) => [node.id, ontologyGraphObjectClusterKey(node)] as const)
      .filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
  );
  const counted = new Set<string>();
  for (const edge of graph.edges) {
    if ((edge.join_conditions ?? []).length === 0) continue;
    for (const nodeId of [edge.source_node_id, edge.target_node_id]) {
      const objectKey = objectKeyByNodeId.get(nodeId);
      if (!objectKey) continue;
      const countKey = `${edge.id}\u0000${objectKey}`;
      if (counted.has(countKey)) continue;
      counted.add(countKey);
      ensure(objectKey).joinCount += 1;
    }
  }
  return stats;
}

function LaneOverlays({ lanes }: { lanes: OntologyGraphSemanticLane[] }) {
  return (
    <ViewportPortal>
      {lanes.map((lane) => (
        <div
          key={lane.id}
          className="pointer-events-none absolute flex items-start"
          data-testid={`ontology-graph-lane-${lane.id}`}
          style={{
            // React Flow のビューポート座標（ズームに追従する幾何値）なので px で指定する。
            // eslint-disable-next-line design-system/restricted-syntax
            transform: `translate(18px, ${lane.y + 2}px)`,
            height: lane.height,
            width: 176,
          }}
        >
          <span data-ontology-lane-label={lane.id} data-graph-detail-only className="rounded-md border border-border bg-surface px-action py-text text-xs font-semibold leading-4 text-fg-muted shadow-sm">
            {t(LANE_LABEL_KEYS[lane.id])}
          </span>
        </div>
      ))}
    </ViewportPortal>
  );
}

function OntologyFlow({
  graph,
  workspaceKey = "canvas",
  onSearchNode, onRestoreSelection, locateControls, revealEdge, onEdgeVisibility,
  selectedNodeId,
  selectedEdgeId,
  selectedMembers,
  onSelectNode,
  onSelectEdge,
  highlightNodeIds,
  highlightEdgeIds,
  viewMode,
  defaultViewMode,
  onViewModeChange,
}: OntologyGraphCanvasProps) {
  const flow = useReactFlow();
  const { viewportStore } = useReactFlowStoreApi();
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const [canvasVisible, setCanvasVisible] = useState(false);
  // カードの画布は全体の表示（探索の画布）から切り替えたときに作られるので、要素ごとに測り直す。
  const [canvasElement, setCanvasElement] = useState<HTMLDivElement | null>(null);
  const attachCanvas = useCallback((element: HTMLDivElement | null) => {
    canvasRef.current = element;
    setCanvasElement(element);
    if (!element) setCanvasVisible(false);
  }, []);
  const stateKey = `ontology-graph:${workspaceKey}:${graph.revision?.id ?? graph.revision_id ?? "current"}`;
  const [search, setSearch] = useWorkspaceState(`${stateKey}:search`, "");
  const [storedConceptKind, setConceptKind] = useWorkspaceState(`${stateKey}:concept`, "");
  // 旧方式の 13 種類の値が会話の保存に残っていても、絞り込まずに全体を出す（#6458）。
  const conceptKind = (conceptKinds as readonly string[]).includes(storedConceptKind) ? storedConceptKind : "";
  const [searchCursor, setSearchCursor] = useState(0);
  const [disabledLegendGroups, setDisabledLegendGroups] = useState<Set<string>>(new Set());
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  // ドラッグによる座標上書き。レイアウトは決定論のまま、差分だけを保持する
  const [positionOverrides, setPositionOverrides] = useState<Map<string, GraphPoint>>(
    () => new Map()
  );
  // React Flow が実測したノードサイズ。`measured` として返さないと配列再生成のたびに
  // handleBounds がリセットされ、全エッジが 1 フレーム消えて点滅する(controlled flow の契約)
  const [measuredById, setMeasuredById] = useState<Map<string, GraphNodeDimensions>>(
    () => new Map()
  );
  const [internalViewMode, setInternalViewMode] = useState<OntologyGraphViewMode>(
    defaultViewMode ?? "all"
  );
  const currentViewMode = viewMode ?? internalViewMode;
  // 列・列挙値は、全体では最初から出し、物理 ER と接地パスでは畳む（#7178）。利用者が選んだ後は、どの表示でもその選択に従う。
  const [detailsChoice, setShowDetails] = useState<boolean>();
  const showDetails = detailsChoice ?? currentViewMode === "all";
  const viewTabsId = useId();
  const cameras = useRef(new Map<OntologyGraphViewMode, {
    viewport?: Viewport;
    node?: string | null;
    edge?: string | null;
    members?: readonly string[];
    positions: Map<string, GraphPoint>;
  }>());
  const switchingView = useRef(false);
  // 表示を開いた後の範囲合わせ（か復元）が終わる時刻。それより前の位置は途中のものなので、保存しない（#7169）。
  const settledAt = useRef(Infinity);
  const overview = useViewportStore((store) => store.transform[2] < 0.5);
  const changeViewMode = (nextMode: OntologyGraphViewMode) => {
    if (nextMode === currentViewMode) return;
    cameras.current.set(currentViewMode, {
      viewport: performance.now() >= settledAt.current ? flow.getViewport() : cameras.current.get(currentViewMode)?.viewport,
      node: selectedNodeId, edge: selectedEdgeId,
      members: selectedMembers, positions: positionOverrides,
    });
    settledAt.current = Infinity;
    switchingView.current = true;
    const saved = cameras.current.get(nextMode);
    setPositionOverrides(saved?.positions ?? new Map());
    if (onRestoreSelection) onRestoreSelection(saved?.node ?? null, saved?.edge ?? null, saved?.members);
    else if (saved?.edge && !saved.node) onSelectEdge?.(saved.edge, saved.members);
    else onSelectNode?.(saved?.node ?? null);
    setInternalViewMode(nextMode);
    onViewModeChange?.(nextMode);
  };

  const externalHighlight =
    (highlightNodeIds?.length ?? 0) > 0 || (highlightEdgeIds?.length ?? 0) > 0;
  const query = normalize(search.trim());

  // view-mode 適用後・詳細フィルタ前のグラフ。検索は非表示の詳細ノードも対象にする。
  const scopedGraph = useMemo<OntologyGraph>(
    () => conceptGraph(ontologyGraphForViewMode(graph, currentViewMode, highlightNodeIds, highlightEdgeIds), currentViewMode === "physical_er" ? "" : conceptKind),
    [graph, currentViewMode, highlightNodeIds, highlightEdgeIds, conceptKind]
  );
  // トグルに出す件数は view-mode 適用後を数える(接地パスで実際に出る列数と一致させる)。
  const detailCount = useMemo(
    () => scopedGraph.nodes.filter((node) => isOntologyDetailNodeKind(node.kind)).length,
    [scopedGraph]
  );
  const searchMatchedNodeIds = useMemo(() => {
    if (!query) return [] as string[];
    return scopedGraph.nodes
      .filter((node) =>
        ontologyNodeSearchValues(node).some((name) => normalize(name).includes(query))
      )
      .map((node) => node.id);
  }, [query, scopedGraph]);

  const disabledKinds = useMemo(() => {
    const kinds = new Set<string>();
    for (const group of LEGEND_GROUPS) {
      if (!disabledLegendGroups.has(group.id)) continue;
      for (const kind of group.kinds) kinds.add(kind);
    }
    return kinds;
  }, [disabledLegendGroups]);

  const filteredGraph = useMemo<OntologyGraph>(() => {
    // 検索一致した詳細ノードは強制表示する(検索が「見えないものに当たって無反応」にならない)
    const forcedDetails = new Set<string>([
      ...(highlightNodeIds ?? []),
      ...searchMatchedNodeIds,
    ]);
    if (selectedNodeId) forcedDetails.add(selectedNodeId);
    const located = scopedGraph.edges.find((item) => item.id === revealEdge?.id);
    if (located) {
      forcedDetails.add(located.source_node_id);
      forcedDetails.add(located.target_node_id);
    }
    const withDetails = ontologyGraphWithDetailVisibility(
      scopedGraph,
      showDetails || detailCount === 0,
      forcedDetails
    );
    // 凡例での絞り込みは、凡例のある物理 ER・接地パスだけ。全体には戻す操作が無い（#7178）。
    if (disabledKinds.size === 0 || currentViewMode === "all") return withDetails;
    const keep = new Set(
      withDetails.nodes.filter((node) => !disabledKinds.has(node.kind)).map((node) => node.id)
    );
    return {
      ...withDetails,
      nodes: withDetails.nodes.filter((node) => keep.has(node.id)),
      edges: withDetails.edges.filter(
        (edge) => keep.has(edge.source_node_id) && keep.has(edge.target_node_id)
      ),
    };
  }, [
    scopedGraph,
    revealEdge,
    highlightNodeIds,
    searchMatchedNodeIds,
    selectedNodeId,
    showDetails,
    detailCount,
    disabledKinds,
    currentViewMode,
  ]);

  // 全体の表示は Cytoscape の探索の画布（OntologyConceptExplorer）が隣接のまとめと展開を持つ（#5922）。
  // 物理 ER と接地の表示は表・接地の対象を隠さない（#5908）。
  const visibleGraph = filteredGraph;
  const explorerPinned = useMemo(() => {
    const keep = new Set(selectedNodeId ? [selectedNodeId] : []);
    const pinnedEdges = new Set([selectedEdgeId, ...(highlightEdgeIds ?? [])]);
    for (const edge of filteredGraph.edges) if (pinnedEdges.has(edge.id)) keep.add(edge.source_node_id).add(edge.target_node_id);
    for (const id of highlightNodeIds ?? []) keep.add(id);
    return keep;
  }, [filteredGraph.edges, highlightNodeIds, highlightEdgeIds, selectedNodeId, selectedEdgeId]);
  const explorerFound = useMemo(() => new Set([
    ...searchMatchedNodeIds,
    ...scopedGraph.edges.filter((edge) => query && normalize(edge.relationship_name_ja).includes(query)).flatMap((edge) => [edge.source_node_id, edge.target_node_id]),
  ]), [scopedGraph.edges, searchMatchedNodeIds, query]);
  const explorer = useRef<GraphExplorerHandle>(null);
  const conceptView = currentViewMode === "all";
  const displayed = visibleGraph.edges.some((edge) => edge.id === selectedEdgeId);
  useEffect(() => {
    if (!conceptView) onEdgeVisibility?.(displayed);
  }, [conceptView, displayed, onEdgeVisibility]);
  // 一覧から明示的に移動したときだけ、種類と凡例による絞り込みを解除する。
  useImperativeHandle(locateControls, () => ({
    reveal() {
      setConceptKind("");
      setDisabledLegendGroups(new Set());
    },
  }), [setConceptKind]);
  const semanticLayout = useMemo(
    () =>
      layoutOntologyGraphSemanticMatrix(visibleGraph, {
        nodeWidth: NODE_WIDTH,
        nodeHeight: NODE_HEIGHT,
      }),
    [visibleGraph]
  );
  // 決定論レイアウトへドラッグ上書きをマージした実効座標(表示中ノードのみ適用)
  const effectivePositions = useMemo(() => {
    if (positionOverrides.size === 0) return semanticLayout.positions;
    const merged = new Map(semanticLayout.positions);
    for (const [nodeId, position] of positionOverrides) {
      if (merged.has(nodeId)) merged.set(nodeId, position);
    }
    return merged;
  }, [semanticLayout.positions, positionOverrides]);
  const statsByObject = useMemo(() => objectNodeStats(graph), [graph]);

  const onNodesChange = useCallback((changeset: NodeChangeset<Node<OntologyNodeData>>) => {
    // React Flow 13 は変更を束（NodeChangeset）で渡す。下の更新は後で実行されるので、先に配列へ写しておく。
    const changes = changeset.toArray();
    setPositionOverrides((current) => applyGraphNodePositionChanges(current, changes));
    setMeasuredById((current) => applyGraphNodeDimensionChanges(current, changes));
  }, []);
  /** ノードと段の見出しを含む範囲。lanes を渡すと、その段の見出しだけを加える。 */
  const boundsWithLaneLabels = useCallback((canvas: HTMLElement, nodes: (string | Node)[], lanes?: ReadonlySet<string | undefined>) => {
    const bounds = flow.getNodesBounds(nodes);
    let left = bounds.x, top = bounds.y;
    let right = bounds.x + bounds.width, bottom = bounds.y + bounds.height;
    // ViewportPortal のラベルは fitView の対象外。実測範囲を graph 座標に戻して加える。
    for (const label of canvas.querySelectorAll<HTMLElement>("[data-ontology-lane-label]")) {
      if (lanes && !lanes.has(label.dataset.ontologyLaneLabel)) continue;
      const rect = label.getBoundingClientRect();
      const start = flow.screenToFlowPosition({ x: rect.left, y: rect.top }, { snapToGrid: false });
      const end = flow.screenToFlowPosition({ x: rect.right, y: rect.bottom }, { snapToGrid: false });
      left = Math.min(left, start.x);
      top = Math.min(top, start.y);
      right = Math.max(right, end.x);
      bottom = Math.max(bottom, end.y);
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  }, [flow]);
  // 範囲合わせの動きの行き先。動きの間だけ持つ。利用者の操作などで止まると、行き先も捨てる。
  const fitting = useRef<Viewport | null>(null);
  const readableFit = useCallback((bounds: GraphRect, duration: number) => {
    const { width, height } = viewportStore.getState();
    if (!width || !height) return;
    const target = graphReadableViewport({ bounds, frame: { width, height } });
    fitting.current = target;
    void flow.setViewport(target, { duration }).then(() => {
      if (fitting.current === target) fitting.current = null;
    });
  }, [flow, viewportStore]);
  const fitAll = useCallback((duration = 0, overview = false) => {
    const canvas = canvasRef.current;
    const visibleNodes = flow.getNodes();
    if (!canvas || visibleNodes.length === 0) return;
    const area = boundsWithLaneLabels(canvas, visibleNodes);
    const frame = canvas.querySelector(".react-flow")?.getBoundingClientRect();
    if (!overview || !frame) {
      readableFit(area, duration);
      return;
    }
    // 明示的な全体表示だけは、読める縮尺よりも図の収まりを優先する。
    // 操作部と凡例が折り返すため、表示した時点の高さから空いている領域を求める。
    const controls = controlsRef.current?.firstElementChild?.getBoundingClientRect();
    const legend = legendRef.current?.firstElementChild?.getBoundingClientRect();
    const minimap = canvas.querySelector(".react-flow__minimap")?.getBoundingClientRect();
    const padding = {
      top: controls ? controls.bottom - frame.top + 12 : 24,
      bottom: Math.max(24, ...[legend, minimap].map((rect) => rect?.height ? frame.bottom - rect.top + 12 : 0)),
      left: 16, right: 16,
    };
    void flow.setViewport(graphReadableViewport({
      bounds: area, frame, padding, minZoom: GRAPH_OVERVIEW_MIN_ZOOM,
    }));
  }, [flow, readableFit, boundsWithLaneLabels]);
  const resetLayout = () => {
    setPositionOverrides(new Map());
    // 上書きクリアの再レンダ後にフィットする(即時だと旧座標でフィットしてしまう)
    window.setTimeout(() => {
      fitAll(prefersReducedMotion() ? 0 : 300);
    }, 80);
  };

  // ホバー中のノード・エッジが消えると（キーボードでの凡例の絞り込みなど）、離れたイベントは届かない。
  // ポインターがほかの要素の上に来たら、ホバーを外す（#7530）。
  useEffect(() => {
    if (!hoveredNodeId && !hoveredEdgeId) return;
    const onPointerOver = (event: PointerEvent) => {
      const item = event.target instanceof Element ? event.target.closest(".react-flow__node, .react-flow__edge") : null;
      const id = item?.getAttribute("data-id");
      if (id !== hoveredNodeId) setHoveredNodeId(null);
      if (id !== hoveredEdgeId) setHoveredEdgeId(null);
    };
    document.addEventListener("pointerover", onPointerOver);
    return () => document.removeEventListener("pointerover", onPointerOver);
  }, [hoveredNodeId, hoveredEdgeId]);

  // ホバー中は隣接ノード・エッジを残して他を減光する(接地/検索の強調中は無効)
  const hoverNeighborIds = useMemo(
    () => graphNeighborIds(hoveredNodeId, visibleGraph.edges.map((edge) => ({ source: edge.source_node_id, target: edge.target_node_id }))),
    [hoveredNodeId, visibleGraph.edges]
  );

  // 強調は 2 チャネルを合成する: 接地ハイライト(枠・塗り)と検索一致(リング)。
  // 以前は接地表示中に検索が無反応だったため、両者を独立チャネルとして常に効かせる。
  const emphasis = useMemo(() => {
    const highlightSet = new Set(highlightNodeIds ?? []);
    const highlightEdgeSet = new Set(highlightEdgeIds ?? []);
    const visibleIds = new Set(visibleGraph.nodes.map((node) => node.id));
    const searchSet = new Set(searchMatchedNodeIds.filter((id) => visibleIds.has(id)));
    const searchEdgeSet = new Set(
      query
        ? visibleGraph.edges
            .filter(
              (edge) =>
                (searchSet.has(edge.source_node_id) && searchSet.has(edge.target_node_id)) ||
                normalize(edge.relationship_name_ja).includes(query)
            )
            .map((edge) => edge.id)
        : []
    );
    return {
      active: externalHighlight || Boolean(query),
      highlightNodes: highlightSet,
      highlightEdges: highlightEdgeSet,
      searchNodes: searchSet,
      searchEdges: searchEdgeSet,
    };
  }, [
    externalHighlight,
    highlightNodeIds,
    highlightEdgeIds,
    query,
    searchMatchedNodeIds,
    visibleGraph,
  ]);
  // ホバー減光は接地・検索の強調が非アクティブのときだけ効かせる第 3 の一時チャネル
  const hoverDimActive = Boolean(hoverNeighborIds) && !emphasis.active;

  // 検索一致のジャンプナビゲーション(レイアウト位置順)
  const orderedSearchMatches = useMemo(() => {
    return searchMatchedNodeIds
      .filter((id) => effectivePositions.has(id))
      .sort((a, b) => {
        const pa = effectivePositions.get(a)!;
        const pb = effectivePositions.get(b)!;
        return pa.y - pb.y || pa.x - pb.x;
      });
  }, [searchMatchedNodeIds, effectivePositions]);
  // 検索語が変わったらジャンプ位置を先頭へ戻す（render 中に同期する）。
  if (useValuesChanged([query])) setSearchCursor(0);
  // 選んで詳細が開くと、画布の幅が変わって移動が途中で止まる。始めたばかりの移動は、新しい幅でやり直す（#7143）。
  const centering = useRef<{ position: { x: number; y: number }; minZoom: number; until: number } | null>(null);
  const centerNode = useCallback((position: { x: number; y: number }, minZoom: number) => {
    centering.current = { position, minZoom, until: performance.now() + 500 };
    void flow.setCenter(position.x + NODE_WIDTH / 2, position.y + NODE_HEIGHT / 2, {
      zoom: Math.max(flow.getZoom(), minZoom),
      duration: prefersReducedMotion() ? 0 : 250,
    });
  }, [flow]);
  const jumpToSearchMatch = (direction: 1 | -1) => {
    if (orderedSearchMatches.length === 0) return;
    const next =
      (searchCursor + direction + orderedSearchMatches.length) % orderedSearchMatches.length;
    setSearchCursor(next);
    const nodeId = orderedSearchMatches[next];
    const position = effectivePositions.get(nodeId);
    if (!position) return;
    (onSearchNode ?? onSelectNode)?.(nodeId);
    if (conceptView) {
      explorer.current?.focusNode(nodeId, { notify: !onSearchNode });
      return;
    }
    centerNode(position, 0.9);
  };

  const highlightSignature = useMemo(
    () => [...(highlightNodeIds ?? [])].sort().join("|"),
    [highlightNodeIds]
  );
  const layoutPositionsRef = useRef(effectivePositions);
  const highlightNodeIdsRef = useRef(highlightNodeIds);
  const laneByNodeIdRef = useRef(semanticLayout.laneByNodeId);
  // 最新の配置とハイライトを commit 時に入れる（render 中に ref を書かない）。
  useLayoutEffect(() => {
    layoutPositionsRef.current = effectivePositions;
    highlightNodeIdsRef.current = highlightNodeIds;
    laneByNodeIdRef.current = semanticLayout.laneByNodeId;
  });
  useEffect(() => {
    if (!canvasVisible) return;
    // React Flow が新しいノード集合を測り終えるのを待ってからフィットする
    const timer = window.setTimeout(() => {
      const saved = switchingView.current ? cameras.current.get(currentViewMode)?.viewport : undefined;
      switchingView.current = false;
      const duration = saved || prefersReducedMotion() ? 0 : 300;
      settledAt.current = performance.now() + duration;
      if (saved) {
        void flow.setViewport(saved);
        return;
      }
      const highlightTargets = (currentViewMode === "grounding" ? highlightNodeIdsRef.current ?? [] : []).filter((id) =>
        layoutPositionsRef.current.has(id)
      );
      const canvas = canvasRef.current;
      if (canvas && highlightTargets.length > 0) {
        // 段の見出しも、読める縮尺で横に収まるときは含める。収まらない幅では、強調したノードを優先する（#7163）。
        const area = boundsWithLaneLabels(canvas, highlightTargets, new Set(highlightTargets.map((id) => laneByNodeIdRef.current.get(id))));
        const fits = area.width * GRAPH_READABLE_MIN_ZOOM <= canvas.clientWidth - 48;
        readableFit(fits ? area : flow.getNodesBounds(highlightTargets), duration);
      } else {
        fitAll(duration);
      }
    }, 80);
    return () => window.clearTimeout(timer);
  }, [currentViewMode, stateKey, highlightSignature, flow, canvasVisible, fitAll, readableFit, boundsWithLaneLabels]);

  // インスペクタ等の外部選択で対象が画面外のときだけ、そのノードへセンタリングする
  // (fitView での全体リセットはしない。ズームは現状維持ベース)。
  useEffect(() => {
    if (!selectedNodeId || !canvasVisible || switchingView.current) return;
    const position = layoutPositionsRef.current.get(selectedNodeId);
    const container = canvasRef.current;
    if (!position || !container) return;
    const { x, y, zoom } = flow.getViewport();
    const centerX = (position.x + NODE_WIDTH / 2) * zoom + x;
    const centerY = (position.y + NODE_HEIGHT / 2) * zoom + y;
    const rect = container.getBoundingClientRect();
    const margin = 24;
    const visible =
      centerX >= margin &&
      centerX <= rect.width - margin &&
      centerY >= margin &&
      centerY <= rect.height - margin;
    if (visible) return;
    centerNode(position, 0.8);
  }, [selectedNodeId, flow, canvasVisible, centerNode]);
  const selectedNodeIdRef = useRef(selectedNodeId);
  useLayoutEffect(() => {
    selectedNodeIdRef.current = selectedNodeId;
  });

  useEffect(() => {
    if (!canvasElement) return;
    const measure = () => {
      const { left, top, width, height } = canvasElement.getBoundingClientRect();
      const workspace = canvasElement.closest(".pr-graph-workspace")?.getBoundingClientRect();
      return { left: left - (workspace?.left ?? 0), top: top - (workspace?.top ?? 0), width, height, workspace: workspace?.width };
    };
    let previous: ReturnType<typeof measure> | undefined;
    const observer = new ResizeObserver(() => {
      const size = measure();
      if (previous?.width && previous.height && size.width && size.height) {
        // 範囲合わせの途中なら行き先から直す。途中の位置から直すと、動きが止まり、ノードが操作の列の下に残る（#7315）。
        const view = fitting.current ?? flow.getViewport();
        if (size.workspace && size.workspace === previous.workspace && size.width !== previous.width) {
          const moving = centering.current;
          if (moving && performance.now() < moving.until) {
            centerNode(moving.position, moving.minZoom);
          } else {
            // 詳細の開閉では、ノードを画面の上で動かさない（RAG の図と同じ。#7142・#7143）。
            // 見えていた選択中のノードが詳細に隠れるときだけ、はみ出した分を横に動かす（倍率は変えない）。
            const x = view.x + previous.left - size.left;
            const chosen = selectedNodeIdRef.current ? layoutPositionsRef.current.get(selectedNodeIdRef.current) : undefined;
            const left = chosen ? chosen.x * view.zoom + x : 0;
            const right = left + NODE_WIDTH * view.zoom;
            const top = chosen ? chosen.y * view.zoom + view.y : 0;
            const seen = left < previous.width && top < previous.height && top + NODE_HEIGHT * view.zoom > 0;
            const covered = chosen && seen && right > size.width - 16 && NODE_WIDTH * view.zoom <= size.width - 32;
            void flow.setViewport({ ...view, x: x - (covered && size.width < previous.width ? right - size.width + 16 : 0), y: view.y + previous.top - size.top });
          }
        } else {
          void flow.setViewport({ ...view, x: view.x + (size.width - previous.width) / 2, y: view.y + (size.height - previous.height) / 2 });
        }
      }
      previous = size;
      setCanvasVisible(size.width > 0 && size.height > 0);
    });
    observer.observe(canvasElement);
    return () => observer.disconnect();
  }, [canvasElement, flow, centerNode]);

  // スクリーンリーダー向けの選択通知文(aria-live)。選択解除時は空にする
  const selectedNodeAnnouncement = useMemo(() => {
    if (!selectedNodeId) return "";
    const node = graph.nodes.find((item) => item.id === selectedNodeId);
    if (!node) return "";
    return t("nl2sql.ontology.graphSelectionAnnouncement", {
      label: ontologyNodeDisplay(node, { highlighted: false }).ariaLabel,
    });
  }, [selectedNodeId, graph.nodes]);

  const presentLegendGroupIds = useMemo(() => {
    const present = new Set<string>();
    for (const node of scopedGraph.nodes) {
      for (const group of LEGEND_GROUPS) {
        if (group.kinds.includes(node.kind)) present.add(group.id);
      }
    }
    return present;
  }, [scopedGraph.nodes]);
  const toggleLegendGroup = (groupId: string) => {
    setDisabledLegendGroups((current) => {
      const next = new Set(current);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  const nodes = useMemo<Node<OntologyNodeData>[]>(
    () =>
      visibleGraph.nodes.map((node) => {
        const highlighted = emphasis.highlightNodes.has(node.id);
        const searchMatched = emphasis.searchNodes.has(node.id);
        const hoverDimmed = hoverDimActive && !hoverNeighborIds!.has(node.id);
        const measured = measuredById.get(node.id);
        return {
          id: node.id,
          type: "ontology",
          initialWidth: NODE_WIDTH,
          initialHeight: NODE_HEIGHT,
          position: effectivePositions.get(node.id) ?? { x: 0, y: 0 },
          // 実測サイズを返して handleBounds を保持させる(無いと再生成のたびにエッジが点滅)
          ...(measured ? { measured } : {}),
          data: {
            node,
            point: currentViewMode === "all" && !conceptKind,
            highlighted,
            searchMatched,
            dimmed: (emphasis.active && !highlighted && !searchMatched) || hoverDimmed,
            stats: statsByObject.get(ontologyGraphObjectClusterKey(node) ?? ""),
          },
          ariaLabel: ontologyNodeDisplay(node, { highlighted }).ariaLabel,
          selected: node.id === selectedNodeId,
          style: { width: NODE_WIDTH, minHeight: NODE_HEIGHT, padding: 0, border: "none" },
        };
      }),
    [
      visibleGraph.nodes,
      currentViewMode,
      conceptKind,
      effectivePositions,
      selectedNodeId,
      emphasis,
      statsByObject,
      hoverDimActive,
      hoverNeighborIds,
      measuredById,
    ]
  );

  const edges = useMemo<OntologyFlowEdge[]>(() => {
    const kindById = new Map(visibleGraph.nodes.map((node) => [node.id, node.kind]));
    // 第 1 パス: 実効座標からハンドル方向を決める。schema 絡み・包含・同一レーン別行は
    // 縦優先にし、同じ行のノードを真横に貫通する bezier を出さない。
    const bundles = directedGraphBundles(visibleGraph.edges, (e) => [e.source_node_id, e.target_node_id]);
    const input = overview ? [...bundles.values()].map((members) => {
      return members.find((e) => e.id === selectedEdgeId) ?? members.find((e) => emphasis.highlightEdges.has(e.id)) ?? members[0];
    }) : visibleGraph.edges;
    const prepared = input.map((edge) => {
      const sourcePosition = effectivePositions.get(edge.source_node_id);
      const targetPosition = effectivePositions.get(edge.target_node_id);
      let handles: GraphEdgeHandleSelection | null = null;
      if (sourcePosition && targetPosition) {
        const sameLane =
          semanticLayout.laneByNodeId.get(edge.source_node_id) ===
          semanticLayout.laneByNodeId.get(edge.target_node_id);
        const preferVertical =
          kindById.get(edge.source_node_id) === "schema" ||
          kindById.get(edge.target_node_id) === "schema" ||
          isOntologyContainmentEdge(edge) ||
          (sameLane && Math.abs(targetPosition.y - sourcePosition.y) >= NODE_HEIGHT);
        handles = selectGraphEdgeHandles(sourcePosition, targetPosition, { preferVertical });
      }
      return { edge, targetPosition, handles };
    });

    // 縦エッジは source ごとに水平セグメント高さ(stepPosition)を扇状に散らし、
    // schema→表のような 1:N の線・ラベルが同じ高さで重ならないようにする
    const verticalBySource = new Map<string, typeof prepared>();
    for (const item of prepared) {
      if (item.handles?.orientation !== "vertical") continue;
      const group = verticalBySource.get(item.edge.source_node_id) ?? [];
      group.push(item);
      verticalBySource.set(item.edge.source_node_id, group);
    }
    const fanStepByEdgeId = new Map<string, number>();
    for (const group of verticalBySource.values()) {
      const sorted = [...group].sort(
        (a, b) =>
          (a.targetPosition?.x ?? 0) - (b.targetPosition?.x ?? 0) ||
          a.edge.id.localeCompare(b.edge.id, "en-US")
      );
      sorted.forEach((item, index) => {
        fanStepByEdgeId.set(
          item.edge.id,
          sorted.length === 1 ? 0.5 : 0.3 + (0.4 * index) / (sorted.length - 1)
        );
      });
    }

    // 同一ノードペア間の並行エッジ(向き無視)を数え、経路とラベルの完全重なりを防ぐ
    const pairKeyOf = (edge: OntologyGraph["edges"][number]) =>
      [edge.source_node_id, edge.target_node_id].sort().join("::");
    const pairCounts = new Map<string, number>();
    for (const item of prepared) {
      const key = pairKeyOf(item.edge);
      pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    }
    const pairSeen = new Map<string, number>();

    return prepared.map(({ edge, handles }) => {
      const selected = edge.id === selectedEdgeId;
      const members = bundles.get(JSON.stringify([edge.source_node_id, edge.target_node_id]))!;
      const reverse = edge.source_node_id !== edge.target_node_id && bundles.has(JSON.stringify([edge.target_node_id, edge.source_node_id]));
      const bundleCount = overview && (members.length > 1 || reverse) ? members.length : 0;
      const drawn = bundleCount ? members : [edge];
      const grounded = drawn.some((item) => emphasis.highlightEdges.has(item.id));
      const highlighted = grounded || drawn.some((item) => emphasis.searchEdges.has(item.id));
      const showFullLabel = highlighted || selected || edge.id === hoveredEdgeId;
      // ER 図流: join を持つ関係は hover を待たずカーディナリティを常時表示する
      const persistentLabel = isOntologyJoinEdge(edge)
        ? cardinalityShortLabel(edge.cardinality)
        : "";
      // 横に並ぶ表の間は余白が狭い。接地・選択時も短い多重度か Join を置き、全文は読み上げと詳細に残す。
      const relationLabel = !overview && handles?.orientation === "horizontal" && isOntologyJoinEdge(edge)
        ? persistentLabel || t("nl2sql.interpretation.graphMatchedJoins")
        : edge.relationship_name_ja;
      const bundleLabel = bundleCount ? t("nl2sql.ontology.graphBundle", { count: bundleCount }) : "";
      const caption = bundleLabel || (showFullLabel ? relationLabel : persistentLabel);
      const fullName = bundleLabel || edge.relationship_name_ja;
      const accessibleName = caption && caption !== fullName ? `${caption} · ${fullName}` : fullName;
      const mappingEdge = isOntologyMappingEdge(edge);
      const pairKey = pairKeyOf(edge);
      const parallelCount = pairCounts.get(pairKey) ?? 1;
      const parallelIndex = pairSeen.get(pairKey) ?? 0;
      pairSeen.set(pairKey, parallelIndex + 1);
      const centeredParallel = parallelIndex - (parallelCount - 1) / 2;

      let edgeType: string | undefined;
      let pathOptions: OntologyFlowEdge["pathOptions"];
      let edgeData: OntologyFlowEdge["data"];
      if (overview && reverse && edge.source_node_id !== edge.target_node_id) {
        edgeType = "ontologyParallel";
        edgeData = { parallelOffset: 34 };
      } else if (handles?.orientation === "vertical") {
        // レーン間・schema→表(縦)は直角の smoothstep で ER 図らしく描く
        edgeType = "smoothstep";
        const fanStep = fanStepByEdgeId.get(edge.id) ?? 0.5;
        pathOptions = {
          borderRadius: 8,
          offset: 12 + 8 * parallelIndex,
          stepPosition: Math.min(
            0.85,
            Math.max(0.15, fanStep + (parallelCount > 1 ? centeredParallel * 0.16 : 0))
          ),
        };
      } else if (handles && parallelCount > 1) {
        // 同 y の並行エッジは直線に潰れるため、法線オフセット付きの弧で分離する
        edgeType = "ontologyParallel";
        const direction = edge.source_node_id < edge.target_node_id ? 1 : -1;
        edgeData = { parallelOffset: direction * centeredParallel * 20 };
      }
      const hoverDimmed =
        hoverDimActive &&
        edge.source_node_id !== hoveredNodeId &&
        edge.target_node_id !== hoveredNodeId;
      const statusEdge = graphStatusEdge(drawn, edge);
      const notice = graphValidationMark(statusEdge.validation_status);
      return {
        id: edge.id,
        source: edge.source_node_id,
        target: edge.target_node_id,
        ...(handles
          ? { sourceHandle: handles.sourceHandle, targetHandle: handles.targetHandle }
          : {}),
        ...(edgeType ? { type: edgeType } : {}),
        ...(pathOptions ? { pathOptions } : {}),
        ...(edgeData ? { data: edgeData } : {}),
        // 選択は画面の状態で持つ（`elementsSelectable={false}`）。ノードと同じく React Flow へ伝え、選んだ線の印
        // （`.selected`）で、総覧でもその線のラベルを出す（#6081）。
        selected,
        members: bundleCount ? members.map((item) => item.id) : undefined,
        className: bundleCount ? "graph-edge-count" : undefined,
        label: [notice, caption].filter(Boolean).join(" · ") || undefined,
        ariaLabel: `${notice ? notice + " · " : ""}${accessibleName}${
          grounded ? t("nl2sql.ontology.edgeGroundedSuffix") : ""
        }`,
        markerEnd: GRAPH_EDGE_MARKER,
        // hover/選択中のエッジラベルは他エッジより前面に出す
        ...(showFullLabel ? { zIndex: 1000 } : {}),
        style: graphEdgeStyle({
          stroke: edgeStroke(statusEdge),
          emphasized: highlighted || selected,
          width: statusEdge.validation_status === "blocked" ? 2 : mappingEdge ? 1 : 1.25,
          // 「対応」(maps_to)は点線で FK join の実線と区別。proposed の点線は従来どおり優先
          dash: edge.review_status === "proposed" ? "5 4" : mappingEdge ? "4 3" : undefined,
          opacity: emphasis.active && !highlighted ? 0.3 : hoverDimmed ? 0.35 : 1,
        }),
        ...GRAPH_EDGE_LABEL_PROPS,
      };
    });
  }, [
    visibleGraph,
    emphasis,
    hoveredEdgeId,
    overview,
    selectedEdgeId,
    effectivePositions,
    semanticLayout.laneByNodeId,
    hoverDimActive,
    hoveredNodeId,
  ]);

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-action">
      {/* ツールバーはキャンバス外(上部)に置き、フィット時にノードと重ならないようにする。
          高さはツールバーの全部品を lg（40px、タッチ端末は 44px）にそろえる（画面幅ではなく入力方式で決める。#613）。 */}
      <div className="pr-graph-tools flex flex-wrap items-end gap-action" data-testid="ontology-graph-toolbar">
        <label className="grid min-w-0 gap-text text-xs text-fg-muted max-sm:w-full sm:max-w-[var(--field-width-md)] sm:flex-[1_1_var(--field-width-sm)]">{t("markdownOntology.kindFilter")}
          {/* eslint-disable-next-line design-system/restricted-syntax -- #631: グラフに無い種類を選べない選択肢（<option disabled>）で示すため、SelectField で表せない */}
          <select aria-label={t("markdownOntology.kindFilter")} className={fieldControlClassName({ size: "lg", width: "md", className: "min-w-0" })} value={conceptKind} onChange={e=>setConceptKind(e.target.value)}>
            <option value="">{t("markdownOntology.allConcepts")}</option>
            {conceptKinds.map(kind=>{const exists=conceptGraphHas(graph, kind); return <option key={kind} value={kind} disabled={!exists}>{kind === "joins" ? ontologyRelationshipKindLabel(kind) : ontologyNodeKindLabel(kind)}{exists?"":` · ${t("markdownOntology.noConcept")}`}</option>;})}
          </select>
        </label>
        {/* 同じグラフの別の見方の切り替えは共有の Tabs（RAG の Wiki の「関係図 / 一覧」と同じ部品。#5949）。 */}
        <Tabs
          idPrefix={viewTabsId}
          ariaLabel={t("nl2sql.ontology.graphMode.label")}
          value={currentViewMode}
          onChange={(id) => changeViewMode(id as OntologyGraphViewMode)}
          items={GRAPH_VIEW_MODES.map(({ id, labelKey, icon }) => ({ id, label: t(labelKey), icon }))}
          className="min-w-0 max-w-full"
        />
        <GraphSearchNavigation
          labels={{ search: t("nl2sql.ontology.graphSearch"), clear: t("common.clearSearch"), previous: t("nl2sql.ontology.graphSearchPrev"), next: t("nl2sql.ontology.graphSearchNext"), noMatch: t("nl2sql.ontology.graphSearchNoMatch"), scope: t("nl2sql.ontology.graphSearchScope") }}
          value={search} onChange={setSearch} count={orderedSearchMatches.length} cursor={searchCursor}
          onPrevious={() => jumpToSearchMatch(-1)} onNext={() => jumpToSearchMatch(1)} scopeHintHidden testId="ontology-graph-search"
        />
        {detailCount > 0 ? (
          <label
            className="flex h-[var(--control-height-lg)] min-w-0 max-w-full cursor-pointer items-center gap-action rounded-md border border-border bg-surface px-frame text-xs text-fg shadow-sm transition-colors focus-within:border-focus-ring"
            data-testid="ontology-graph-details-toggle-field"
          >
            <input
              type="checkbox"
              className="h-4 w-4 accent-accent-emphasis"
              checked={showDetails}
              onChange={(event) => setShowDetails(event.currentTarget.checked)}
              data-testid="ontology-graph-details-toggle"
            />
            <span>{t("nl2sql.ontology.graphShowDetails", { count: detailCount })}</span>
          </label>
        ) : null}
      </div>
      {/* 検索に当たった関係はツールバーの外の行に出し、10 件を超えたら畳む（ツールバーを伸ばさない。#4636）。 */}
      {query ? (
        <RelationshipMatches
          edges={scopedGraph.edges.filter(e=>[e.relationship_name_ja,e.description_ja,String(e.metadata?.api_name ?? "")].some(value=>normalize(value ?? "").includes(query)))}
          onSelect={(id) => onSelectEdge?.(id)}
        />
      ) : null}
      <p className="text-xs text-fg-muted">{t("nl2sql.ontology.graphSearchScope")}</p>
      <TabPanel gap="none" id={currentViewMode} value={currentViewMode} idPrefix={viewTabsId}>
      {conceptView ? (
        <div data-testid="ontology-graph-canvas" data-graph-view="explorer">
          <OntologyConceptExplorer
            ref={explorer}
            onEdgeVisibility={onEdgeVisibility}
            revealEdge={revealEdge}
            graph={visibleGraph}
            matched={new Set([...emphasis.searchNodes, ...emphasis.highlightNodes])}
            pinned={explorerPinned}
            found={explorerFound}
            selectedNodeId={selectedNodeId}
            selectedEdgeId={selectedEdgeId}
            onSelectNode={onSelectNode}
            onSelectEdge={onSelectEdge}
            layoutKey={stateKey + ":" + conceptKind}
          />
        </div>
      ) : (
      <GraphCanvasFrame ref={attachCanvas} data-testid="ontology-graph-canvas">
      {canvasVisible && <GraphCanvas
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        // 初期の範囲合わせは下の effect（fitAll。読める縮尺）が行う。
        fitView={false}
        overview={currentViewMode !== "physical_er"}
        // 初期レイアウトは決定論(semantic matrix)。ドラッグ差分だけを positionOverrides に
        // 反映する controlled flow(内部選択は無効のまま。選択は onNodeClick + selected prop)。
        nodesDraggable
        onNodesChange={onNodesChange}
        // 既定 1px だと微小な手ぶれがドラッグ扱いになりクリック選択が不発になる
        nodeDragThreshold={4}
        nodesConnectable={false}
        elementsSelectable={false}
        nodesFocusable
        edgesFocusable
        onlyRenderVisibleElements={visibleGraph.nodes.length > 150}
        onSelectNode={(id) => onSelectNode?.(id)}
        onNodeMouseEnter={(_event, node) => setHoveredNodeId(node.id)}
        onNodeMouseLeave={() => setHoveredNodeId(null)}
        onSelectEdge={(id) => onSelectEdge?.(id, edges.find((item) => item.id === id)?.members)}
        onEdgeMouseEnter={(_event, edge) => setHoveredEdgeId(edge.id)}
        onEdgeMouseLeave={() => setHoveredEdgeId(null)}
        miniMap={visibleGraph.nodes.length > 12 ? {
          "aria-label": t("nl2sql.ontology.graphMinimap"),
          nodeColor: (node) => {
            const data = node.data as OntologyNodeData | undefined;
            return data?.node ? nodeFill(data.node) : cssVar("--color-graph-line");
          },
        } : false}
      >
        <LaneOverlays lanes={semanticLayout.lanes} />
        <div ref={controlsRef} className="contents">
          <GraphCanvasControls
            key={currentViewMode}
            selectedId={selectedNodeId && effectivePositions.has(selectedNodeId) ? selectedNodeId : null}
            selectedEdgeId={edges.some((item) => item.id === selectedEdgeId) ? selectedEdgeId : undefined}
            labels={{
              zoomIn: t("nl2sql.ontology.graphZoomIn"), zoomOut: t("nl2sql.ontology.graphZoomOut"),
              fit: t("nl2sql.ontology.graphFit"), reset: t("nl2sql.ontology.graphResetLayout"),
              focus: t("nl2sql.ontology.graphFocusSelection"), previous: t("nl2sql.ontology.graphPreviousView"),
            }}
            onFit={() => fitAll(0, true)} onReset={resetLayout}
            resetDisabled={positionOverrides.size === 0} resetTestId="ontology-graph-reset-layout"
          />
        </div>
      </GraphCanvas>}
      <div ref={legendRef} className="contents">
        <OntologyGraphLegend
          presentGroupIds={presentLegendGroupIds}
          disabledGroupIds={disabledLegendGroups}
          onToggleGroup={toggleLegendGroup}
        />
      </div>
      </GraphCanvasFrame>
      )}
      </TabPanel>
      {/* スクリーンリーダー向け: 選択されたノードを読み上げる(視覚は selected 枠で表現済み) */}
      <span
        className="sr-only"
        aria-live="polite"
        data-testid="ontology-graph-selection-announcement"
      >
        {selectedNodeAnnouncement}
      </span>
    </div>
  );
}

export default function OntologyGraphCanvas(props: OntologyGraphCanvasProps) {
  return (
    <GraphCanvasProvider key={JSON.stringify([props.workspaceKey, props.graph.revision?.id ?? props.graph.revision_id])}>
      <OntologyFlow {...props} />
    </GraphCanvasProvider>
  );
}

/** 検索に当たった関係のボタンの並び。`COLLAPSED_LIST_LIMIT` 件を超えたら畳む（#4636）。 */
function RelationshipMatches<T extends { id: string; relationship_name_ja?: string | null }>({
  edges,
  onSelect,
}: {
  edges: T[];
  onSelect: (id: string) => void;
}) {
  const collapsed = useCollapsedList(edges);
  const listId = useId();
  if (edges.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-action" data-testid="ontology-graph-relationship-matches">
      <ul id={listId} className="contents" aria-label={t("nl2sql.ontology.graphRelationshipMatches")}>
        {collapsed.visible.map(({ item: edge }) => (
          <li key={edge.id} className="contents">
            <Button type="button" size="sm" variant="secondary" onClick={() => onSelect(edge.id)}>
              {edge.relationship_name_ja}
            </Button>
          </li>
        ))}
      </ul>
      <CollapsedListToggle state={collapsed} controls={listId} labels={collapsedListLabels()} testId="ontology-graph-relationship-matches-toggle" />
    </div>
  );
}
