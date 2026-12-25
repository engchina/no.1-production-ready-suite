import type { FileCount } from "@/components/search/file-scope";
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
export interface SourceRef {
  unit_id: string;
  source_hash: string;
}
export interface WikiPick {
  id: string;
  name: string;
  location: string;
  fullLocation?: string;
  /** 原文の名前と文書（関係図の節点に使う。#5981）。 */
  label?: string;
  documentId?: string;
  source: SourceRef;
}
export interface WikiOriginal extends WikiGraphUnitRef {
  parent_id: string | null;
  source: SourceRef;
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
/** 選んだ原文（とその文書の先頭の chunk）だけを根拠にする（only。既定）か、通常の検索の結果に足す（mix）か（#5981）。 */
export type WikiSourceMode = "only" | "mix";
/** チャットの「Wiki 検索に戻る」で戻ったことを示す遷移の state（選んだ原文を戻す。#6132）。 */
export const WIKI_RETURN_STATE = "wikiReturn";

export interface WikiDraft {
  knowledgeBaseId?: string;
  profileId: string;
  items: WikiPick[];
  /** 一度に選べる原文の上限（backend の `selection_limit`）。 */
  selectionLimit?: number;
  mode?: WikiSourceMode;
  /** 原文を選んだ Wiki 検索の実行（実行履歴の run id。チャットの実行に残す。#6128）。 */
  runId?: string;
}
export function isWikiDraft(value: unknown): value is WikiDraft {
  if (
    !value ||
    typeof value !== "object" ||
    !("profileId" in value) ||
    typeof value.profileId !== "string" ||
    ("knowledgeBaseId" in value && typeof value.knowledgeBaseId !== "string") ||
    ("selectionLimit" in value && value.selectionLimit !== undefined && !validLimit(value.selectionLimit)) ||
    ("mode" in value && value.mode !== undefined && value.mode !== "only" && value.mode !== "mix") ||
    ("runId" in value && value.runId !== undefined && typeof value.runId !== "string") ||
    !("items" in value) ||
    !Array.isArray(value.items)
  )
    return false;
  return value.items.every(
    (item) =>
      item &&
      typeof item.id === "string" &&
      typeof item.name === "string" &&
      typeof item.location === "string" &&
      (item.fullLocation === undefined || typeof item.fullLocation === "string") &&
      (item.label === undefined || typeof item.label === "string") &&
      (item.documentId === undefined || typeof item.documentId === "string") &&
      item.source?.unit_id === item.id &&
      typeof item.source.source_hash === "string",
  );
}
/** 一度に選べる原文の上限の予備の値（backend の `selection_limit` が応答に無いとき。#5981）。 */
export const WIKI_SELECTION_LIMIT_FALLBACK = 10;
function validLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
/** backend が返した上限（無い・不正なら予備の値）。 */
export function wikiSelectionLimit(value: unknown): number {
  return validLimit(value) ? value : WIKI_SELECTION_LIMIT_FALLBACK;
}
function scopePath(scope: WikiScope, path: string, params: Record<string, string> = {}, documents: readonly string[] = []) {
  const id = encodeURIComponent(scope.id);
  const base =
    scope.kind === "profile" ? `/api/wiki-search/profiles/${id}` : `/api/knowledge-bases/${id}/wiki/explore`;
  const query = new URLSearchParams(params);
  if (scope.kb && scope.kind === "profile") query.set("kb", scope.kb);
  for (const id of documents) query.append("document", id);
  return `${base}/${path}?${query}`;
}
function get<T>(scope: WikiScope, path: string, params: Record<string, string> = {}, signal?: AbortSignal) {
  return request<T>(scopePath(scope, path, params), { signal });
}
function post<T>(scope: WikiScope, path: string, body: unknown, signal?: AbortSignal) {
  return request<T>(scopePath(scope, path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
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
  scope: (s: WikiScope, signal?: AbortSignal) => get<{ knowledge_bases: WikiKb[]; selection_limit?: number; file_limit?: number; graph_display: GraphDisplay }>(s, "scope", {}, signal),
  /** ページ送り・図内検索・ナレッジベース詳細の読み出し（実行履歴に残さない）。 */
  hits: (s: WikiScope, q: string, offset: number, limit: number, signal?: AbortSignal, documents?: readonly string[]) =>
    request<WikiHits>(scopePath(s, "search", { q, offset: String(offset), limit: String(limit) }, documents), { signal }),
  /**
   * 検索ボタンの 1 回（実行履歴に残す。#6128）。配信の最初に実行の id（`onRun`）が届き、画面はその id で処理の経過を
   * 読む（RAG 検索と同じ仕組み。#6247）。結果は配信の `result`。
   */
  recordedHits: async (s: WikiScope, q: string, offset: number, limit: number, onRun: (runId: string) => void, documents?: readonly string[]): Promise<WikiHits> => {
    const path = scopePath(s, "search/stream", { q, offset: String(offset), limit: String(limit) }, documents);
    const res = await openSseStream("GET", path);
    let hits: WikiHits | null = null;
    const outcome = await readSseStream<"done" | (SearchStreamErrorPayload & { status?: number })>(
      res,
      // エラーの表示に質問（query string）を出さない。
      { method: "GET", path: path.split("?")[0] },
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

function sourcePosition(chunk: RetrievedChunk | undefined, fallback: string) {
  if (!chunk) return { short: fallback, full: fallback };
  const page = passagePageLabel(chunk);
  if (page) return { short: page, full: page };
  const metadata = chunk.metadata;
  const locator = metadata.source_locator;
  const m =
    locator && typeof locator === "object"
      ? { ...metadata, ...(locator as Record<string, unknown>) }
      : metadata;
  const from = Number(m.source_line_start ?? m.line_start ?? m.row_start);
  const to = Number(m.source_line_end ?? m.line_end ?? m.row_end);
  if (from > 0) {
    const lines = t("wiki.search.lines", { range: to > from ? `${from}–${to}` : String(from) });
    return { short: lines, full: lines };
  }
  const citation = String(m.xml_tree_citation_label || fallback);
  return { short: fallback || citation, full: citation };
}
export function sourceLocation(chunk: RetrievedChunk | undefined, fallback: string): string {
  return sourcePosition(chunk, fallback).full;
}
export function sourcePick(original: WikiOriginal): WikiPick {
  const location = sourcePosition(original.chunks[0], original.label);
  const path = original.path;
  return {
    id: original.id,
    name: original.document_name,
    label: original.label,
    documentId: original.document_id,
    source: original.source,
    location: location.short,
    fullLocation: (path.at(-1) === location.full ? path : [...path, location.full]).join(" › "),
  };
}
