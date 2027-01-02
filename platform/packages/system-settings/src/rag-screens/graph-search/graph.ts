import type { FileCount } from "../search/file-scope";
import type { ActiveCategoryFilters } from "../search/category-filter";
import { request, type GraphExecutedStrategy } from "../lib/api";

export type Scope = { name: string; profileId?: string; kbId?: string };
type Item = {
  id: string; kb_id: string; kb_name: string; build_id: string;
  type_id: string | null; type_name: string | null; evidence_ids: string[];
};
export type Node = Item & {
  label: string; color_role: "primary" | "detail" | "group" | "technical"; ranks: Record<string, number>;
};
export type Edge = Item & { source: string; target: string };
export type Result = {
  source_labels?: Record<string, { file_name: string | null; chunk_index: number | null }>;
  /** 展開したときの条件（枝だけが持つ）。 */
  expandedDirection?: Direction; expandedLimit?: number;
  nodes: Node[];
  edges: Edge[];
  evidence: {
    id: string; kb_id: string; build_id: string; document_id: string; chunk_set_id: string;
    chunk_id: string; element_ids: string[]; text: string;
  }[];
  paths: { nodes: string[]; edges: string[] }[];
  partial: boolean; truncated: boolean;
  /** 検索の範囲のうち、公開中の Graph が無いナレッジベース（#7672）。 */
  unbuilt_kb_ids?: string[];
  /** 件数で切る前の数（全体の表示はエンティティ、隣は起点を除く数、名前の検索は当たり）。 */
  total?: number | null;
  /** 続きを出すときに渡す `limit`。無ければ、全部を出したか上限に達している。 */
  next_limit?: number | null;
  /** 図に同時に出せる数（サーバーの設定）。 */
  max_nodes: number;
  strategy: GraphExecutedStrategy;
  /** 質問に近い順の原文の ID（`evidence` にある）。 */
  sources?: string[];
  /** 検索に当たったファイル（選んでいないものも含む）。検索だけが返す。 */
  files?: FileCount[];
  /** 名前で探したときに当たったエンティティ。ほかの `nodes` は、つながる相手。 */
  hits?: string[];
};

export type Direction = "both" | "out" | "in";
export type Search = { limit?: number } & (
  | { op: "search"; mode: "question" | "browse"; question: string; document_ids?: string[]; filters?: ActiveCategoryFilters }
  | { op: "neighbors"; node_id: string; direction: Direction }
  | { op: "paths"; source_id: string; target_id: string; direction: Direction });

