import { useAuth } from "@/components/security/AuthProvider";
import { forwardRef, useMemo, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  GraphExplorer,
  graphRoleColors,
  type GraphExplorerEdge,
  type GraphExplorerEdgeKind,
  type GraphExplorerHandle,
  type GraphExplorerNode,
  type GraphExplorerNodeKind,
} from "@production-ready/ui/graph-explorer";
import { explorerLabels, layoutLabels } from "@/components/graph-labels";
import { t } from "@/lib/i18n";
import { wikiRelationText } from "@/components/knowledge-bases/wiki-graph-labels";
import { WIKI_GRAPH_SETTINGS } from "./wiki-graph-settings";
import { drawnWikiGraph, type WikiGraphEdge, type WikiGraphNode, type WikiGraphState } from "./wiki-graph-model";
import { expandKinds, WIKI_RELATION_KINDS } from "./wiki-graph-loaders";
import type { WikiScope } from "./wiki-api";

/**
 * 種類 = 塗りと大きさ（C 案。文書 44・章節 36・原文 28）。枠は同じ系統の濃い色。
 * 「選んだ原文」は Wiki 検索の図だけの種類（#5981）: 原文の系統の濃い色（原文の枠の色）で塗り、大きく（40）、チェックを付ける。
 * 検索一致の輪は独立して表示する。原文（淡い塗り）と凡例の印で見分けられ、文書・章節・「さらに展開」の色とも重ならない。
 * 凡例に件数つきで出て、押すと選んだ原文をすべて選ぶ。図の選択（太い枠）とは別の印で、色だけに頼らない（大きさとチェック）。
 */
const PICKED_KIND = "picked";
const NODE_KINDS: GraphExplorerNodeKind[] = [
  { id: "document", label: t("wiki.graph.kind.document"), ...graphRoleColors.primary, size: 44 },
  { id: "section", label: t("wiki.graph.kind.section"), ...graphRoleColors.group, size: 36 },
  { id: PICKED_KIND, label: t("wiki.graph.kind.picked"), color: "--color-graph-term-line", lineColor: "--color-graph-term-line", size: 40 },
  { id: "unit", label: t("wiki.graph.kind.unit"), ...graphRoleColors.detail, size: 28 },
  { id: "more", label: t("wiki.graph.kind.more"), color: "--color-graph-default", lineColor: "--color-graph-default-line", size: 26, shape: "round-rectangle", dashed: true, legendHidden: true },
];

/** 選んだファイルで絞ったときだけの種類（選んでいないファイルの隣）。 */
const OUTSIDE_KIND: GraphExplorerNodeKind = {
  id: "outside", label: t("fileScope.outside"), color: "--color-graph-default", lineColor: "--color-graph-default-line", size: 28, dashed: true,
};
const NARROWED_KINDS = [...NODE_KINDS, OUTSIDE_KIND];

/** 構成は実線で文字を出さず、案内の依存・参照は点線で種類の文字を出す（色だけで区別しない）。 */
const EDGE_KINDS: GraphExplorerEdgeKind[] = [
  { id: "contains", label: t("wiki.search.children") },
  ...WIKI_RELATION_KINDS.map((kind) => ({ id: kind, label: wikiRelationText(kind), dashed: true, labelled: true })),
  { id: "more", label: t("wiki.graph.kind.more"), dashed: true },
];

export function wikiNodeTitle(node: WikiGraphNode): string {
  if (node.kind === "more") return node.remaining ? t("wiki.graph.moreNode", { count: node.remaining }) : t("wiki.graph.moreNodeUnknown");
  // 題名がファイル名と同じ（古い構築の単位）なら重ねない（#6127）。
  return node.kind === "unit" && node.document_name && node.document_name !== node.label ? `${node.label}（${node.document_name}）` : node.label;
}

/**
 * 同じ向きの 2 点の間の関係（参照・前提など）を 1 本の線にまとめる（文字は「参照・前提」。#6127）。
 * 構成・「さらに展開」の線はまとめない。
 */
