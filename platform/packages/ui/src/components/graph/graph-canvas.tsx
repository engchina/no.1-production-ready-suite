import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type CSSProperties, type ComponentProps, type ReactNode, type Ref } from "react";
import { ChevronLeft, ChevronRight, Focus, Undo2, Maximize2, Minus, Plus, RotateCcw, type LucideIcon } from "lucide-react";
import {
  Background,
  BaseEdge,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  useReactFlowStoreApi,
  useUpdateNodeInternals,
  type Viewport,
  type Edge,
  type EdgeProps,
  type MiniMapProps,
  type Node,
  type ReactFlowProps,
} from "@xyflow/react";

import { cn } from "../../lib/utils";
import { isImeComposing } from "../../lib/keyboard";
import { graphParallelEdgeGeometry } from "../../lib/graph-edges";
import { arrangeOverviewLabels } from "../../lib/graph-overview-labels";
import { GRAPH_CANVAS_JA } from "../../lib/graph-labels";
import { GRAPH_OVERVIEW_MIN_ZOOM, graphPanOffset, graphReadableViewport, type GraphRect, type GraphViewportPadding } from "../../lib/graph-viewport";
import { Button } from "../ui/button";
import { SearchField } from "../ui/search-field";
import { StatusBadge } from "../data/status-badge";
import { GraphPanButtons, type GraphPanLabels } from "./graph-pan-buttons";

export { ReactFlowProvider as GraphCanvasProvider };

/**
 * 小地図の大きさ（10rem × 6.5rem。ルート 14px）。React Flow は `style` の幅・高さで viewBox を割り算するので、
 * 数値で渡す（"10rem" のような文字列では viewBox が NaN になり、ノードの無い四角になる。#4078）。
 */
const GRAPH_MINIMAP_SIZE = { width: 140, height: 91 } as const;

export function GraphCanvasFrame({
  compact = false,
  className,
  ...props
}: ComponentProps<"div"> & { compact?: boolean }) {
  // 画布の中の指の操作は図の移動になるので、狭い画面では画布の外を指で送れる高さに抑える。
  return <div {...props} className={cn("pr-graph-surface relative min-h-80 overflow-hidden rounded-md border border-border bg-surface-sunken", compact ? "h-[26rem]" : "h-[56rem] max-sm:h-[65dvh]", className)} />;
}

/** 縮尺による描画の変更を画布で一度だけ購読する。pan ではノードを再描画しない。 */
function OverviewScale() {
  const marker = useRef<HTMLSpanElement>(null);
  // React Flow 13 は store を分けている（縮尺と画布の大きさは viewport、ノードは nodes）。
  const { viewportStore, nodesStore, edgesStore } = useReactFlowStoreApi();
  const updateNodes = useUpdateNodeInternals();
  useEffect(() => {
    const canvas = marker.current?.closest<HTMLElement>(".react-flow");
    if (!canvas) return;
    let pending = 0;
    let measure = 0;
    function scheduleLabels() {
      if (pending || !canvas?.hasAttribute("data-graph-overview")) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        if (canvas.hasAttribute("data-graph-overview")) arrangeOverviewLabels(canvas, { nodeLookup: nodesStore.getState().nodeLookup, transform: viewportStore.getState().transform });
      });
    }
    const update = () => {
      const zoom = viewportStore.getState().transform[2];
      if (zoom <= 0) return;
      const overview = zoom < 0.5;
      if (overview) canvas.style.setProperty("--graph-inverse-zoom", String(1 / zoom));
      if (canvas.hasAttribute("data-graph-overview") !== overview) {
        canvas.toggleAttribute("data-graph-overview", overview);
        // ズームの通知中に store を再更新すると、同じ倍率を購読する欄へ旧値が届く。
        cancelAnimationFrame(measure);
        measure = requestAnimationFrame(() => updateNodes(Array.from(nodesStore.getState().nodeLookup.keys())));
      }
      scheduleLabels();
    };
    update();
    // 縮尺が変わったら総覧の切り替えと名称の配置、ノード・線が変わったら名称の配置だけをやり直す。
    const unsubscribeViewport = viewportStore.subscribe((state, previous) => {
      if (state.transform !== previous.transform) update();
    });
    const unsubscribeNodes = nodesStore.subscribe((state, previous) => {
      if (state.nodes !== previous.nodes) scheduleLabels();
    });
    // 線の選択が変わると、出す件数のラベルが変わる（選んだ線のラベルを優先する。#6081）。
    const unsubscribeEdges = edgesStore.subscribe((state, previous) => {
      if (state.edges !== previous.edges) scheduleLabels();
    });
    const content = new MutationObserver(scheduleLabels);
    // 線のラベルは、文字の大きさを測った後に属性（位置の `transform`・`visibility`）だけが変わる（#6081）。
    content.observe(canvas, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-selected", "transform", "visibility"] });
    const size = new ResizeObserver(scheduleLabels);
    size.observe(canvas);
    return () => {
      unsubscribeViewport();
      unsubscribeNodes();
      unsubscribeEdges();
      content.disconnect();
      size.disconnect();
      cancelAnimationFrame(pending);
      cancelAnimationFrame(measure);
      canvas.removeAttribute("data-graph-overview");
      canvas.style.removeProperty("--graph-inverse-zoom");
      updateNodes(Array.from(nodesStore.getState().nodeLookup.keys()));
    };
  }, [viewportStore, nodesStore, edgesStore, updateNodes]);
  return <span hidden ref={marker} />;
}

