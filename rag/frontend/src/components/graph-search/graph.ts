import { request } from "@/lib/api";

export type Scope = { answerLimit?: number; name: string; selectAi?: boolean; vector?: boolean; profileId?: string; kbId?: string };
type Item = {
  id: string; kb_id: string; kb_name: string; build_id: string;
  type_id: string | null; type_name: string | null; evidence_ids: string[];
};
export type Node = Item & {
  label: string; color_role: "primary" | "detail" | "group" | "technical"; ranks: Record<string, number>;
};
export type Edge = Item & { directed?: boolean; manual?: boolean; same_identity?: boolean; peer_kb_id?: string | null; peer_build_id?: string | null; source: string; target: string };
export type Result = {
  expandedDirection?: Direction;
  fingerprints?: Record<string, string>; elapsed_ms?: number;
  nodes: Node[];
  edges: Edge[];
  evidence: {
    id: string; kb_id: string; build_id: string; document_id: string; chunk_set_id: string;
    chunk_id: string; element_ids: string[]; text: string;
  }[];
  paths: { nodes: string[]; edges: string[] }[];
  partial: boolean; truncated: boolean; page?: number; previous_cursor?: string | null; next_cursor?: string | null;
  strategy: "keyword" | "traversal" | "browse" | "sql" | "pgq" | "vector" | "hybrid" | "select_ai";
  fallback_reason?: "budget" | "scope" | "generation" | "unavailable" | "start" | "plan" | "disabled" | "changed" | "vector_read" | "embedding" | "incompatible" | null;
};
export type Direction = "both" | "out" | "in";
export type Search = { cursor?: string } & (
  | { op: "search"; alias_document_id?: string; mode: "question" | "entity" | "browse"; question: string; strategy: "auto" | "keyword" | "sql" | "pgq" | "vector" | "hybrid" | "select_ai" }
  | { op: "neighbors"; node_id: string; direction: Direction }
  | { op: "paths"; source_id: string; target_id: string; direction: Direction });

export function searchGraph(scope: Scope, { op, ...input }: Search) {
  const base = scope.profileId ? "/api/graph" : `/api/knowledge-bases/${encodeURIComponent(scope.kbId!)}/graph`;
  const profile = scope.profileId ? { profile_id: scope.profileId, kb_ids: scope.kbId ? [scope.kbId] : undefined } : {};
  const limits = { search: [2, 50], neighbors: [1, 20], paths: [4, 50] };
  const [max_hops, limit] = limits[op];
  return request<Result>(`${base}/${op}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...profile, ...input, max_hops, limit }),
  }, "strategy" in input && ["vector", "hybrid", "select_ai"].includes(input.strategy) ? { timeoutMs: 270_000 } : {});
}

export type Layers = { base: Result; additions: Map<string, Result>; limitReached?: boolean };

// 別の枝からも見える項目は、一方の枝を折りたたんでも残す。名前ではなく版と KB を含む ID で照合する。
export function combine({ base, additions }: Layers) {
  const nodes = new Map(base.nodes.map((n) => [n.id, n]));
  const edges = new Map(base.edges.map((e) => [e.id, e]));
  const evidence = new Map(base.evidence.map((e) => [e.id, e]));
  const fingerprints = { ...base.fingerprints };
  let elapsed = base.elapsed_ms;
  let truncated = base.truncated, partial = base.partial;
  // Map の走査中に末尾に加わるノードも調べる。各 ID は一度だけ走査し、枝の追加順に依存しない。
  for (const parent of nodes.keys()) {
    const branch = additions.get(parent);
    if (!branch) continue;
    for (const node of branch.nodes) nodes.set(node.id, node);
    for (const edge of branch.edges) edges.set(edge.id, edge);
    for (const item of branch.evidence) evidence.set(item.id, item);
    Object.assign(fingerprints, branch.fingerprints);
    if (branch.elapsed_ms != null) elapsed = (elapsed ?? 0) + branch.elapsed_ms;
    truncated ||= branch.truncated;
    partial ||= branch.partial;
  }
  return { ...base, fingerprints, elapsed_ms: elapsed, nodes: [...nodes.values()], edges: [...edges.values()], evidence: [...evidence.values()], truncated, partial };
}

export function collapse(previous: Layers, id: string): Layers {
  const additions = new Map(previous.additions);
  additions.delete(id);
  const reachable = new Set(combine({ ...previous, additions }).nodes.map((node) => node.id));
  for (const parent of additions.keys()) if (!reachable.has(parent)) additions.delete(parent);
  return { base: previous.base, additions };
}

export function expand(previous: Layers, id: string, result: Result, direction?: Direction, cursor?: string): Layers {
  const versions = new Map(result.nodes.map((node) => [node.kb_id, node.build_id]));
  if (result.partial || !result.nodes.some((node) => node.id === id)
    || combine(previous).nodes.some((node) => versions.has(node.kb_id) && versions.get(node.kb_id) !== node.build_id)) {
    return { base: result, additions: new Map() };
  }
  const prior = previous.additions.get(id);
  const branch = { ...result, expandedDirection: direction };
  if (cursor && prior?.next_cursor === cursor && prior.expandedDirection === direction) {
    const merged = combine({ base: prior, additions: new Map([[id, result]]) });
    branch.nodes = merged.nodes;
    branch.edges = merged.edges;
    branch.evidence = merged.evidence;
    branch.fingerprints = merged.fingerprints;
    branch.elapsed_ms = merged.elapsed_ms;
    branch.truncated = merged.truncated;
    branch.partial = merged.partial;
    branch.paths = [...prior.paths, ...result.paths];
  }
  const additions = new Map(previous.additions).set(id, branch);
  if (combine({ ...previous, additions }).nodes.length > 300) {
    return { ...previous, limitReached: true };
  }
  return { base: previous.base, additions };
}
