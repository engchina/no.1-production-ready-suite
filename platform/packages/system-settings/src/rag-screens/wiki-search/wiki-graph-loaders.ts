import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { WikiGraphRelation, WikiGraphRelationItem, WikiGraphTreeNode } from "../lib/api";
import { edgeKey, type WikiExpansion, type WikiGraphEdge, type WikiGraphNode, type WikiNeighbor } from "./wiki-graph-model";
import { wikiApi, type GraphDisplay, type WikiDocumentGraph, type WikiNeighborhood, type WikiRelations, type WikiScope, type WikiUnitConnection } from "./wiki-api";

/** 関係の種類（「構成」と、案内の依存・別の文書への参照の種類）。 */
export const WIKI_RELATION_KINDS: readonly WikiGraphRelation[] = ["reference", "prerequisite", "exception", "continuation", "expected_result", "warning"];

export const relationsKey = (scope: WikiScope, id: string) => ["wiki-explorer", scope, "all-relations", id] as const;
export const documentNeighborsKey = (scope: WikiScope, id: string) => ["wiki-explorer", scope, "document-neighbors", id] as const;

/*
 * 詳細（useQuery）と、選択・展開（fetchQuery）が使い回す照会。`signal` は使わない: 使うと、詳細が別の項目へ移って観測する
 * 部品がなくなったときに通信が取り消され、同じ通信を待つ fetchQuery も CancelledError で失敗する（#7151）。オフラインの保留も取り消されるので、
 * `networkMode: "always"` で保留にせず、通信の失敗として出す。
 */
export const originalQuery = (scope: WikiScope, id: string) =>
  queryOptions({ queryKey: ["wiki-explorer", scope, "original", id], queryFn: () => wikiApi.original(scope, id), staleTime: 60_000, networkMode: "always" });
export const relationsQuery = (scope: WikiScope, id: string) =>
  queryOptions({ queryKey: relationsKey(scope, id), queryFn: () => wikiApi.allRelations(scope, id), staleTime: 60_000, networkMode: "always" });

/** 単位の関係を 1 回で取り切り、同じ単位では使い回す（図と詳細で共有。#5916）。 */
export function fetchAllRelations(client: QueryClient, scope: WikiScope, id: string): Promise<WikiRelations> {
  return client.fetchQuery(relationsQuery(scope, id));
}

export function unitNode(unit: { id: string; label: string; document_id: string; document_name: string; path?: string[] }): WikiGraphNode {
  return { id: unit.id, kind: "unit", label: unit.label, document_id: unit.document_id, document_name: unit.document_name, path: unit.path };
}

export function treeNode(item: WikiGraphTreeNode): WikiGraphNode {
  const label = item.kind === "unit" ? item.label || item.summary || item.excerpt || item.id : item.label;
  return { id: item.id, kind: item.kind, label, document_id: item.document_id, document_name: item.document_name, path: item.path, excerpt: item.excerpt, page: item.page, line: item.line };
}

export function documentNode(doc: { id: string; document_id: string; name: string; reference_count?: number }): WikiGraphNode {
  return { id: doc.id, kind: "document", label: doc.name, document_id: doc.document_id, document_name: doc.name, references: doc.reference_count };
}

/** 単位の関係の行の相手（章節に当たらない参照は文書。範囲の外の参照は開けないので無し）。 */
export function relationTarget(item: WikiGraphRelationItem): WikiGraphNode | null {
  if (item.unit) return unitNode(item.unit);
  if (item.document) return documentNode({ id: item.document.document_id, document_id: item.document.document_id, name: item.document.name });
  return null;
}

/** 単位の関係の行を隣接にする（相手が範囲の外の参照は開けないので除く）。 */
export function relationNeighbors(owner: string, items: readonly WikiGraphRelationItem[], kinds?: readonly string[]): WikiNeighbor[] {
  return items.flatMap((item) => {
    const node = relationTarget(item);
    if (!node || node.id === owner || (kinds && !kinds.includes(item.relation))) return [];
    const [source, target] = item.direction === "outgoing" ? [owner, node.id] : [node.id, owner];
    return [{ node, edge: { id: edgeKey(source, item.relation, target), source, target, kind: item.relation, scope: item.scope } }];
  });
}

/** 文書の間の参照を線にする（向き・種類ごとに件数をまとめた 1 本）。 */
export function documentLinks(graph: Pick<WikiDocumentGraph, "links">): WikiGraphEdge[] {
  return graph.links.map((link) => ({
    id: edgeKey(link.source_id, link.relation, link.target_id), source: link.source_id, target: link.target_id,
    kind: link.relation, scope: "cross_document", count: link.count,
  }));
}

/** 単位の間の関係（`connections`）を線にする。 */
export function connectionEdges(links: readonly WikiUnitConnection[]): WikiGraphEdge[] {
  return links.map((link) => ({
    id: edgeKey(link.source_id, link.relation, link.target_id), source: link.source_id, target: link.target_id, kind: link.relation, scope: link.scope,
  }));
}

