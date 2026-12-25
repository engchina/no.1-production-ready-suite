import { request, type GraphExecutedStrategy } from "@/lib/api";

export type Scope = { name: string; profileId?: string; kbId?: string };
type Item = {
  id: string; kb_id: string; kb_name: string; build_id: string;
  type_id: string | null; type_name: string | null; evidence_ids: string[];
};
export type Node = Item & {
  label: string; color_role: "primary" | "detail" | "group" | "technical"; ranks: Record<string, number>;
};
export type Edge = Item & { directed?: boolean; source: string; target: string };
export type Result = {
  source_labels?: Record<string, { file_name: string | null; chunk_index: number | null }>;
  expandedDirection?: Direction;
  preferNewEvidence?: boolean;
  fingerprints?: Record<string, string>; elapsed_ms?: number;
  nodes: Node[];
  edges: Edge[];
  evidence: {
    id: string; kb_id: string; build_id: string; document_id: string; chunk_set_id: string;
    chunk_id: string; element_ids: string[]; text: string;
  }[];
  paths: { nodes: string[]; edges: string[] }[];
  partial: boolean; truncated: boolean; page?: number; previous_cursor?: string | null; next_cursor?: string | null;
  strategy: GraphExecutedStrategy;
  /** 質問に近い順の原文の ID（`evidence` にある）。 */
  sources?: string[];
};

export type Direction = "both" | "out" | "in";
export type Search = { cursor?: string } & (
  | { op: "search"; mode: "question" | "browse"; question: string }
  | { op: "neighbors"; node_id: string; direction: Direction; prefer_new_evidence?: true }
  | { op: "paths"; source_id: string; target_id: string; direction: Direction });

export function searchGraph(scope: Scope, { op, ...input }: Search) {
  const base = scope.profileId ? "/api/graph" : `/api/knowledge-bases/${encodeURIComponent(scope.kbId!)}/graph`;
  const profile = scope.profileId ? { profile_id: scope.profileId, kb_ids: scope.kbId ? [scope.kbId] : undefined } : {};
  const limits = { search: [2, 50], neighbors: [1, 20], paths: [4, 50] };
  const [defaultHops, limit] = limits[op];
  const max_hops = "prefer_new_evidence" in input && input.prefer_new_evidence ? 2 : defaultHops;
  return request<Result>(`${base}/${op}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...profile, ...input, max_hops, limit }),
    // 質問の検索はサーバー側で 60 秒まで待つ。
  }, "mode" in input && input.mode === "question" ? { timeoutMs: 70_000 } : {});
}

export type Layers = { base: Result; additions: Map<string, Result>; limitReached?: boolean };

// 別の枝からも見える項目は、一方の枝を折りたたんでも残す。名前ではなく版と KB を含む ID で照合する。
export function combine({ base, additions }: Layers) {
  const nodes = new Map(base.nodes.map((n) => [n.id, n]));
  const edges = new Map(base.edges.map((e) => [e.id, e]));
  const evidence = new Map(base.evidence.map((e) => [e.id, e]));
  const source_labels = { ...base.source_labels };
  const fingerprints = { ...base.fingerprints };
  let elapsed = base.elapsed_ms;
  let truncated = base.truncated, partial = base.partial;
  // Map の走査中に末尾に加わるノードも調べる。各 ID は一度だけ走査し、枝の追加順に依存しない。
  for (const parent of nodes.keys()) {
    const branch = additions.get(parent);
    if (!branch) continue;
    for (const node of branch.nodes) nodes.set(node.id, node);
    for (const edge of branch.edges) edges.set(edge.id, edge);
    for (const item of branch.evidence) {
      evidence.set(item.id, item);
      const label = branch.source_labels?.[item.id];
      if (label) source_labels[item.id] = label;
      else delete source_labels[item.id];
    }
    Object.assign(fingerprints, branch.fingerprints);
    if (branch.elapsed_ms != null) elapsed = (elapsed ?? 0) + branch.elapsed_ms;
    truncated ||= branch.truncated;
    partial ||= branch.partial;
  }
  return { ...base, source_labels, fingerprints, elapsed_ms: elapsed, nodes: [...nodes.values()], edges: [...edges.values()], evidence: [...evidence.values()], truncated, partial };
}

export function collapse(previous: Layers, id: string): Layers {
  const additions = new Map(previous.additions);
  additions.delete(id);
  const reachable = new Set(combine({ ...previous, additions }).nodes.map((node) => node.id));
  for (const parent of additions.keys()) if (!reachable.has(parent)) additions.delete(parent);
  return { base: previous.base, additions };
}

export function expand(previous: Layers, id: string, result: Result, direction?: Direction, cursor?: string, preferNewEvidence = false): Layers {
  const versions = new Map(result.nodes.map((node) => [node.kb_id, node.build_id]));
  if (result.partial || !result.nodes.some((node) => node.id === id)
    || combine(previous).nodes.some((node) => versions.has(node.kb_id) && versions.get(node.kb_id) !== node.build_id)) {
    return { base: result, additions: new Map() };
  }
  const incoming = new Map(result.evidence.map((e) => [e.id, e]));
  function refresh(layer: Result): Result {
    // 原文が再取得されたら、以前の層も更新する。追加した枝を閉じても古い表示名を戻さない。
    const source_labels = { ...layer.source_labels };
    for (const ref of layer.evidence) {
      const current = incoming.get(ref.id);
      if (!current) continue;
      const label = result.source_labels?.[ref.id];
      if (label && ref.kb_id === current.kb_id && ref.build_id === current.build_id && ref.document_id === current.document_id &&
        ref.chunk_set_id === current.chunk_set_id && ref.chunk_id === current.chunk_id && ref.text === current.text) {
        source_labels[ref.id] = label;
      } else delete source_labels[ref.id];
    }
    return { ...layer, source_labels };
  }
  const base = refresh(previous.base);
  const additions = new Map([...previous.additions].map(([key, layer]) => [key, refresh(layer)]));
  const prior = additions.get(id);
  const branch = { ...result, expandedDirection: direction, preferNewEvidence };
  if (cursor && prior?.next_cursor === cursor && prior.expandedDirection === direction && !!prior.preferNewEvidence === preferNewEvidence) {
    const merged = combine({ base: prior, additions: new Map([[id, result]]) });
    branch.nodes = merged.nodes;
    branch.edges = merged.edges;
    branch.evidence = merged.evidence;
    branch.source_labels = merged.source_labels;
    branch.fingerprints = merged.fingerprints;
    branch.elapsed_ms = merged.elapsed_ms;
    branch.truncated = merged.truncated;
    branch.partial = merged.partial;
    branch.paths = [...prior.paths, ...result.paths];
  }
  const next = { base, additions: new Map(additions).set(id, branch) };
  const visible = combine(next).nodes;
  if (visible.length > 300) return { base, additions, limitReached: true };
  if (prior) {
    const reachable = new Set(visible.map((node) => node.id));
    for (const parent of next.additions.keys()) if (!reachable.has(parent)) next.additions.delete(parent);
  }
  return next;
}

/** 経路の検索では、先頭の経路の順に並べる。 */
export function layoutPath(strategy: Result["strategy"], paths: Result["paths"]) {
  return strategy === "traversal" ? paths[0]?.nodes : undefined;
}
