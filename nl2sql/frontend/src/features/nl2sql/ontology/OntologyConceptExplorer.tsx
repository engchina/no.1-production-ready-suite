import { useAuth } from "@/features/security/AuthProvider";
import { forwardRef, useMemo, useRef, useState } from "react";
import { MessageText, Button } from "@production-ready/ui";
import {
  GraphExplorer,
  graphRoleColors,
  type GraphExplorerEdge,
  type GraphExplorerEdgeKind,
  type GraphExplorerHandle,
  type GraphExplorerLabels,
  type GraphExplorerNode,
  type GraphExplorerNodeKind,
} from "@production-ready/ui/graph-explorer";
import { t } from "@/lib/i18n";
import { kindOf } from "./graphPalette";
import { changeConcept, collapsibleNeighbors, conceptNeighbors, conceptNodeIds, nextConceptNodes, type ConceptChanges } from "./graphView";
import { graphValidationMark, ontologyNodeDisplay } from "./nodeDisplay";
import { ontologyRelationshipKindLabel } from "./relationshipKind";
import type { OntologyGraph, OntologyGraphDisplayLimits } from "./types";

/** 応答に数が無いときは、続きに分けずに全部を出す（数の既定は backend の共通の設定が持つ）。 */
const NO_LIMITS: OntologyGraphDisplayLimits = { initial: Infinity, expand: Infinity, max: Infinity };
const NO_CHANGES: ConceptChanges = { shown: new Set(), hidden: new Set() };

function nodeKinds(): GraphExplorerNodeKind[] {
  return [
    { id: "business", label: t("nl2sql.ontology.legend.business"), ...graphRoleColors.primary, size: 44 },
    { id: "physical", label: t("nl2sql.ontology.legend.physical"), ...graphRoleColors.technical, size: 40, shape: "round-rectangle" },
    { id: "attribute", label: t("nl2sql.ontology.legend.attribute"), ...graphRoleColors.detail, size: 28 },
    { id: "metric", label: t("nl2sql.ontology.legend.metric"), ...graphRoleColors.group, size: 36, shape: "round-diamond" },
    { id: "other", label: t("nl2sql.ontology.legend.other"), color: "--color-graph-default", lineColor: "--color-graph-default-line", size: 30 },
  ];
}

/** 包含は実線で文字なし（数が多い）、ほかは種類の文字。物理への対応は点線で、外部キーの実線と区別する。 */
const SOLID_KINDS = new Set(["contains", "physical_contains", "foreign_key", "joins"]);
const UNLABELLED_KINDS = new Set(["contains", "physical_contains"]);

function labels(): GraphExplorerLabels {
  return {
    canvas: t("nl2sql.ontology.graphCanvas"),
    keyboardHint: t("nl2sql.ontology.graphKeyboardHint"),
    nodeKinds: t("nl2sql.ontology.legendLabel"),
    edgeKinds: t("nl2sql.ontology.graphEdgeKinds"),
    selectKindHint: (kind) => t("nl2sql.ontology.graphSelectKind", { kind }),
    zoomIn: t("nl2sql.ontology.graphZoomIn"),
    zoomOut: t("nl2sql.ontology.graphZoomOut"),
    fit: t("nl2sql.ontology.graphFit"),
    focus: t("nl2sql.ontology.graphFocusSelection"),
    previous: t("nl2sql.ontology.graphPreviousView"),
    relayout: t("nl2sql.ontology.graphResetLayout"),
    menu: t("nl2sql.ontology.graphMenu"),
    expand: t("nl2sql.ontology.graphExpandNeighbors"),
    expandByKind: t("nl2sql.ontology.graphExpandByKind"),
    collapse: t("nl2sql.ontology.graphCollapse"),
    details: t("nl2sql.ontology.graphOpenDetail"),
    remove: t("nl2sql.ontology.graphRemoveNode"),
    removeSelected: (count) => t("nl2sql.ontology.graphRemoveSelected", { count }),
    keepSelected: t("nl2sql.ontology.graphKeepSelected"),
    connectSelected: t("nl2sql.ontology.graphConnectSelected"),
    center: t("nl2sql.ontology.graphCenterNode"),
    announce: (text) => t("nl2sql.ontology.graphSelectionAnnouncement", { label: text }),
    expandableState: t("nl2sql.ontology.graphExpandableState"),
    expandedState: t("nl2sql.ontology.graphExpandedState"),
    selectedCount: (count) => t("nl2sql.ontology.graphSelectedCount", { count }),
  };
}

