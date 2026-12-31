import { kindOf } from "./graphPalette";
import type { OntologyCardinality, OntologyGraph, OntologyGraphDisplayLimits } from "./types";

export type OntologyGraphViewMode = "grounding" | "all" | "physical_er";

/** 業務⇄物理の「対応」を表すエッジ(点線で描く。FK join の実線と区別する)。 */
const MAPPING_EDGE_KINDS = new Set(["maps_to", "physical_mapping"]);

export function isOntologyMappingEdge(edge: OntologyGraph["edges"][number]): boolean {
  return MAPPING_EDGE_KINDS.has((edge.kind ?? "").trim().toLocaleLowerCase());
}

/** join を持つ関係エッジ(カーディナリティを常時表示する対象)。 */
export function isOntologyJoinEdge(edge: OntologyGraph["edges"][number]): boolean {
  const kind = (edge.kind ?? "").trim().toLocaleLowerCase();
  return kind === "foreign_key" || (edge.join_conditions ?? []).length > 0;
}

/** 包含(schema→表、表→列 等)を表すエッジ。レーン内でも縦ルーティングさせる対象。 */
const CONTAINMENT_EDGE_KINDS = new Set(["contains", "physical_contains"]);

export function isOntologyContainmentEdge(edge: OntologyGraph["edges"][number]): boolean {
  return CONTAINMENT_EDGE_KINDS.has((edge.kind ?? "").trim().toLocaleLowerCase());
}

/** ER 図流の常時表示用カーディナリティ短縮ラベル(unknown/未設定は空)。 */
export function cardinalityShortLabel(cardinality: OntologyCardinality | undefined): string {
  switch (cardinality) {
    case "one_to_one":
      return "1:1";
    case "one_to_many":
      return "1:N";
    case "many_to_one":
      return "N:1";
    case "many_to_many":
      return "N:N";
    default:
      return "";
  }
}

const DETAIL_NODE_KINDS = new Set(["column", "enum_value"]);
const PHYSICAL_ER_NODE_KINDS = new Set(["schema", "table", "view", "column", "enum_value"]);
const GROUNDING_CONTEXT_EDGE_KINDS = new Set([
  "maps_to",
  "physical_mapping",
  "physical_contains",
  "contains",
  "column",
  "foreign_key",
  "link_type",
  "uses",
  "is_a",
  "domain",
  "range",
  "governs",
  "has_value",
]);

export function isOntologyDetailNodeKind(kind: string): boolean {
  return DETAIL_NODE_KINDS.has(kind);
}

function filterGraphByNodeIds(graph: OntologyGraph, nodeIds: Set<string>): OntologyGraph {
  return {
    ...graph,
    nodes: graph.nodes.filter((node) => nodeIds.has(node.id)),
    edges: graph.edges.filter(
      (edge) => nodeIds.has(edge.source_node_id) && nodeIds.has(edge.target_node_id)
    ),
  };
}

/** 物理マッピング/包含(表→列 等)を表すエッジか。属性→親エンティティの逆引きにも使う。 */
export function isGroundingContextEdge(edge: OntologyGraph["edges"][number]): boolean {
  const kind = (edge.kind ?? "").trim().toLocaleLowerCase();
  if (GROUNDING_CONTEXT_EDGE_KINDS.has(kind)) return true;
  if ((edge.join_conditions ?? []).length > 0) return true;
  const label = edge.relationship_name_ja.trim();
  return label.includes("物理マッピング") || label === "列" || label.includes("Join");
}

export function ontologyGraphForViewMode(
  graph: OntologyGraph,
  mode: OntologyGraphViewMode,
  highlightNodeIds: string[] | undefined,
  highlightEdgeIds: string[] | undefined
): OntologyGraph {
  if (mode === "physical_er") {
    return filterGraphByNodeIds(
      graph,
      new Set(
        graph.nodes.filter((node) => PHYSICAL_ER_NODE_KINDS.has(node.kind) && !node.metadata?.derived_from_definition_id).map((node) => node.id)
      )
    );
  }
  const hasGrounding =
    mode === "grounding" &&
    ((highlightNodeIds?.length ?? 0) > 0 || (highlightEdgeIds?.length ?? 0) > 0);
  if (!hasGrounding) return graph;

  const keep = new Set(highlightNodeIds ?? []);
  const highlightedEdges = new Set(highlightEdgeIds ?? []);
  for (const edge of graph.edges) {
    if (!highlightedEdges.has(edge.id)) continue;
    keep.add(edge.source_node_id);
    keep.add(edge.target_node_id);
  }
  // 接地ノードから文脈エッジ 1 ホップ分だけ隣接ノードを足す。SQL に登場しない隣接表
  // (FK 先など)も「接地はしていない減光ノード」として残し、周辺に何があるかを示す仕様。
  const contextAnchor = new Set(keep);
  for (const edge of graph.edges) {
    if (!contextAnchor.has(edge.source_node_id) && !contextAnchor.has(edge.target_node_id)) continue;
    if (!isGroundingContextEdge(edge)) continue;
    keep.add(edge.source_node_id);
    keep.add(edge.target_node_id);
  }
  return filterGraphByNodeIds(graph, keep);
}