export interface GraphReadableFitOptions {
  /** 合わせるノード（省略時は表示中のすべて）。 */
  nodes?: readonly string[];
  /** ノードの外の範囲（画布に重ねた見出しなど）を含めるときに直接渡す。 */
  bounds?: GraphRect;
  padding?: GraphViewportPadding;
  maxZoom?: number;
  align?: { x?: "start" | "end"; y?: "start" | "end" };
  duration?: number;
}

/**
 * 範囲を画布に合わせる。縮尺は読める下限（`GRAPH_READABLE_MIN_ZOOM`）より小さくせず、
 * 収まらない分は端をそろえて図を動かして見る（#5520・#5908）。合わせられたら true。
 */
export function useGraphReadableFit() {
  const flow = useReactFlow();
  const { viewportStore } = useReactFlowStoreApi();
  return useCallback((options: GraphReadableFitOptions = {}) => {
    const { width, height } = viewportStore.getState();
    if (!width || !height) return false;
    const ids = options.nodes ? options.nodes.filter((id) => flow.getNode(id)) : flow.getNodes().map((node) => node.id);
    const bounds = options.bounds ?? (ids.length ? flow.getNodesBounds([...ids]) : null);
    if (!bounds || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) return false;
    void flow.setViewport(graphReadableViewport({
      bounds, frame: { width, height }, padding: options.padding ?? 24, maxZoom: options.maxZoom ?? 1, align: options.align,
    }), { duration: options.duration ?? 0 });
    return true;
  }, [flow, viewportStore]);
}

/** 最初にノードを測り終えたときに一度だけ、読める縮尺で範囲を合わせる。 */
function ReadableInitialFit() {
  const initialized = useNodesInitialized();
  const fit = useGraphReadableFit();
  const done = useRef(false);
  useEffect(() => {
    if (initialized && !done.current) done.current = fit();
  }, [initialized, fit]);
  return null;
}

export function GraphCanvas<NodeType extends Node = Node, EdgeType extends Edge = Edge>({
  children,
  miniMap,
  overview,
  proOptions,
  ariaLabelConfig,
  onSelectNode,
  onSelectEdge,
  fitView = true,
  ...props
}: Omit<ReactFlowProps<NodeType, EdgeType>, "fitViewOptions"> & {
  overview?: boolean;
  miniMap?: MiniMapProps<NodeType> | false;
  onSelectNode?: (id: string) => void;
  onSelectEdge?: (id: string) => void;
}) {
  return (
    <ReactFlow<NodeType, EdgeType>
      // 手で縮める下限は総覧の値。範囲を合わせる表示は ReadableInitialFit・useGraphReadableFit が読める下限を守る（#5908）。
      minZoom={GRAPH_OVERVIEW_MIN_ZOOM}
      maxZoom={1.8}
      nodeDragThreshold={4}
      nodesConnectable={false}
      nodesFocusable
      edgesFocusable
      // 選んだ辺を手前へ持ち上げない（React Flow 13 で既定が true になった。重なりの順を 12 までと同じに保つ。#6075）。
      elevateEdgesOnSelect={false}
      {...props}
      fitView={false}
      proOptions={{ ...proOptions, hideAttribution: true }}
      ariaLabelConfig={{ ...GRAPH_CANVAS_JA, ...ariaLabelConfig }}
      onNodeClick={(event, node) => { onSelectNode?.(node.id); props.onNodeClick?.(event, node); }}
      onEdgeClick={(event, edge) => { onSelectEdge?.(edge.id); props.onEdgeClick?.(event, edge); }}
      onKeyDownCapture={(event) => {
        props.onKeyDownCapture?.(event);
        if (event.defaultPrevented || isImeComposing(event) || (event.key !== "Enter" && event.key !== " ")) return;
        const target = event.target;
        if (!(target instanceof Element) || target.closest("input, button, textarea, select, a")) return;
        const item = target.closest(".react-flow__node, .react-flow__edge");
        const id = item?.getAttribute("data-id");
        const select = item?.classList.contains("react-flow__node") ? onSelectNode : onSelectEdge;
        if (id && select) { event.preventDefault(); event.stopPropagation(); select(id); }
      }}
    >
      {fitView && <ReadableInitialFit />}
      {overview && <OverviewScale />}
      <Background gap={20} size={1} />
      {miniMap ? <MiniMap<NodeType>
        pannable zoomable position="bottom-right"
        bgColor="var(--color-surface)"
        maskColor="color-mix(in srgb, var(--color-border) 45%, transparent)"
        nodeStrokeColor="var(--color-border-control)"
        {...miniMap}
        className={cn("hidden sm:block", miniMap.className)}
        style={{ ...miniMap.style, ...GRAPH_MINIMAP_SIZE }}
        ariaLabel={miniMap.ariaLabel ?? miniMap["aria-label"] ?? GRAPH_CANVAS_JA["minimap.ariaLabel"]}
      /> : null}
      {children}
    </ReactFlow>
  );
}

