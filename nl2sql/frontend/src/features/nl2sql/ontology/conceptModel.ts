import type { OntologyGraph } from "./types";

/** auto の意味層の 3 つの要素（概念・属性・結合）で図を絞り込む（#6458）。 */
export const conceptKinds = ["business_entity", "property", "joins"] as const;
export type ConceptKind = typeof conceptKinds[number];
export function conceptGraph(graph: OntologyGraph, kind: string): OntologyGraph {
  if (!kind) return graph;
  const edges = graph.edges.filter(e => kind === "joins" && e.kind === "joins");
  const ids = new Set(graph.nodes.filter(n => n.kind === kind).map(n => n.id));
  for (const edge of edges) {ids.add(edge.source_node_id);ids.add(edge.target_node_id);}
  return {...graph,nodes:graph.nodes.filter(n=>ids.has(n.id)),edges:kind === "joins" ? edges : graph.edges.filter(e=>ids.has(e.source_node_id)&&ids.has(e.target_node_id))};
}
export function conceptGraphHas(graph: OntologyGraph, kind: ConceptKind): boolean {
  return kind === "joins" ? graph.edges.some(e => e.kind === "joins") : graph.nodes.some(n => n.kind === kind);
}