export function mergedWikiEdges(edges: readonly WikiGraphEdge[]): GraphExplorerEdge[] {
  const merged = new Map<string, { edge: GraphExplorerEdge; kinds: string[] }>();
  for (const edge of edges) {
    const relation = edge.kind !== "contains" && edge.kind !== "more";
    const key = relation ? `${edge.source}→${edge.target}` : edge.id;
    const found = merged.get(key);
    if (!found) {
      merged.set(key, { edge: { id: edge.id, source: edge.source, target: edge.target, kind: edge.kind, strong: edge.scope === "cross_document" }, kinds: [edge.kind] });
      continue;
    }
    if (!found.kinds.includes(edge.kind)) found.kinds.push(edge.kind);
    found.edge.strong ||= edge.scope === "cross_document";
  }
  return [...merged.values()].map(({ edge, kinds }) => (kinds.length > 1 ? { ...edge, kinds } : edge));
}

interface Props {
  scope: WikiScope;
  state: WikiGraphState;
  selected: readonly string[];
  onSelect: (ids: string[]) => void;
  onExpand: (id: string, kinds?: readonly string[]) => void;
  onCollapse: (id: string) => void;
  onRemove: (ids: readonly string[]) => void;
  onKeepOnly?: (ids: readonly string[]) => void;
  onConnect: (ids: readonly string[]) => void;
  onOpen?: (id: string) => void;
  toolbar?: ReactNode;
  /** 選んだ原文。「選んだ原文」の種類で描く（印だけで、図のノードは変わらない。#7177）。 */
  picked?: ReadonlySet<string>;
  /** 選んでいないファイルか（ファイルで絞ったときだけ渡す）。 */
  outside?: (ids: readonly string[]) => boolean;
}

/** Wiki の図（Cytoscape の共有画布）。状態は呼び出し側の `useWikiGraph` が持つ。 */
export const WikiGraphView = forwardRef<GraphExplorerHandle, Props>(function WikiGraphView(
  { scope, state, selected, onSelect, onExpand, onCollapse, onRemove, onKeepOnly, onConnect, onOpen, toolbar, picked, outside },
  ref,
) {
  const owner = useAuth().user?.user_uuid;
  const client = useQueryClient();
  const labels = useMemo(() => explorerLabels(t("wiki.graph.canvas")), []);
  const drawn = useMemo(() => drawnWikiGraph(state), [state]);
  const nodes: GraphExplorerNode[] = useMemo(() => { const owners = new Set(state.owners.values()); return drawn.nodes.map((node) => {
    const expansion = state.expansions.get(node.id);
    const chosen = node.kind === "unit" && Boolean(picked?.has(node.id));
    const other = node.kind !== "more" && !!outside?.([node.document_id]);
    return {
      id: node.id,
      kind: chosen ? PICKED_KIND : other ? OUTSIDE_KIND.id : node.kind,
      label: chosen ? `✓ ${node.label}` : node.kind === "more" ? wikiNodeTitle(node) : node.label,
      title: other ? `${wikiNodeTitle(node)} · ${OUTSIDE_KIND.label}` : wikiNodeTitle(node),
      matched: state.matched.has(node.id),
      expandable: node.kind !== "more" && (!expansion || !expansion.complete || expansion.neighbors.some((item) => !state.nodes.has(item.node.id))),
      expanded: owners.has(node.id),
    };
  }); }, [drawn, picked, outside, state]);
  const edges = useMemo(() => mergedWikiEdges(drawn.edges), [drawn]);
  return (
    <GraphExplorer
      layouts={{
        labels: layoutLabels,
        preferenceKey: owner ? `rag.wiki.${scope.kind}.${owner}` : undefined,
      }}
      ref={ref}
      testId="wiki-graph"
      nodes={nodes}
      edges={edges}
      nodeKinds={outside ? NARROWED_KINDS : NODE_KINDS}
      edgeKinds={EDGE_KINDS}
      labels={labels}
      layoutKey={String(state.generation)}
      selectedIds={selected}
      onSelectionChange={onSelect}
      onExpand={WIKI_GRAPH_SETTINGS.activate === "expand" ? onExpand : (id) => onOpen?.(id)}
      onCollapse={onCollapse}
      onRemove={onRemove}
      onKeepOnly={onKeepOnly}
      onConnect={onConnect}
      onOpen={onOpen}
      expandOptions={(id) => expandKinds(client, scope, state.nodes.get(id)).map((kind) => ({
        id: kind, label: kind === "contains" ? t("wiki.search.children") : wikiRelationText(kind as (typeof WIKI_RELATION_KINDS)[number]),
      }))}
      toolbar={toolbar}
    />
  );
});