export interface GraphControlsLabels {
  zoomIn: string;
  zoomOut: string;
  fit: string;
  reset: string;
  /** 選択を中心に表示（`selectedId` を渡すときに出す）。 */
  focus?: string;
  /** 前の表示に戻る（視点の履歴。`selectedId` を渡すときに出す）。 */
  previous?: string;
  /** 表示の範囲を動かすボタン（ドラッグの代わり。#6303）。既定は共有の日本語。 */
  pan?: Partial<GraphPanLabels>;
}

export function GraphCanvasControls({
  labels,
  onFit,
  onReset,
  resetDisabled = false,
  resetTestId,
  selectedId,
  selectedEdgeId,
  placement = "top",
  controlsRef,
}: {
  placement?: "top" | "bottom";
  controlsRef?: Ref<{ focusSelection: () => void; focusNode: (id: string) => void }>;
  labels: GraphControlsLabels;
  onFit?: () => void;
  onReset?: () => void;
  resetDisabled?: boolean;
  resetTestId?: string;
  selectedId?: string | null;
  selectedEdgeId?: string | null;
}) {
  const flow = useReactFlow();
  const { viewportStore } = useReactFlowStoreApi();
  const fit = useGraphReadableFit();
  const [history, setHistory] = useState<Viewport[]>([]);
  function remember() {
    const current = flow.getViewport();
    setHistory((old) => {
      const last = old.at(-1);
      return last && last.x === current.x && last.y === current.y && last.zoom === current.zoom
        ? old : [...old.slice(-15), current];
    });
  }
  function focus() {
    const edge = selectedEdgeId ? flow.getEdge(selectedEdgeId) : undefined;
    if (edge && edge.source !== edge.target) {
      remember();
      fit({ nodes: [edge.source, edge.target], padding: 48, maxZoom: 1.2 });
      return;
    }
    const id = selectedId ?? edge?.source;
    if (id) focusNode(id);
  }
  function focusNode(id: string) {
    if (!flow.getNode(id)) return;
    remember();
    const bounds = flow.getNodesBounds([id]);
    void flow.setCenter(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { zoom: Math.max(flow.getZoom(), 1) });
  }
  function previous() {
    const viewport = history.at(-1);
    if (!viewport) return;
    setHistory(history.slice(0, -1));
    void flow.setViewport(viewport);
  }
  // ドラッグで図を動かす操作の代わり（WCAG 2.2 の 2.5.7。#6303）。前の表示に戻れるよう履歴に残す。
  function pan(direction: "left" | "right" | "up" | "down") {
    const { width, height } = viewportStore.getState();
    const offset = graphPanOffset(direction, { width, height });
    const viewport = flow.getViewport();
    remember();
    void flow.setViewport({ x: viewport.x + offset.x, y: viewport.y + offset.y, zoom: viewport.zoom });
  }
  useImperativeHandle(controlsRef, () => ({ focusSelection: focus, focusNode }));
  const bottom = placement === "bottom";
  const zoomOut = <Button type="button" size="sm" variant="ghost" iconOnly icon={Minus} aria-label={labels.zoomOut} tooltip={labels.zoomOut} onClick={() => void flow.zoomOut({ duration: 0 })} />;
  return (
    <div className={cn("absolute right-3 z-10 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1 rounded-md border border-border bg-surface p-1 shadow-sm", bottom ? "bottom-3" : "top-3")}>
      {bottom && zoomOut}
      <Button type="button" size="sm" variant="ghost" iconOnly icon={Plus} aria-label={labels.zoomIn} tooltip={labels.zoomIn} onClick={() => void flow.zoomIn({ duration: 0 })} />
      {!bottom && zoomOut}
      <GraphPanButtons labels={labels.pan} onPan={pan} testId="graph-pan" />
      <Button type="button" size="sm" variant="ghost" iconOnly={!bottom} icon={Maximize2} aria-label={labels.fit} tooltip={labels.fit} onClick={() => { remember(); if (onFit) onFit(); else fit(); }}>{bottom && labels.fit}</Button>
      {selectedId !== undefined && labels.focus && <Button type="button" size="sm" variant="ghost" iconOnly icon={Focus} aria-label={labels.focus} tooltip={labels.focus} disabled={!selectedId && !selectedEdgeId} onClick={focus} />}
      {selectedId !== undefined && labels.previous && <Button type="button" size="sm" variant="ghost" iconOnly={!bottom} icon={Undo2} aria-label={labels.previous} tooltip={labels.previous} disabled={!history.length} onClick={previous}>{bottom && <span className="hidden @min-lg:inline">{labels.previous}</span>}</Button>}
      {onReset ? <Button type="button" size="sm" variant="ghost" iconOnly icon={RotateCcw} aria-label={labels.reset} tooltip={labels.reset} onClick={onReset} disabled={resetDisabled} data-testid={resetTestId} /> : null}
    </div>
  );
}

