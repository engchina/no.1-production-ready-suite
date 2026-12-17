import { request, type GraphExecutedStrategy, type GraphRequestedStrategy, type GraphFallbackReason } from "@/lib/api";

export type Scope = { answerLimit?: number; name: string; selectAi?: boolean; planKbId?: string; vector?: boolean; profileId?: string; kbId?: string };
type Item = {
  id: string; kb_id: string; kb_name: string; build_id: string;
  type_id: string | null; type_name: string | null; evidence_ids: string[];
};
export type Node = Item & {
  label: string; color_role: "primary" | "detail" | "group" | "technical"; ranks: Record<string, number>;
};
export type Edge = Item & { directed?: boolean; manual?: boolean; same_identity?: boolean; peer_kb_id?: string | null; peer_build_id?: string | null; source: string; target: string };
type Span = { source_id: string; start: number; end: number };
export type Result = {
  source_labels?: Record<string, { file_name: string | null; chunk_index: number | null }>;
  assessments?: Record<string, { status: "verified" | "unverified"; condition: Span | null }>;
  description_ranges?: Record<string, Span>;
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
  fallback_reason?: GraphFallbackReason | null;
};
export function publishedDescription(result: Result, item: Item) {
  return quote(result, item, result.description_ranges?.[item.id]);
}

export function publishedAssessment(result: Result, edge: Edge) {
  const record = result.assessments?.[edge.id];
  if (!record || result.partial || edge.same_identity || !["verified", "unverified"].includes(record.status)) return;
  if (!edge.evidence_ids.some((id) => result.evidence.some((ref) => ref.id === id
    && ref.kb_id === edge.kb_id && ref.build_id === edge.build_id))) return;
  if (record.condition === null) return { status: record.status, condition: null };
  const condition = quote(result, edge, record.condition);
  return condition && { status: record.status, condition };
}

function quote(result: Result, item: Item, span?: Span) {
  if (!span || result.partial || !item.evidence_ids.includes(span.source_id)) return;
  const source = result.evidence.find((e) => e.id === span.source_id);
  if (!source || source.kb_id !== item.kb_id || source.build_id !== item.build_id) return;
  const { start, end } = span;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return;
  const chars = Array.from(source.text);
  if (end > chars.length) return;
  return { before: chars.slice(0, start).join(""), text: chars.slice(start, end).join(""), after: chars.slice(end).join(""), source };
}

export type Direction = "both" | "out" | "in";
export type Search = { cursor?: string } & (
  | { op: "search"; alias_document_id?: string; mode: "question" | "entity" | "browse"; question: string; strategy: GraphRequestedStrategy }
  | { op: "neighbors"; node_id: string; direction: Direction; prefer_new_evidence?: true }
  | { op: "paths"; source_id: string; target_id: string; direction: Direction });

export type Start = { select_ai_start_id: string; select_ai_start_token: string };
type Response = Result & { select_ai_start_ids?: string[]; select_ai_start_token?: string | null };