const groupKind = (edge: OntologyGraph["edges"][number]) => edge.kind || edge.relationship_name_ja;

interface Props {
  graph: OntologyGraph;
  /** 検索の一致・接地の強調（外側の輪）。 */
  matched: ReadonlySet<string>;
  /** 隠さないノード（選択・接地）。 */
  pinned: ReadonlySet<string>;
  /** 図内の検索の一致。図の上限まで足す。 */
  found: ReadonlySet<string>;
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  revealEdge?: { id: string } | null;
  onEdgeVisibility?: (shown: boolean) => void;
  onSelectNode?: (id: string | null) => void;
  onSelectEdge?: (id: string, members?: readonly string[]) => void;
  layoutKey: string;
}

/**
 * 概念図の「全体」（Cytoscape の探索の画布。#5922）。最初から全部のノードを出し、共通の設定の数を超えるときだけ、
 * 業務概念と表を先に出して続きを「さらに展開」で足す（#7178）。物理 ER と接地の経路は React Flow のまま。
 */
export const OntologyConceptExplorer = forwardRef<GraphExplorerHandle, Props>(function OntologyConceptExplorer(
  { graph, matched, pinned, found, revealEdge, onEdgeVisibility, selectedNodeId, selectedEdgeId, onSelectNode, onSelectEdge, layoutKey },
  ref,
) {
  const owner = useAuth().user?.user_uuid;
  const kinds = useMemo(nodeKinds, []);
  const text = useMemo(labels, []);
  const frame = useRef<HTMLDivElement>(null);
  const [changes, setChanges] = useState(NO_CHANGES);
  // 検索の一致は外したノードも出す。ただし、その検索の間に外したものは、検索を変えるまで出さない。
  const [dismissed, setDismissed] = useState({ found, ids: new Set<string>() });
  const limits = graph.display_limits ?? NO_LIMITS;
  const neighbors = useMemo(() => conceptNeighbors(graph), [graph]);
  const visible = useMemo(() => {
    const matches = dismissed.found === found ? new Set([...found].filter((id) => !dismissed.ids.has(id))) : found;
    const ids = conceptNodeIds(graph.nodes, limits, changes, pinned, matches);
    return {
      ids,
      nodes: graph.nodes.filter((n) => ids.has(n.id)),
      edges: graph.edges.filter((e) => ids.has(e.source_node_id) && ids.has(e.target_node_id)),
    };
  }, [graph, limits, changes, pinned, found, dismissed]);
  const remaining = graph.nodes.length - visible.nodes.length;
  const full = remaining > 0 && visible.nodes.length >= limits.max;
  const nodes: GraphExplorerNode[] = visible.nodes.map((node) => {
    const display = ontologyNodeDisplay(node);
    return {
      id: node.id,
      kind: kindOf(node.kind),
      label: graphValidationMark(node.validation_status, display.primaryLabel),
      title: display.ariaLabel,
      matched: matched.has(node.id),
      expandable: [...neighbors.get(node.id)!].some((other) => !visible.ids.has(other.id)),
      expanded: collapsibleNeighbors(node.id, neighbors, visible.ids).length > 0,
      tone: node.validation_status === "blocked" ? "danger" as const : node.validation_status === "warning" ? "warning" as const : undefined,
    };
  });
  const edges: GraphExplorerEdge[] = visible.edges.map((edge) => ({ id: edge.id, source: edge.source_node_id, target: edge.target_node_id, kind: edge.kind || "other", notice: graphValidationMark(edge.validation_status), strong: edge.validation_status === "blocked" }));
  const edgeKinds: GraphExplorerEdgeKind[] = useMemo(() => [...new Set(graph.edges.map((e) => e.kind || "other"))].map((kind) => ({
    id: kind,
    label: kind === "other" ? t("ontologyPlayground.inspector.edgeKindFallback") : ontologyRelationshipKindLabel(kind),
    dashed: !SOLID_KINDS.has(kind),
    labelled: !UNLABELLED_KINDS.has(kind),
  })), [graph.edges]);

  function change(show: readonly string[], hide: readonly string[] = []) {
    setChanges((old) => changeConcept(old, show, hide));
    setDismissed((old) => ({ found, ids: new Set([...(old.found === found ? old.ids : []), ...hide].filter((id) => !show.includes(id))) }));
  }
  /** 図に無い隣（`onlyKinds` は「関係の種類を選んで展開」で選んだ種類だけ）。 */
  function hiddenNeighbors(id: string, onlyKinds?: readonly string[]) {
    return new Set(graph.edges.flatMap((edge) => {
      if (onlyKinds && !onlyKinds.includes(groupKind(edge))) return [];
      const other = edge.source_node_id === id ? edge.target_node_id : edge.target_node_id === id ? edge.source_node_id : id;
      return other === id || visible.ids.has(other) ? [] : [other];
    }));
  }
  function showMore() {
    const ids = nextConceptNodes(graph.nodes, limits, visible.ids, changes.hidden);
    // 押した後にボタンが無くなるときは、フォーカスを図へ移す（body へ外さない）。
    if (ids.length === remaining || visible.ids.size + ids.length >= limits.max) frame.current?.querySelector<HTMLElement>("[data-graph-explorer]")?.focus();
    change(ids);
  }

  return (
    <div ref={frame}>
      <GraphExplorer
        layouts={{
          labels: {
            label: t("nl2sql.ontology.graphLayout.label"),
            force: t("nl2sql.ontology.graphLayout.force"),
            hierarchy: t("nl2sql.ontology.graphLayout.hierarchy"),
            radial: t("nl2sql.ontology.graphLayout.radial"),
            circle: t("nl2sql.ontology.graphLayout.circle"),
            path: t("nl2sql.ontology.graphLayout.path"),
            needsCenter: t("nl2sql.ontology.graphLayout.needsCenter"),
            pin: t("nl2sql.ontology.graphLayout.pin"),
            unpin: t("nl2sql.ontology.graphLayout.unpin"),
          },
          preferenceKey: owner ? `nl2sql.concept.${owner}` : undefined,
        }}
        ref={ref}
        revealEdge={revealEdge}
        onSelectedEdgeVisibility={onEdgeVisibility}
        testId="ontology-concept-graph"
        nodes={nodes}
        edges={edges}
        nodeKinds={kinds}
        edgeKinds={edgeKinds}
        labels={text}
        layoutKey={layoutKey}
        selectedIds={selectedEdgeId ? [selectedEdgeId] : selectedNodeId ? [selectedNodeId] : []}
        onSelectionChange={(ids) => {
          const nodeId = ids.find((id) => visible.ids.has(id));
          const edgeId = ids.find((id) => visible.edges.some((e) => e.id === id));
          if (ids.length === 1 && edgeId) onSelectEdge?.(edgeId);
          else if (ids.length === 1 && nodeId) onSelectNode?.(nodeId);
          else if (!ids.length) onSelectNode?.(null);
        }}
        onExpand={(id, onlyKinds) => change([id, ...nextConceptNodes(graph.nodes, limits, visible.ids, changes.hidden, hiddenNeighbors(id, onlyKinds))])}
        onCollapse={(id) => change([id], collapsibleNeighbors(id, neighbors, visible.ids))}
        onRemove={(ids) => {
          change([], ids);
          onSelectNode?.(null); // 選んだノードは必ず出すので、選択も外さないと残る。
        }}
        onKeepOnly={(ids) => change(ids, [...visible.ids].filter((id) => !ids.includes(id)))}
        expandOptions={(id) => {
          const hidden = hiddenNeighbors(id);
          const found = graph.edges.filter((e) => (e.source_node_id === id && hidden.has(e.target_node_id)) || (e.target_node_id === id && hidden.has(e.source_node_id)));
          return [...new Set(found.map(groupKind))].map((kind) => ({ id: kind, label: ontologyRelationshipKindLabel(kind, kind) }));
        }}
        toolbar={
          <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden" aria-live="polite">
            {full ? (
              <p className="text-sm text-fg-muted" data-testid="ontology-graph-full"><MessageText text={t("nl2sql.ontology.graphFull", { max: limits.max.toLocaleString("ja-JP"), count: remaining.toLocaleString("ja-JP") })} /></p>
            ) : remaining > 0 ? (
              <Button type="button" size="sm" variant="secondary" onClick={showMore} data-testid="ontology-graph-more">
                {t("nl2sql.ontology.graphMoreCount", { count: remaining.toLocaleString("ja-JP") })}
              </Button>
            ) : null}
          </div>
        }
      />
    </div>
  );
});