export interface GraphSearchLabels {
  search: string;
  clear: string;
  previous: string;
  next: string;
  noMatch: string;
  scope: string;
}

export function GraphSearchNavigation({
  labels,
  value,
  onChange,
  count,
  cursor,
  onPrevious,
  onNext,
  scopeHintHidden = false,
  debounceMs = 0,
  testId,
}: {
  labels: GraphSearchLabels;
  value: string;
  onChange: (value: string) => void;
  count: number;
  cursor: number;
  onPrevious: () => void;
  onNext: () => void;
  scopeHintHidden?: boolean;
  /** サーバーで検索するときの待ち（読み込み済みの範囲の検索は 0）。 */
  debounceMs?: number;
  testId?: string;
}) {
  const searchId = useId();
  const scopeId = `${searchId}-scope`;
  const result = count ? `${Math.min(cursor + 1, count)} / ${count}` : labels.noMatch;
  return (
    <div className="grid w-full min-w-0 max-w-full gap-1 sm:w-auto">
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
        <div className="w-full min-w-0 max-w-full sm:w-auto" data-testid={testId ? `${testId}-field` : undefined}>
          <SearchField id={searchId} label={labels.search} size="lg" width="md" value={value} onSearch={onChange} debounceMs={debounceMs}
            aria-label={labels.search} placeholder={labels.search} clearLabel={labels.clear}
            aria-describedby={scopeId} data-testid={testId} />
        </div>
        {value.trim() ? <div className="flex h-[var(--control-height-lg)] items-center gap-1 rounded-md border border-border bg-surface px-1 shadow-sm" data-testid={testId ? `${testId}-nav` : undefined}>
          <span className="px-1 text-xs tabular-nums text-fg-muted" aria-live="polite">{result}</span>
          <Button type="button" size="sm" variant="ghost" iconOnly icon={ChevronLeft} aria-label={labels.previous} tooltip={labels.previous} disabled={!count} onClick={onPrevious} data-testid={testId ? `${testId}-prev` : undefined} />
          <Button type="button" size="sm" variant="ghost" iconOnly icon={ChevronRight} aria-label={labels.next} tooltip={labels.next} disabled={!count} onClick={onNext} data-testid={testId ? `${testId}-next` : undefined} />
        </div> : null}
      </div>
      <p id={scopeId} className={scopeHintHidden ? "sr-only" : "text-xs text-fg-muted"}>{labels.scope}</p>
    </div>
  );
}

/** 種別ごとの内容は製品が渡し、ノードの面・選択表示・字組みを共有する。 */
export const GRAPH_NODE_CARD_SIZE = { width: 220, height: 76 } as const;