/** 図に順に足す候補の 1 回分（文書の一覧の 1 ページ、または検索に当たった原文とその隣の全部）。 */
export interface WikiRootPage {
  nodes: WikiGraphNode[];
  edges: WikiGraphEdge[];
  total: number;
  /** `edges` に、候補どうしの関係がすべて入っている（図を始めるときに照会し直さない）。 */
  connected: boolean;
}
export function documentRoots(graph: WikiDocumentGraph): WikiRootPage {
  return { nodes: graph.documents.map(documentNode), edges: documentLinks(graph), total: graph.total, connected: true };
}
export function hitRoots(found: WikiNeighborhood): WikiRootPage {
  const nodes = found.nodes.map((item) => ({
    ...(item.kind === "document" ? documentNode({ id: item.id, document_id: item.document_id, name: item.document_name }) : unitNode(item)),
    owner: item.owner_id ?? undefined,
  }));
  return { nodes, edges: connectionEdges(found.connections), total: nodes.length, connected: false };
}

/** 文書の参照の相手を、`page` 件ずつ最後まで読む（文書の展開で使い回す）。 */
export function fetchDocumentNeighbors(client: QueryClient, scope: WikiScope, id: string, page: number): Promise<Pick<WikiDocumentGraph, "documents" | "links">> {
  return client.fetchQuery({
    queryKey: documentNeighborsKey(scope, id),
    queryFn: async ({ signal }) => {
      const documents: WikiDocumentGraph["documents"] = [];
      const links: WikiDocumentGraph["links"] = [];
      for (let more = true; more; ) {
        const next = await wikiApi.documentGraph(scope, documents.length, page, id, signal);
        documents.push(...next.documents);
        links.push(...next.links);
        more = next.has_more && next.documents.length > 0;
      }
      return { documents, links };
    },
    staleTime: 60_000,
  });
}

function containsNeighbors(parent: string, items: readonly WikiGraphTreeNode[]): WikiNeighbor[] {
  return items.map((item) => ({ node: treeNode(item), edge: { id: edgeKey(parent, "contains", item.id), source: parent, target: item.id, kind: "contains" } }));
}

interface Loaded {
  neighbors: WikiNeighbor[];
  complete: boolean;
  total?: number;
}

/**
 * 展開元の隣接の次の分を読む。単位は関係を 1 回で取り切る。章節は構成を 1 段ずつ、文書は構成と
 * 参照でつながる文書（構成を読み終えてから）。`kinds` は「関係の種類を選んで展開」で選んだ種類。
 */
export async function loadNeighbors(client: QueryClient, scope: WikiScope, display: GraphDisplay, node: WikiGraphNode, previous: WikiExpansion | undefined, kinds?: readonly string[]): Promise<Loaded> {
  if (node.kind === "unit") {
    const relations = await fetchAllRelations(client, scope, node.id);
    const neighbors = relationNeighbors(node.id, relations.items, kinds);
    return { neighbors, complete: true, total: new Set(neighbors.map((item) => item.node.id)).size };
  }
  const wantsContains = !kinds || kinds.includes("contains");
  const loadedChildren = previous?.neighbors.filter((item) => item.edge.kind === "contains").length ?? 0;
  let neighbors: WikiNeighbor[] = [];
  // 構成は 1 段を 1 回の展開の件数ずつ読む（読み終えたかは前の展開の記録で分かる）。
  let treeComplete = !wantsContains || Boolean(previous?.complete);
  let total: number | undefined;
  if (wantsContains && !treeComplete) {
    const page = await wikiApi.tree(scope, node.document_id, node.kind === "section" ? node.id : null, loadedChildren, display.expand_nodes);
    neighbors = containsNeighbors(node.id, page.items);
    total = page.total;
    treeComplete = loadedChildren + page.items.length >= page.total || !page.items.length;
  }
  if (node.kind !== "document") return { neighbors, complete: treeComplete, total };
  const relationKinds = kinds?.filter((kind) => kind !== "contains");
  if (kinds && !relationKinds?.length) return { neighbors, complete: treeComplete, total };
  const graph = await fetchDocumentNeighbors(client, scope, node.id, display.max_nodes);
  const docs = new Map(graph.documents.map((doc) => [doc.id, documentNode(doc)]));
  const linked = documentLinks(graph).flatMap((edge) => {
    if (relationKinds && !relationKinds.includes(edge.kind)) return [];
    const other = edge.source === node.id ? edge.target : edge.source;
    const target = docs.get(other);
    return target ? [{ node: target, edge }] : [];
  });
  return { neighbors: [...neighbors, ...linked], complete: treeComplete, total: total === undefined ? undefined : total + docs.size };
}

/** 「関係の種類を選んで展開」の選択肢。単位は読み込み済みの関係にある種類（未読ならすべて）。 */
export function expandKinds(client: QueryClient, scope: WikiScope, node: WikiGraphNode | undefined): string[] {
  if (!node || node.kind === "more") return [];
  if (node.kind === "section") return [];
  if (node.kind === "document") return ["contains", ...WIKI_RELATION_KINDS];
  const cached = client.getQueryData<WikiRelations>(relationsKey(scope, node.id));
  if (!cached) return [...WIKI_RELATION_KINDS];
  return WIKI_RELATION_KINDS.filter((kind) => cached.items.some((item) => item.relation === kind && relationTarget(item)));
}