export function ontologyGraphWithDetailVisibility(
  graph: OntologyGraph,
  showDetails: boolean,
  forcedNodeIds: Set<string>
): OntologyGraph {
  if (showDetails) return graph;
  return filterGraphByNodeIds(
    graph,
    new Set(
      graph.nodes
        .filter((node) => !isOntologyDetailNodeKind(node.kind) || forcedNodeIds.has(node.id))
        .map((node) => node.id)
    )
  );
}

/** 概念図の「全体」で、利用者が足したノード（shown）と、外した・折りたたんだノード（hidden）。 */
export interface ConceptChanges {
  shown: ReadonlySet<string>;
  hidden: ReadonlySet<string>;
}

/**
 * 図に足す・図から外す操作を記録する。`show` には操作したノード自身も入れる（選択や検索だけで出ていたノードが、
 * 選択を外した・検索を消したときに消えないように）。新しく足したものが先で、上限では古いものから外れる。
 */
export function changeConcept({ shown, hidden }: ConceptChanges, show: readonly string[], hide: readonly string[] = []): ConceptChanges {
  const added = new Set(show), dropped = new Set(hide);
  return {
    shown: new Set([...added, ...[...shown].filter((id) => !dropped.has(id))]),
    hidden: new Set([...hidden, ...dropped].filter((id) => !added.has(id))),
  };
}

/** 種類の優先（業務概念と表が先）。同じ優先の中は渡された順のまま。 */
const isOverviewNode = (node: OntologyGraph["nodes"][number]) => ["business", "physical"].includes(kindOf(node.kind));

/**
 * 概念図の「全体」に出すノード（#7178）。最初は全部で、`initial` 件を超えるときだけ業務概念と表を先に選ぶ。
 * `pinned`（選択・接地）を先に、`found`（検索の一致）は空いた分に出す。図に同時に出すのは `max` 件まで。
 */
export function conceptNodeIds(
  nodes: OntologyGraph["nodes"], limits: OntologyGraphDisplayLimits, { shown, hidden }: ConceptChanges,
  pinned: ReadonlySet<string> = new Set(), found: ReadonlySet<string> = new Set(),
): Set<string> {
  const present = new Set(nodes.map((node) => node.id));
  const first = [...nodes.filter(isOverviewNode), ...nodes.filter((node) => !isOverviewNode(node))].slice(0, limits.initial).map((node) => node.id);
  const ids = [...pinned, ...[...first, ...shown].filter((id) => !hidden.has(id)), ...found].filter((id) => present.has(id));
  return new Set([...new Set(ids)].slice(0, limits.max));
}

/** 続きの 1 回分。まだ出していないノードが先で、利用者が外した・折りたたんだノードは最後。`among` は隣だけに絞る。 */
export function nextConceptNodes(
  nodes: OntologyGraph["nodes"], limits: OntologyGraphDisplayLimits, visible: ReadonlySet<string>, hidden: ReadonlySet<string>, among?: ReadonlySet<string>,
): string[] {
  const rank = (node: OntologyGraph["nodes"][number]) => (hidden.has(node.id) ? 2 : 0) + (isOverviewNode(node) ? 0 : 1);
  return nodes.filter((node) => !visible.has(node.id) && (!among || among.has(node.id)))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, Math.max(0, Math.min(limits.expand, limits.max - visible.size)))
    .map((node) => node.id);
}

/** ノードの隣（向きと種類は区別しない）。 */
export function conceptNeighbors(graph: OntologyGraph): ReadonlyMap<string, ReadonlySet<OntologyGraph["nodes"][number]>> {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const neighbors = new Map(graph.nodes.map((node) => [node.id, new Set<OntologyGraph["nodes"][number]>()]));
  for (const { source_node_id: from, target_node_id: to } of graph.edges) {
    const source = nodes.get(from), target = nodes.get(to);
    if (!source || !target || source === target) continue;
    neighbors.get(from)!.add(target);
    neighbors.get(to)!.add(source);
  }
  return neighbors;
}

/** 折りたたむと図から外す隣。業務概念と表以外と、図の中でこのノードにだけつながるもの。 */
export function collapsibleNeighbors(id: string, neighbors: ReturnType<typeof conceptNeighbors>, visible: ReadonlySet<string>): string[] {
  return [...neighbors.get(id) ?? []].filter((node) => visible.has(node.id)
    && (!isOverviewNode(node) || [...neighbors.get(node.id)!].every((other) => other.id === id || !visible.has(other.id)))).map((node) => node.id);
}