export function GraphNodeFrame({ selected, matched, children, className, ...props }: ComponentProps<"div"> & { selected?: boolean; matched?: boolean; children: ReactNode }) {
  return <div {...props} className={cn("min-h-[5.5rem] w-64 rounded-lg border bg-surface px-3 py-2 text-sm leading-normal text-fg shadow-sm", selected ? "border-accent-fg" : "border-border-control", matched && "outline-2 outline-accent-fg", className)}>{children}</div>;
}

const HIDDEN_HANDLE_STYLE = { visibility: "hidden" } as const;

/** 概念と関係グループの点。接続点・選択ラベルを同じ座標でズームする。 */
export function GraphPointNode({
  label, caption, count, fill, stroke = "var(--color-graph-line)", selected, matched, children, style, ...props
}: ComponentProps<"div"> & {
  label: string; caption?: string; count?: number; fill: string; stroke?: string; selected?: boolean; matched?: boolean;
}) {
  const colors = { "--point-fill": fill, "--point-stroke": stroke, ...style } as CSSProperties;
  return (
    <div {...props} className="graph-point-node" data-graph-card="" data-graph-point=""
      data-group={count != null || undefined} data-selected={selected || undefined} data-matched={matched || undefined}
      style={colors} title={props.title ?? label}>
      <GraphNodeHandles />
      <span className="graph-point-symbol" aria-hidden>{count}</span>
      <span className="graph-point-name">{label}{caption && <small>{caption}</small>}</span>
      {children}
      <span className="graph-overview-node" aria-hidden data-selected={selected || undefined}
        style={{ background: fill, borderColor: selected || matched ? "var(--color-accent-fg)" : stroke }}>
        {(selected || matched || count != null) && <span className="graph-overview-label">{label}{count != null && ` · ${count}`}</span>}
      </span>
    </div>
  );
}

/** 4 方向 × source/target の隠しハンドル。辺の側が `selectGraphEdgeHandles` で接続方向を選ぶ。 */
export function GraphNodeHandles() {
  return <>
    <Handle id="t-left" type="target" position={Position.Left} style={HIDDEN_HANDLE_STYLE} />
    <Handle id="t-top" type="target" position={Position.Top} style={HIDDEN_HANDLE_STYLE} />
    <Handle id="t-right" type="target" position={Position.Right} style={HIDDEN_HANDLE_STYLE} />
    <Handle id="t-bottom" type="target" position={Position.Bottom} style={HIDDEN_HANDLE_STYLE} />
    <Handle id="s-left" type="source" position={Position.Left} style={HIDDEN_HANDLE_STYLE} />
    <Handle id="s-top" type="source" position={Position.Top} style={HIDDEN_HANDLE_STYLE} />
    <Handle id="s-right" type="source" position={Position.Right} style={HIDDEN_HANDLE_STYLE} />
    <Handle id="s-bottom" type="source" position={Position.Bottom} style={HIDDEN_HANDLE_STYLE} />
  </>;
}

/**
 * アイコン・種類・主な表示名・補助の表示名・統計のカード。
 * 種類 = 塗り、状態 = 枠のチャネルを分け、色は製品が `--color-graph-*` などのトークンで渡す。
 */
