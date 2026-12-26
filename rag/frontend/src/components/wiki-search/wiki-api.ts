import type { FileCount } from "@/components/search/file-scope";
import type { ActiveCategoryFilters } from "@/components/search/category-filter";
import { passagePageLabel } from "@production-ready/ui";
import {
  request,
  type TraceSnapshotData,
  type RetrievedChunk,
  type WikiGraphOverview,
  type WikiGraphRelation,
  type WikiGraphRelationItem,
  type WikiGraphSearchItem,
  type WikiGraphTreePage,
  type WikiGraphUnitRef,
  type WikiGraphLocation,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import { openSseStream, readSseStream, streamError, type SearchStreamErrorPayload } from "@/lib/search-stream";

export type WikiScope = { kind: "profile" | "kb"; id: string; kb?: string };
/** 図に出すノードの数（共通の設定 `PLATFORM_GRAPH_DISPLAY_*`。最初・1 回に足す数・図の上限）。 */
export interface GraphDisplay {
  initial_nodes: number;
  expand_nodes: number;
  max_nodes: number;
}
export type WikiKb = { id: string; name: string };
export type WikiHit = WikiGraphSearchItem & {
  knowledge_base_ids: string[];
  vector_rank: number | null;
  keyword_rank: number | null;
  excerpt?: string;
  relation_count?: number;
};
export interface WikiOriginal extends WikiGraphUnitRef {
  parent_id: string | null;
  chunks: RetrievedChunk[];
  context: string;
  possible_questions: string[];
  unresolved: string[];
}
export type WikiDirection = WikiGraphRelationItem["direction"];
export interface WikiDirectedGroup {
  relation: WikiGraphRelation;
  direction: WikiDirection;
  count: number;
  neighbor_count: number;
}
export interface WikiRelations {
  groups?: WikiDirectedGroup[];
  connections?: { source_id: string; target_id: string; relation: WikiGraphRelation }[];
  preview: WikiGraphRelationItem[];
  items: WikiGraphRelationItem[];
  counts: Partial<Record<WikiGraphRelation, number>>;
  total: number;
  has_more: boolean;
}
export interface WikiDocumentGraph {
  documents: (WikiGraphOverview["documents"][number] & { reference_count: number })[];
  links: { source_id: string; target_id: string; relation: WikiGraphRelation; count: number }[];
  total: number;
  offset: number;
  has_more: boolean;
}
export interface WikiUnitConnection {
  source_id: string;
  target_id: string;
  relation: WikiGraphRelation;
  scope: WikiGraphRelationItem["scope"];
}
/** 検索に当たった原文とその直接の隣（図に出す順。`owner_id` は隣を連れてきた原文。#7177）。 */
export interface WikiNeighborhood {
  nodes: (WikiGraphUnitRef & { kind: "unit" | "document"; owner_id: string | null })[];
  connections: WikiUnitConnection[];
}
/** 単位の関係を 1 回の要求で読む数（backend の上限）。超える分は続けて読む。 */
export const WIKI_RELATIONS_LIMIT = 500;
function scopePath(scope: WikiScope, path: string, params: Record<string, string> = {}) {
  const id = encodeURIComponent(scope.id);
  const base =
    scope.kind === "profile" ? `/api/wiki-search/profiles/${id}` : `/api/knowledge-bases/${id}/wiki/explore`;
  const query = new URLSearchParams(params);
  if (scope.kb && scope.kind === "profile") query.set("kb", scope.kb);
  return `${base}/${path}?${query}`;
}
function get<T>(scope: WikiScope, path: string, params: Record<string, string> = {}, signal?: AbortSignal) {
  return request<T>(scopePath(scope, path, params), { signal });
}
function post<T>(scope: WikiScope, path: string, body: unknown, signal?: AbortSignal) {
  return request<T>(scopePath(scope, path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
}
/** 検索を絞るファイルと分類。 */
export type WikiNarrow = { documents?: readonly string[]; categories?: ActiveCategoryFilters };
/** 検索の要求。質問が長くても URL の長さの上限に当たらないよう、本文で送る（#7195）。 */
function searchBody(question: string, offset: number, limit: number, narrow: WikiNarrow = {}) {
  return { question, offset, limit, document_ids: narrow.documents ?? [], filters: narrow.categories ?? {} };
}
export interface WikiHits {
  items: WikiHit[];
  total: number;
  /** 当たった原文の全部（関連の高い順。一覧のページに関係なく同じ）。 */
  hit_ids: string[];
  /** 候補がこの件数で切れたとき、その件数。 */
  candidate_limit: number | null;
  /** 当たったファイル（選んでいないものも含む）。 */
  files: FileCount[];
  run_id?: string | null;
}
export const wikiApi = {
  scope: (s: WikiScope, signal?: AbortSignal) => get<{ knowledge_bases: WikiKb[]; file_limit?: number; graph_display: GraphDisplay }>(s, "scope", {}, signal),
  /** ページ送り・図内検索・ナレッジベース詳細の読み出し（実行履歴に残さない）。 */
  hits: (s: WikiScope, q: string, offset: number, limit: number, signal?: AbortSignal, narrow?: WikiNarrow) =>
    post<WikiHits>(s, "search", searchBody(q, offset, limit, narrow), signal),
  /**
   * 検索ボタンの 1 回（実行履歴に残す。#6128）。配信の最初に実行の id（`onRun`）が届き、画面はその id で処理の経過を
   * 読む（RAG 検索と同じ仕組み。#6247）。結果は配信の `result`。
   */
  recordedHits: async (s: WikiScope, q: string, offset: number, limit: number, onRun: (runId: string) => void, narrow?: WikiNarrow): Promise<WikiHits> => {
    const path = scopePath(s, "search/stream");
    const res = await openSseStream("POST", path, { body: JSON.stringify(searchBody(q, offset, limit, narrow)) });
    let hits: WikiHits | null = null;
    const outcome = await readSseStream<"done" | (SearchStreamErrorPayload & { status?: number })>(
      res,
      { method: "POST", path: path.split("?")[0] },
      (event, payload) => {
        if (event === "run") {
          const id = (payload as { trace_id?: unknown } | null)?.trace_id;
          if (typeof id === "string" && id) onRun(id);
        } else if (event === "result") hits = payload as WikiHits;
        else if (event === "done") return "done";
        else if (event === "error") return (payload && typeof payload === "object" ? payload : {}) as SearchStreamErrorPayload;
        return null;
      },
    );
    if (outcome === "done" && hits) return hits;
    throw streamError(outcome === "done" ? null : outcome, res.headers.get("X-Request-ID") ?? undefined);
  },
  /** Wiki 検索の実行の処理の経過（実行中は表を実行の id で引く。#6247）。 */
  runTrace: (runId: string, signal?: AbortSignal) =>
    request<TraceSnapshotData>(`/api/wiki-search/runs/${encodeURIComponent(runId)}/trace`, { signal }),
  tree: (
    s: WikiScope,
    doc: string,
    parent: string | null,
    offset: number,
    limit: number,
    signal?: AbortSignal,
  ) =>
    get<WikiGraphTreePage>(
      s,
      `documents/${encodeURIComponent(doc)}/tree`,
      { ...(parent ? { parent } : {}), offset: String(offset), limit: String(limit) },
      signal,
    ),
  original: (s: WikiScope, id: string, signal?: AbortSignal) =>
    get<WikiOriginal>(s, `units/${encodeURIComponent(id)}`, {}, signal),
  relations: (
    s: WikiScope,
    id: string,
    group: WikiGraphRelation | "",
    offset: number,
    limit: number,
    signal?: AbortSignal,
    direction?: WikiDirection,
  ) =>
    get<WikiRelations>(
      s,
      `units/${encodeURIComponent(id)}/relations`,
      { ...(group ? { relation: group } : {}), ...(direction ? { direction } : {}), offset: String(offset), limit: String(limit) },
      signal,
    ),
  allRelations: async (s: WikiScope, id: string): Promise<WikiRelations> => {
    const first = await wikiApi.relations(s, id, "", 0, WIKI_RELATIONS_LIMIT);
    const items = [...first.items];
    for (let more = first.has_more; more; ) {
      const next = await wikiApi.relations(s, id, "", items.length, WIKI_RELATIONS_LIMIT);
      items.push(...next.items);
      more = next.has_more && next.items.length > 0;
    }
    return { ...first, items, has_more: false };
  },
  documentGraph: (s: WikiScope, offset: number, limit: number, document?: string, signal?: AbortSignal) =>
    get<WikiDocumentGraph>(s, "document-graph", { offset: String(offset), limit: String(limit), ...(document ? { document } : {}) }, signal),
  neighborhood: (s: WikiScope, ids: readonly string[], signal?: AbortSignal) =>
    post<WikiNeighborhood>(s, "neighborhood", { unit_ids: ids }, signal),
  /** 図にある原文の間の関係と、文書の間の参照。 */
  connections: (s: WikiScope, units: readonly string[], documents: readonly string[] = []) =>
    post<{ connections: WikiUnitConnection[]; document_links: WikiDocumentGraph["links"] }>(s, "connections", { unit_ids: units, document_ids: documents }),
  locate: (s: WikiScope, document: string, node: string, signal?: AbortSignal) =>
    get<WikiGraphLocation>(s, `documents/${encodeURIComponent(document)}/locate`, { node }, signal),
};

export function sourceLocation(chunk: RetrievedChunk | undefined, fallback: string): string {
  if (!chunk) return fallback;
  const page = passagePageLabel(chunk);
  if (page) return page;
  const metadata = chunk.metadata;
  const locator = metadata.source_locator;
  const m =
    locator && typeof locator === "object"
      ? { ...metadata, ...(locator as Record<string, unknown>) }
      : metadata;
  const from = Number(m.source_line_start ?? m.line_start ?? m.row_start);
  const to = Number(m.source_line_end ?? m.line_end ?? m.row_end);
  if (from > 0) {
    return t("wiki.search.lines", { range: to > from ? `${from}–${to}` : String(from) });
  }
  return String(m.xml_tree_citation_label || fallback);
}