export function searchGraph(scope: Scope, { op, ...input }: Search) {
  const base = scope.profileId ? "/api/graph" : `/api/knowledge-bases/${encodeURIComponent(scope.kbId!)}/graph`;
  const profile = scope.profileId ? { profile_id: scope.profileId, kb_ids: scope.kbId ? [scope.kbId] : undefined } : {};
  const max_hops = { search: 2, neighbors: 1, paths: 4 }[op];
  return request<Result>(`${base}/${op}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...profile, ...input, max_hops }),
    // 質問の検索はサーバー側で 60 秒まで待つ。
  }, "mode" in input && input.mode === "question" ? { timeoutMs: 70_000 } : {});
}

/** 公開中の Graph のエンティティを名前で探す（図に出ていないものも含む）。 */
export function findGraph(kbId: string, name: string, limit: number | undefined, signal: AbortSignal) {
  return request<Result>(`/api/knowledge-bases/${encodeURIComponent(kbId)}/graph/find`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, limit }), signal,
  });
}

/** 図の元になる結果に、展開した枝（起点の ID ごと）と、名前で探して足した分を重ねる。`removed` は「図から外す」で外したもの。 */
export type Layers = { base: Result; additions: Map<string, Result>; found?: Result; removed?: ReadonlySet<string> };

/** 結果を ID で重ねる。名前ではなく版と KB を含む ID で照合する。 */
function stack(base: Result) {
  const nodes = new Map(base.nodes.map((n) => [n.id, n]));
  const edges = new Map(base.edges.map((e) => [e.id, e]));
  const evidence = new Map(base.evidence.map((e) => [e.id, e]));
  const source_labels = { ...base.source_labels };
  let { truncated, partial } = base;
  return {
    nodes,
    add(layer: Result) {
      for (const node of layer.nodes) nodes.set(node.id, node);
      for (const edge of layer.edges) edges.set(edge.id, edge);
      for (const item of layer.evidence) {
        evidence.set(item.id, item);
        const label = layer.source_labels?.[item.id];
        if (label) source_labels[item.id] = label;
        else delete source_labels[item.id];
      }
      truncated ||= layer.truncated;
      partial ||= layer.partial;
    },
    result: () => ({ ...base, source_labels, nodes: [...nodes.values()], edges: [...edges.values()], evidence: [...evidence.values()], truncated, partial }),
  };
}

// 別の枝からも見える項目は、一方の枝を折りたたんでも残す。
export function combine({ base, additions, found }: Layers) {
  const { nodes, add, result } = stack(base);
  const hits = new Set(found?.hits);
  for (const node of found?.nodes ?? []) if (hits.has(node.id)) nodes.set(node.id, node);
  // Map の走査中に末尾に加わるノードも調べる。各 ID は一度だけ走査し、枝の追加順に依存しない。
  for (const parent of nodes.keys()) {
    const branch = additions.get(parent);
    if (branch) add(branch);
  }
  if (found) {
    // 名前で探した分は、当たりと、いま図にあるものとの関係だけを出す。
    const shown = found.nodes.filter((n) => hits.has(n.id));
    const links = found.edges.filter((e) => nodes.has(e.source) && nodes.has(e.target));
    const refs = new Set([...shown, ...links].flatMap((item) => item.evidence_ids));
    add({ ...found, nodes: shown, edges: links, evidence: found.evidence.filter((ref) => refs.has(ref.id)) });
  }
  return result();
}

/** 図に出すノード。外したものは、上限の件数にも数えない。 */
export function visible(layers: Layers) {
  return combine(layers).nodes.filter((node) => !layers.removed?.has(node.id));
}

export function hide(layers: Layers, ids: readonly string[]): Layers {
  return { ...layers, removed: new Set([...layers.removed ?? [], ...ids]) };
}

/** 外したものを戻す。上限に入りきらない分は外したまま残す。 */
export function restore(layers: Layers): Layers {
  return fitted(layers, { ...layers, removed: undefined });
}

export function collapse(layers: Layers, id: string): Layers {
  const additions = new Map(layers.additions);
  additions.delete(id);
  return { ...layers, additions: reachable({ ...layers, additions }) };
}

/** 名前で探して足した分を外す。 */
export function clearFound(layers: Layers): Layers {
  const next = { ...layers, found: undefined };
  return { ...next, additions: reachable(next) };
}

/** 起点が図から消えた枝を捨てる。 */
function reachable(layers: Layers) {
  const shown = new Set(combine(layers).nodes.map((node) => node.id));
  return new Map([...layers.additions].filter(([parent]) => shown.has(parent)));
}

/** 公開中の版が替わったか。別の版の項目は 1 つの図に混ぜない。 */
function republished(previous: Layers, result: Result) {
  const versions = new Map(result.nodes.map((node) => [node.kb_id, node.build_id]));
  return combine(previous).nodes.some((node) => versions.has(node.kb_id) && versions.get(node.kb_id) !== node.build_id);
}

/** 原文が再取得されたら、以前の層も更新する。追加した枝を閉じても古い表示名を戻さない。 */
function refresh(layer: Result, result: Result): Result {
  const incoming = new Map(result.evidence.map((e) => [e.id, e]));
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
function refreshed({ base, additions, found, removed }: Layers, result: Result): Layers {
  return {
    removed, base: refresh(base, result), found: found && refresh(found, result),
    additions: new Map([...additions].map(([key, layer]) => [key, refresh(layer, result)])),
  };
}

/** 前から出ているものを残し、上限までの空きの分だけ足す。足せなかった分は、空いた後に同じ件数の要求で足せるようにする。 */
function fitted(previous: Layers, next: Layers): Layers {
  const shown = new Set(visible(previous).map((node) => node.id));
  const nodes = visible(next);
  const fresh = nodes.filter((node) => !shown.has(node.id)).map((node) => node.id);
  const over = new Set(fresh.slice(Math.max(0, next.base.max_nodes - nodes.length + fresh.length)));
  if (!over.size) return { ...next, additions: reachable(next) };
  // 外してあったものは外したままにし、新しく来たものは層から除く。
  const known = new Set(combine(previous).nodes.map((node) => node.id));
  const removed = new Set([...next.removed ?? [], ...[...over].filter((id) => known.has(id))]);
  const dropped = new Set([...over].filter((id) => !known.has(id)));
  const trim = (layer: Result, again: number | null | undefined): Result => layer.nodes.some((node) => dropped.has(node.id)) ? {
    ...layer, next_limit: again,
    nodes: layer.nodes.filter((node) => !dropped.has(node.id)),
    edges: layer.edges.filter((edge) => !dropped.has(edge.source) && !dropped.has(edge.target)),
    paths: layer.paths.filter((path) => !path.nodes.some((id) => dropped.has(id))),
  } : layer;
  const layers = {
    removed, base: trim(next.base, previous.base.next_limit),
    additions: new Map([...next.additions].map(([id, branch]) => [id, trim(branch, branch.nodes.length - 1)])),
    found: next.found && { ...next.found, hits: next.found.hits?.filter((id) => !dropped.has(id)) },
  };
  return { ...layers, additions: reachable(layers) };
}

/** 件数を増やした同じ検索の結果に替える。展開した枝は残す。版が替わっていれば undefined（図を作り直す）。 */
export function grow(previous: Layers, result: Result): Layers | undefined {
  if (republished(previous, result)) return undefined;
  const old = refreshed(previous, result);
  return fitted(old, { ...old, base: result });
}

/** 隣を足す。起点が見つからない（版が替わったなど）ときは undefined（図を作り直す）。 */
export function expand(previous: Layers, id: string, result: Result, direction?: Direction, limit?: number): Layers | undefined {
  if (!result.nodes.some((node) => node.id === id) || republished(previous, result)) return undefined;
  const old = refreshed(previous, result);
  const branch = { ...result, expandedDirection: direction, expandedLimit: limit };
  return fitted(old, { ...old, additions: new Map(old.additions).set(id, branch) });
}

/** 名前で探した結果を足す。前に足した分も残し、移る先（`focus`）は外してあっても戻す。版が替わっていれば undefined。 */
export function addFound(previous: Layers, result: Result, focus?: string): Layers | undefined {
  if (republished(previous, result)) return undefined;
  const old = refreshed(previous, result);
  // 当たりの相手だった項目も、あとで図に出たときに関係を引けるように残す。
  const merged = stack(old.found ?? result);
  merged.add(result);
  const hits = [...new Set([...old.found?.hits ?? [], ...result.hits ?? []])];
  const removed = new Set([...old.removed ?? []].filter((id) => id !== focus));
  return fitted(old, { ...old, removed, found: { ...merged.result(), hits } });
}

/** 経路の検索では、先頭の経路の順に並べる。 */
export function layoutPath(strategy: Result["strategy"], paths: Result["paths"]) {
  return strategy === "traversal" ? paths[0]?.nodes : undefined;
}