export function searchGraph(scope: Scope, { op, ...input }: Search, start?: Start) {
  const base = scope.profileId ? "/api/graph" : `/api/knowledge-bases/${encodeURIComponent(scope.kbId!)}/graph`;
  const kb = "strategy" in input && input.strategy === "select_ai" ? scope.planKbId : scope.kbId;
  const profile = scope.profileId ? { profile_id: scope.profileId, kb_ids: kb ? [kb] : undefined } : {};
  const limits = { search: [2, 50], neighbors: [1, 20], paths: [4, 50] };
  const [defaultHops, limit] = limits[op];
  const max_hops = "prefer_new_evidence" in input && input.prefer_new_evidence ? 2 : defaultHops;
  return request<Response>(`${base}/${op}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...profile, ...input, ...start, max_hops, limit }),
  }, "strategy" in input && ["vector", "hybrid", "select_ai"].includes(input.strategy) ? { timeoutMs: 270_000 } : {});
}

export type Layers = { base: Result; additions: Map<string, Result>; limitReached?: boolean };

// 別の枝からも見える項目は、一方の枝を折りたたんでも残す。名前ではなく版と KB を含む ID で照合する。
export function combine({ base, additions }: Layers) {
  const nodes = new Map(base.nodes.map((n) => [n.id, n]));
  const edges = new Map(base.edges.map((e) => [e.id, e]));
  const evidence = new Map(base.evidence.map((e) => [e.id, e]));
  const source_labels = { ...base.source_labels };
  const fingerprints = { ...base.fingerprints };
  const description_ranges = { ...base.description_ranges };
  const assessments = { ...base.assessments };
  const owners = new Map([...Object.keys(description_ranges), ...Object.keys(assessments)].map((key) => [key, base]));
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
    for (const item of [...branch.nodes, ...branch.edges]) {
      const review = branch.assessments?.[item.id];
      if (review) {
        assessments[item.id] = review;
        owners.set(item.id, branch);
      } else delete assessments[item.id];
      const span = branch.description_ranges?.[item.id];
      if (span) {
        description_ranges[item.id] = span;
        owners.set(item.id, branch);
      } else delete description_ranges[item.id];
    }
    Object.assign(fingerprints, branch.fingerprints);
    if (branch.elapsed_ms != null) elapsed = (elapsed ?? 0) + branch.elapsed_ms;
    truncated ||= branch.truncated;
    partial ||= branch.partial;
  }
  // 別の枝で同じ原文 ID の内容が変わったとき、古い位置で切り出さない。
  for (const [key, span] of Object.entries(description_ranges)) {
    const source = owners.get(key)?.evidence.find((ref) => ref.id === span.source_id);
    if (!source || evidence.get(span.source_id)?.text !== source.text) delete description_ranges[key];
  }
  for (const id of Object.keys(assessments)) {
    const layer = owners.get(id);
    const edge = edges.get(id);
    if (!layer || !edge || [edge.source, edge.target].some((key) =>
      layer.fingerprints?.[key] !== fingerprints[key]) || edge.evidence_ids.some((key) =>
      layer.evidence.find((ref) => ref.id === key)?.text !== evidence.get(key)?.text)) delete assessments[id];
  }
  return { ...base, source_labels, assessments, description_ranges, fingerprints, elapsed_ms: elapsed, nodes: [...nodes.values()], edges: [...edges.values()], evidence: [...evidence.values()], truncated, partial };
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
  // 説明位置は項目の照合値には含まれない。折りたたんだときも以前の位置を復活させない。
  const updated = new Set([...result.nodes, ...result.edges].map((item) => item.id));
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
    const assessments = { ...layer.assessments };
    for (const key of Object.keys(assessments)) {
      // 片方向の展開では端点しか返らないことがある。以前の枝を閉じても訂正前の確認を戻さない。
      const edge = layer.edges.find((e) => e.id === key);
      const changed = !edge || [edge.source, edge.target].some((id) =>
        updated.has(id) && (!result.fingerprints?.[id] || result.fingerprints[id] !== layer.fingerprints?.[id]))
        || edge.evidence_ids.some((id) =>
          incoming.has(id) && layer.evidence.find((ref) => ref.id === id)?.text !== incoming.get(id)?.text);
      if (changed) delete assessments[key];
      else if (updated.has(key)) {
        const next = result.assessments?.[key];
        if (next && result.fingerprints?.[key] && result.fingerprints[key] === layer.fingerprints?.[key]) assessments[key] = next;
        else delete assessments[key];
      }
    }
    const ranges = { ...layer.description_ranges };
    for (const [key, span] of Object.entries(ranges)) {
      const text = incoming.get(span.source_id)?.text;
      if (text !== undefined && layer.evidence.find((e) => e.id === span.source_id)?.text !== text) {
        delete ranges[key];
      } else if (updated.has(key)) {
        const next = result.description_ranges?.[key];
        if (next && result.fingerprints?.[key] && result.fingerprints[key] === layer.fingerprints?.[key]) ranges[key] = next;
        else delete ranges[key];
      }
    }
    return { ...layer, source_labels, assessments, description_ranges: ranges };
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
    branch.description_ranges = merged.description_ranges;
    branch.assessments = merged.assessments;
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

// Select AI のたどった経路には途中までの区間も含まれる。同じ長さなら返却順を保つ。
export function layoutPath(strategy: Result["strategy"], paths: Result["paths"], edges: Edge[]) {
  if (strategy === "traversal") return paths[0]?.nodes;
  if (strategy !== "select_ai") return undefined;
  const visible = new Map(edges.map((edge) => [edge.id, edge]));
  let longest: string[] | undefined;
  for (const { nodes, edges: ids } of paths) {
    if (nodes.length <= (longest?.length ?? 1) || ids.length !== nodes.length - 1 ||
      new Set(nodes).size !== nodes.length) continue;
    if (ids.every((id, i) => {
      const edge = visible.get(id);
      return edge && ((edge.source === nodes[i] && edge.target === nodes[i + 1]) ||
        (edge.target === nodes[i] && edge.source === nodes[i + 1]));
    })) longest = nodes;
  }
  return longest;
}