export function GraphNodeCard({
  icon: Icon, iconFill, kindLabel, primary, secondary, stats = [], fill = "var(--color-graph-default)", stroke = "var(--color-graph-line)",
  emphasized = false, radius = "8px", selected, matched = false, dimmed = false, kindLabelTestId, className, style, ...props
}: ComponentProps<"div"> & {
  icon: LucideIcon;
  kindLabel: string;
  primary: string;
  secondary?: string | null;
  stats?: string[];
  /** 物理表など、カードの地を中立色に保ったまま種類を示すときの印の塗り。 */
  iconFill?: string;
  fill?: string;
  stroke?: string;
  emphasized?: boolean;
  radius?: string;
  selected?: boolean;
  matched?: boolean;
  dimmed?: boolean;
  kindLabelTestId?: string;
}) {
  return (
    <GraphNodeFrame
      {...props}
      data-graph-card=""
      data-show-overview-label={selected || matched || undefined}
      selected={selected}
      className={cn("grid h-full grid-cols-[auto_minmax(0,1fr)] items-center gap-2", className)}
      style={{
        width: GRAPH_NODE_CARD_SIZE.width,
        minHeight: GRAPH_NODE_CARD_SIZE.height,
        border: `${emphasized || selected ? 2 : 1}px solid ${selected ? "var(--color-accent-fg)" : stroke}`,
        borderRadius: radius,
        background: fill,
        color: "var(--color-graph-fg)",
        opacity: dimmed ? 0.35 : 1,
        // 検索一致は枠と区別できるリングで示す
        boxShadow: matched
          ? // グラフ座標系のリング幅（ズームに追従する幾何値）なので px で指定する。
            // oxlint-disable-next-line design-system/restricted-syntax
            "0 0 0 3px color-mix(in srgb, var(--color-warning-fg) 65%, transparent)"
          : undefined,
        ...style,
      }}
    >
      <GraphNodeHandles />
      <span aria-hidden="true" className="graph-overview-node" data-selected={selected || undefined} style={{ background: fill, borderColor: selected || matched ? "var(--color-accent-fg)" : stroke }}>
        {(selected || matched) && <span className="graph-overview-label">{primary}</span>}
      </span>
      {/* グラフの節点の印の箱（名前と種類の 2 行のまとまりの中央。文字の 1 行目にそろえる規則の例外。#2371）。 */}
      <span
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
        style={{ background: iconFill ?? "color-mix(in srgb, currentColor 12%, transparent)" }}
        data-icon-align-skip=""
      >
        <Icon size={16} aria-hidden="true" />
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="min-w-0 justify-self-start" data-testid={kindLabelTestId}>
          <StatusBadge variant="info" icon={false} label={kindLabel} className="max-w-full whitespace-normal text-left" />
        </span>
        <span className="block truncate text-sm font-semibold leading-5">{primary}</span>
        {secondary ? <span className="block truncate text-xs leading-4 opacity-70" title={secondary}>{secondary}</span> : null}
        {stats.length ? (
          <span className="mt-0.5 flex min-w-0 flex-wrap gap-1 text-xs leading-3">
            {stats.map((stat) => <span key={stat} className="rounded-sm border border-current/15 px-1 py-0.5 opacity-75">{stat}</span>)}
          </span>
        ) : null}
      </span>
    </GraphNodeFrame>
  );
}

/** 辺の矢印。 */
export const GRAPH_EDGE_MARKER = { type: MarkerType.ArrowClosed, color: "var(--color-graph-line)" } as const;

/**
 * 同一ノードペア間に複数ある横向きの辺。既定 bezier は同じ y だと直線に潰れて重なるため、
 * `data.parallelOffset` に応じた弧で分離する。
 */
export function GraphParallelEdge({
  id, sourceX, sourceY, targetX, targetY, markerEnd, style, label, labelStyle, labelShowBg, labelBgStyle, labelBgPadding, labelBgBorderRadius, interactionWidth, data,
}: EdgeProps) {
  const offset = typeof data?.parallelOffset === "number" ? data.parallelOffset : 0;
  const { path, labelX, labelY } = graphParallelEdgeGeometry({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, offset);
  return (
    <BaseEdge
      id={id} path={path} markerEnd={markerEnd} style={style} label={label} labelX={labelX} labelY={labelY} labelStyle={labelStyle}
      labelShowBg={labelShowBg} labelBgStyle={labelBgStyle} labelBgPadding={labelBgPadding} labelBgBorderRadius={labelBgBorderRadius} interactionWidth={interactionWidth}
    />
  );
}

export { GraphLegend, GraphLegendSwatch } from "./graph-legend";

export function GraphSelectionDetails({ title, closeLabel, onClose, fields, compactLabels = false, children }: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  fields: { label: string; value: ReactNode; technical?: boolean }[];
  compactLabels?: boolean;
  children?: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="space-y-3 rounded-md border border-border bg-surface p-3" aria-labelledby={titleId}>
      <div className="flex items-center justify-between gap-2">
        <h3 id={titleId} className="text-sm font-semibold text-fg">{title}</h3>
        <Button size="sm" variant="ghost" type="button" onClick={onClose}>{closeLabel}</Button>
      </div>
      <dl className={cn("grid gap-2", compactLabels && "sm:grid-cols-[max-content_minmax(0,1fr)] sm:gap-x-3")}>
        {fields.map((field, index) => <div key={index} className={cn("grid gap-1 sm:gap-3", compactLabels ? "sm:col-span-2 sm:grid-cols-subgrid" : "sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]")}>
          <dt className="text-sm text-fg-muted">{field.label}</dt>
          <dd className={cn("min-w-0 break-words text-sm text-fg", field.technical && "font-mono")}>{field.value}</dd>
        </div>)}
      </dl>
      {children}
    </section>
  );
}
