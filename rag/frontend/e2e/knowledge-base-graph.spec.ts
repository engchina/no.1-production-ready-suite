import { seedVisualLayout, stabilizeGraph, visualOptions, visualViewport, waitForGraphViewport } from "../../../platform/packages/ui/e2e/visual-cases";
import { expect, test, type Locator, type Page, type TestInfo } from "./fixtures/test";
import {
  apiEnvelope as ok,
  dbUser,
  expectNoPageOverflow,
  inspectorLayout,
  mockLocalAuth,
  selectSearchAnswerProfile,
} from "./_helpers";
import { mockTraceApi, ragSpan, savedSpanProgress, type SavedSpan } from "./_chat-progress";

// Wiki の図（Cytoscape の共有画布。#5922）。画布の中は canvas なので、描いた数・縮尺・全体が収まっているか・
// 辺の文字の出し方は画布の属性（data-graph-nodes / data-graph-edges / data-graph-zoom / data-graph-contained /
// data-graph-edge-labels）で、操作はキーボードと一覧・詳細で確かめる。

const nullIngestion = {
  preprocess_profile: null,
  parser_adapter_backend: null,
  parser_docling_enabled: null,
  parser_unstructured_enabled: null,
  chunking_strategy: null,
  chunk_size: null,
  chunk_overlap: null,
  chunk_min_chars: null,
  chunk_context_header_enabled: null,
  field_extraction_enabled: null,
  vision_enabled: null,
  navigation_summary_enabled: null,
  auto_parse_after_preprocess_enabled: null,
  auto_chunk_after_extract_enabled: null,
  auto_index_after_chunk_enabled: null,
};
const DISPLAY = { initial_nodes: 300, expand_nodes: 100, max_nodes: 1000 };
const kbDetail = {
  id: "kb-1",
  name: "合成のナレッジベース",
  description: "合成の説明",
  status: "ACTIVE",
  default_search_mode: "hybrid",
  document_count: 30,
  indexed_document_count: 30,
  error_document_count: 0,
  searchable_chunk_count: 10,
  created_at: "2026-06-15T00:00:00Z",
  updated_at: "2026-06-15T00:00:00Z",
  archived_at: null,
  retrieval_config: {},
  adapter_config: { version: 1, ingestion: nullIngestion, query: { guardrail_policy: null } },
};

const files = Array.from({ length: 30 }, (_, i) => ({
  id: "doc-" + i,
  document_id: "doc-" + i,
  name: "合成資料 " + String(i + 1).padStart(2, "0") + (i === 1 ? "_" + "Reference".repeat(8) : "") + ".md",
}));
const kbs = [
  { id: "kb-1", name: "ナレッジベース A" },
  { id: "kb-2", name: "ナレッジベース B" },
];
const profiles = ["A", "B"].map((n, i) => ({
  id: "p" + i,
  name: "合成プロファイル " + n,
  description: "",
  status: "ACTIVE",
  knowledge_base_count: 2,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
}));
const UNITS_PER_DOC = 40;
const hash = (n: number) => n.toString(16).padStart(64, "0");
function unit(index: number) {
  const file = files[Math.floor(index / UNITS_PER_DOC) % files.length];
  return {
    id: hash(index + 1),
    kind: "unit",
    label: "合成の原文 " + String(index + 1),
    document_id: file.id,
    document_name: file.name,
    path: ["第 1 章"],
    knowledge_base_ids: [kbs[Math.floor(index / UNITS_PER_DOC) % 2].id],
    excerpt: "合成の原文抜粋 " + String(index + 1) + "。一覧で確認できる要点。",
    relation_count: index === 0 ? 30 : 0,
  };
}
const hitCount = 60;
// 記録する Wiki 検索の実行（配信の `run` の id）と、その処理の経過の段（backend の `WikiExplorer.search` と同じ名前。#6247）。
const WIKI_RUN_ID = "wiki-run-1";
const WIKI_STAGES = ["Wiki: キーワードの検索", "Wiki: 目録の読み込み", "Wiki: 質問のベクトル化", "Wiki: 案内の候補の検索", "検索結果の統合（RRF）", "Wiki: 要約と関係の読み込み"];
const wikiRunSpans = (count = WIKI_STAGES.length, last: SavedSpan["status"] = "done"): SavedSpan[] => [
  { key: "root", spec: { name: "rag.wiki_search", root: true }, status: last === "running" ? "running" : "done" },
  ...WIKI_STAGES.slice(0, count).map((name, i) => ({ key: `stage-${i}`, spec: ragSpan.step(name, "root"), status: i === count - 1 ? last : ("done" as const) })),
];
const isMainSearch = (u: URL) => /\/search(?:\/stream)?$/.test(u.pathname);
interface Related {
  unit: (Omit<ReturnType<typeof unit>, "document_name"> & { document_name: string }) | null;
  document?: { document_id: string; name: string };
  direction: string;
  scope: string;
  relation: string;
  target_name?: string;
  target_section?: string;
}
// 原文 1 は 30 件の関係を持つ。
const related: Related[] = Array.from({ length: 30 }, (_, i) => ({
  unit: unit(i + 1),
  direction: i % 2 ? "outgoing" : "incoming",
  scope: i < 20 ? "same_document" : "cross_document",
  relation: i < 2 ? "exception" : "reference",
}));
// 文書の間の参照（文書 0 を中心に 1〜5、2→3）。参照の多い順に文書 0 が先頭。
const docLinks = [
  ...[1, 2, 3, 4, 5].map((n) => ({ source_id: "doc-0", target_id: "doc-" + n, relation: "reference", count: 2 })),
  { source_id: "doc-2", target_id: "doc-3", relation: "prerequisite", count: 1 },
];
// 密な図の合成（配備した環境で測った密度。#5953）: 25 文書・関係 448 本・相異なる文書の組 283・1 組あたり最大 5 本・
// 種類は参照 409／例外 17／前提 12／続く手順 10。
function denseDocLinks() {
  const pairs: [number, number][] = [];
  for (let i = 0; i < 25; i++) for (let j = i + 1; j < 25; j++) pairs.push([i, j]);
  const links: { source_id: string; target_id: string; relation: string; count: number }[] = [];
  // 300 組のうち 283 組を使い、種類の多い組が 1 つの文書に偏らないように散らす。
  pairs.filter((_, index) => index % 18 !== 17 || index > 17 * 18).slice(0, 283).forEach(([i, j], index) => {
    const a = "doc-" + i, b = "doc-" + j;
    const spread = (index * 7) % 283;
    links.push({ source_id: a, target_id: b, relation: "reference", count: 1 + (index % 4) });
    if (spread < 126) links.push({ source_id: b, target_id: a, relation: "reference", count: 1 });
    if (spread < 17) links.push({ source_id: a, target_id: b, relation: "exception", count: 1 });
    if (spread < 12) links.push({ source_id: a, target_id: b, relation: "prerequisite", count: 1 });
    if (spread < 10) links.push({ source_id: a, target_id: b, relation: "continuation", count: 1 });
  });
  return links;
}
function paged<T>(items: T[]) {
  return { items, total: items.length, offset: 0, limit: 50, has_next: false };
}
/** `hits` は検索の結果の差し替え（記録する配信 `…/search/stream` と記録しない `…/search` の両方に効く）。 */
type Controls = {
  relations?: Related[]; failRelations?: boolean; failSample?: boolean; dense?: boolean; limit?: number; hits?: ReturnType<typeof unit>[];
  /** 図に出す数（backend の共通の設定。#7177）と、文書の数・候補の上限で切れたときの件数。 */
  display?: { initial_nodes: number; expand_nodes: number; max_nodes: number }; documents?: number; candidateLimit?: number;
  /** 文書の間の参照の差し替え、案内がまだ無い（構築の前）、記録しない検索（ページ送り）・当たりの隣の失敗。 */
  links?: typeof docLinks; empty?: boolean; failHits?: boolean; failNeighborhood?: boolean;
  calls: URL[]; connected: { unit_ids: string[]; document_ids: string[] }[];
};
const controlled = (options: Partial<Controls> = {}): Controls => ({ calls: [], connected: [], ...options });
async function data(page: Page, options: Partial<Controls> = {}) {
  const controls = controlled(options);
  const allFiles = [...files, ...Array.from({ length: Math.max(0, (controls.documents ?? 0) - files.length) }, (_, i) => ({
    id: "doc-" + (files.length + i), document_id: "doc-" + (files.length + i), name: "合成資料 " + (files.length + i + 1) + ".md",
  }))];
  const links = controls.links ?? (controls.dense ? denseDocLinks() : docLinks);
  await mockLocalAuth(page);
  await page.route("**/api/search-answer-profiles**", (r) => r.fulfill({ json: ok(paged(profiles)) }));
  await page.route("**/api/chat/conversations**", (r) => r.fulfill({ json: ok(paged([])) }));
  await page.route("**/api/chat/models", (r) => r.fulfill({ json: ok([]) }));
  await page.route("**/api/documents**", (r) => r.fulfill({ json: ok(paged([])) }));
  await page.route("**/api/knowledge-bases**", (r) => r.fulfill({ json: ok(paged([kbDetail])) }));
  await page.route("**/api/knowledge-bases/kb-1", (r) => r.fulfill({ json: ok(kbDetail) }));
  await page.route("**/api/knowledge-bases/kb-1/extraction-fields", (r) =>
    r.fulfill({ json: ok({ inherits_default: true, fields: [] }) }),
  );
  await page.route(/\/api\/knowledge-bases\/kb-1\/wiki(?:\?.*)?$/, (r) =>
    r.fulfill({ json: ok({ counts: { READY: files.length }, documents: paged([]) }) }),
  );
  await page.route(/\/api\/(?:wiki-search\/profiles\/[^/]+|knowledge-bases\/[^/]+\/wiki\/explore)\//, (r) => {
    const url = new URL(r.request().url());
    controls.calls.push(url);
    const parts = url.pathname.split("/");
    const end = parts.at(-1);
    const q = url.searchParams;
    const offset = Number(q.get("offset") ?? 0);
    const limit = Number(q.get("limit") ?? 25);
    const slice = <T>(items: T[]) => ({ items: items.slice(offset, offset + limit), total: items.length, offset });
    const finish = (v: unknown) => r.fulfill({ json: ok(v) });
    // 一度に選べる原文の上限（backend の設定。既定 10。#5981）。
    if (end === "scope") return finish({ knowledge_bases: kbs, selection_limit: controls.limit ?? 10, file_limit: 50, graph_display: controls.display ?? DISPLAY });
    if (end === "documents") return finish({ documents: files.slice(offset, offset + limit), status: "ok", has_more: offset + limit < files.length });
    if (end === "document-count") return finish({ total: files.length });
    if (end === "document-graph") {
      if (controls.failSample) return r.fulfill({ status: 503, json: { detail: "一時的な失敗" } });
      if (controls.empty) return finish({ documents: [], links: [], total: 0, offset, has_more: false });
      const degree = (id: string) => links.reduce((sum, l) => sum + (l.source_id === id || l.target_id === id ? l.count : 0), 0);
      const doc = q.get("document");
      const pool = doc
        ? files.filter((f) => links.some((l) => (l.source_id === doc && l.target_id === f.id) || (l.target_id === doc && l.source_id === f.id)))
        : [...allFiles].sort((a, b) => degree(b.id) - degree(a.id) || a.name.localeCompare(b.name));
      const shown = pool.slice(offset, offset + limit);
      const page_ = new Set(shown.map((f) => f.id));
      const ids = new Set([...pool.slice(0, offset + limit).map((f) => f.id), ...(doc ? [doc] : [])]);
      return finish({
        documents: shown.map((f) => ({ ...f, reference_count: degree(f.id) })),
        links: links.filter((l) => ids.has(l.source_id) && ids.has(l.target_id) && (page_.has(l.source_id) || page_.has(l.target_id))),
        total: pool.length, offset, has_more: offset + limit < pool.length,
      });
    }
    const everywhere = (controls.hits ?? Array.from({ length: hitCount }, (_, i) => unit(i))).filter((u) => !q.has("kb") || u.knowledge_base_ids.includes(q.get("kb")!));
    const narrowed = q.getAll("document");
    const hits = everywhere.filter((u) => !narrowed.length || narrowed.includes(u.document_id));
    // 当たったファイルは、選択に関係なく返す。
    const hitFiles = [...new Map(everywhere.map((u) => [u.document_id, u.document_name]))].map(([id, name]) => ({ id, name, count: everywhere.filter((u) => u.document_id === id).length }));
    const hitsPage = () => ({ ...slice(hits), files: hitFiles, hit_ids: hits.map((u) => u.id), candidate_limit: controls.candidateLimit ?? null });
    // 当たった原文と、その直接の隣（原文 1 だけが関係を持つ）。当たりが先、隣は後（backend の並び）。
    if (end === "neighborhood") {
      if (controls.failNeighborhood) return r.fulfill({ status: 503, json: { detail: "一時的な失敗" } });
      const wanted = (r.request().postDataJSON() as { unit_ids: string[] }).unit_ids;
      const found = wanted.map((id) => ({ ...(hits.find((u) => u.id === id) ?? unit(parseInt(id, 16) - 1)), owner_id: null as string | null }));
      const rows = wanted.includes(hash(1)) ? (controls.relations ?? related) : [];
      const nodes = new Map<string, unknown>(found.map((u) => [u.id, u]));
      for (const row of rows) {
        const target = row.unit ?? { id: row.document!.document_id, kind: "document", label: row.document!.name, document_id: row.document!.document_id, document_name: row.document!.name, path: [] };
        if (!nodes.has(target.id)) nodes.set(target.id, { ...target, owner_id: hash(1) });
      }
      return finish({
        nodes: [...nodes.values()],
        connections: rows.map((row) => {
          const other = row.unit?.id ?? row.document!.document_id;
          const [source_id, target_id] = row.direction === "outgoing" ? [hash(1), other] : [other, hash(1)];
          return { source_id, target_id, relation: row.relation, scope: row.scope };
        }),
      });
    }
    // 記録する検索（検索ボタンの 1 回）は配信で返る（`run` → `result` → `done`。#6247）。
    if (end === "stream") {
      const event = (name: string, value: unknown) => `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`;
      return r.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: event("run", { trace_id: WIKI_RUN_ID }) + event("result", { ...hitsPage(), run_id: WIKI_RUN_ID }) + event("done", { trace_id: WIKI_RUN_ID }),
      });
    }
    if (end === "search") return controls.failHits ? r.fulfill({ status: 503, json: { detail: "一時的な失敗" } }) : finish(hitsPage());
    if (end === "connections") {
      const asked = r.request().postDataJSON() as { unit_ids: string[]; document_ids: string[] };
      controls.connected.push(asked);
      const ids = asked.unit_ids;
      const documents = new Set(asked.document_ids);
      return finish({ document_links: links.filter((l) => documents.has(l.source_id) && documents.has(l.target_id)), connections: ids.includes(hash(1)) && ids.includes(hash(2)) ? [{ source_id: hash(1), target_id: hash(2), relation: "exception", scope: "same_document" }] : [] });
    }
    if (end === "locate") {
      const node = q.get("node")!;
      const index = parseInt(node, 16) - 1;
      return finish({ path: [{ id: "sec-" + Math.floor(index / UNITS_PER_DOC), index: 0 }, { id: node, index: index % UNITS_PER_DOC }] });
    }
    if (end === "tree") {
      const n = Number(parts.at(-2)!.split("-")[1]);
      const file = files[n];
      const children: unknown[] = q.has("parent")
        ? Array.from({ length: UNITS_PER_DOC }, (_, i) => unit(n * UNITS_PER_DOC + i))
        : [{ id: "sec-" + n, label: "第 1 章", kind: "section", document_id: file.id, document_name: file.name, path: ["第 1 章"], child_count: UNITS_PER_DOC, unit_count: UNITS_PER_DOC }];
      return finish(slice(children));
    }
    if (end === "relations") {
      if (controls.failRelations) return r.fulfill({ status: 503, json: { detail: "一時的な失敗" } });
      const all = parts.at(-2) === hash(1) ? (controls.relations ?? related) : [];
      return finish({ ...slice(all), counts: {}, preview: [], has_more: all.length > offset + limit });
    }
    const index = parseInt(end!, 16) - 1;
    const hit = unit(index);
    return finish({
      ...hit,
      parent_id: "sec-" + Math.floor(index / UNITS_PER_DOC),
      source: { unit_id: hit.id, source_hash: hash(index + 10000) },
      chunks: [{ document_id: hit.document_id, chunk_id: "c-" + index, file_name: hit.document_name, text: "照合済みの合成原文 " + (index + 1) + "。", score: 1, metadata: { page_start: (index % UNITS_PER_DOC) + 1 } }],
      context: "公開済みの合成の案内。",
      possible_questions: [],
      unresolved: [],
    });
  });
  // 記録した実行の処理の経過（実行の trace の API。#6247）。
  await mockTraceApi(page, { [WIKI_RUN_ID]: savedSpanProgress(WIKI_RUN_ID, wikiRunSpans(), { terminal: "done" }) });
  return controls;
}

const canvasOf = (page: Page) => page.getByTestId("wiki-graph-canvas");
const graphCount = (canvas: Locator, what: "nodes" | "edges") => canvas.evaluate((el, key) => Number((el as HTMLElement).dataset[key] ?? 0), what === "nodes" ? "graphNodes" : "graphEdges");
const graphZoom = (canvas: Locator) => canvas.evaluate((el) => Number((el as HTMLElement).dataset.graphZoom ?? 0));
/** 図の全体（名前を含む）が画布に収まっているか。 */
const graphContained = (canvas: Locator) => canvas.evaluate((el) => (el as HTMLElement).dataset.graphContained);
/**
 * 開いた直後は、節点の名前を読める縮尺（0.65 以上）で表示する。その縮尺で全体が収まらない図（狭い画面など）は
 * 中央を表示し、「全体表示」で全体を画布に収める（#5973。全体が収まる図は開いた直後から収まる。#5953）。
 */
async function expectOpensReadable(page: Page, canvas: Locator) {
  await expect.poll(() => graphZoom(canvas)).toBeGreaterThanOrEqual(0.65);
  if ((await graphContained(canvas)) === "true") return;
  await page.getByRole("button", { name: "図全体を収める", exact: true }).click();
  await expect.poll(() => graphContained(canvas)).toBe("true");
  expect(await graphZoom(canvas)).toBeLessThan(0.65);
}
/** 辺の文字の出し方（all = すべて / focus = 選んだ・ホバーした節点の辺だけ）。 */
const edgeLabels = (canvas: Locator) => canvas.evaluate((el) => (el as HTMLElement).dataset.graphEdgeLabels);
/** 同じノードの組に複数あって、文字を曲線に沿って回している辺の数（#5959）。 */
const parallelLabels = (canvas: Locator) => canvas.evaluate((el) => Number((el as HTMLElement).dataset.graphParallelLabels ?? -1));
const nodeList = (page: Page) => page.getByRole("region", { name: "図にあるノードの一覧" });
function detail(page: Page, phone: boolean) {
  return phone ? page.getByRole("dialog", { name: "詳細" }) : page.getByRole("complementary", { name: "詳細" });
}
async function shot(page: Page, info: TestInfo, name: string, prefix = "") {
  if (process.env.WIKI_GRAPH_SHOTS) await page.screenshot({ path: process.env.WIKI_GRAPH_SHOTS + "/" + prefix + info.project.name + "-" + name + ".png" });
}
/** 外観の選好（共有 UI の ui-store が保存する値）を読み込みの前に入れておく。 */
async function setDarkTheme(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("production-ready-rag.ui", JSON.stringify({ state: { theme: "dark" }, version: 0 }));
  });
}
/** チャットの API（会話の作成と、中身の無い配信）。送った要求の本文は test が `waitForRequest` で読む。 */
async function mockChatSend(page: Page) {
  const conversation = { id: "conv-1", search_answer_profile_id: profiles[0].id, title: null, status: "ACTIVE", message_count: 0, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", messages: [] };
  await page.route("**/api/chat/conversations**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path.endsWith("/messages/stream")) return r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "" });
    if (path === "/api/chat/conversations" && r.request().method() !== "POST") return r.fulfill({ json: ok(paged([])) });
    return r.fulfill({ json: ok(conversation) });
  });
}
const results = (page: Page) => page.getByRole("region", { name: "検索結果の一覧" });
const selectedList = (page: Page) => page.getByRole("list", { name: "Wiki で選んだ原文" });
/** 検索結果の行のチェックボックス（名前は行の名前を含む）。 */
const rowCheckbox = (page: Page, n: number) => results(page).getByRole("checkbox", { name: "合成の原文 " + n + "を選ぶ", exact: true });
const relationCalls = (control: Controls) => control.calls.filter((u) => u.pathname.endsWith("/relations"));
/** 検索する（結果は「関係図」から始まる。#7177）。 */
async function search(page: Page, before?: () => Promise<void>) {
  await page.goto("/wiki-search");
  await selectSearchAnswerProfile(page, profiles[0].name);
  await page.locator("#wiki-question").fill("資料の確認方法");
  await before?.();
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByRole("heading", { name: "検索結果と関係" })).toBeVisible();
}
/** 検索して、「検索結果」の一覧を開く。 */
async function begin(page: Page) {
  await search(page);
  await page.getByRole("tab", { name: "検索結果" }).click();
}
async function openKnowledgeBaseGraph(page: Page) {
  await page.goto("/knowledge-bases/kb-1");
  const opener = page.getByTestId("wiki-graph-disclosure").locator("summary");
  await opener.focus();
  await opener.press("Enter");
  return page.getByTestId("wiki-graph-disclosure");
}

test("Wiki 検索は関係図から始まり、選ばなくても当たった原文と隣を出し、選んだ原文には印だけを付ける (#7177)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  // 当たりは 60 件、原文 1 の隣のうち 20 件は当たっていない原文。
  const outside = Array.from({ length: 20 }, (_, i) => ({ ...related[i], unit: unit(200 + i) }));
  const control = await data(page, { relations: [...related.slice(0, 5), ...outside], candidateLimit: 100 });
  await search(page);
  const tabs = page.getByRole("tablist", { name: "検索結果と関係" }).getByRole("tab");
  await expect(page.getByRole("tab", { name: "関係図" })).toHaveAttribute("aria-selected", "true");
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(80);
  await expect(tabs).toHaveText(phone ? ["関係図", /^検索結果\s*60$/, "図の一覧"] : [/^関係図\s*80$/, /^検索結果\s*60$/, /^図の一覧\s*80$/]);
  await expect(page.getByTestId("wiki-graph-range")).toContainText("（80 件中 80 件）");
  // 候補の上限で切れたことを、図と一覧の両方で示す。
  await expect(page.getByTestId("wiki-graph-range")).toContainText("それぞれで 100 件までです。");
  await expect(page.getByRole("button", { name: /^さらに表示/ })).toHaveCount(0);
  // 隣は当たりの分をまとめて 1 回で読み、原文ごとの関係の照会はしない。
  expect(control.calls.filter((u) => u.pathname.endsWith("/neighborhood"))).toHaveLength(1);
  expect(control.connected).toHaveLength(1);
  expect(relationCalls(control)).toHaveLength(0);
  await canvas.scrollIntoViewIfNeeded();
  await shot(page, info, "wiki-graph");
  const callsBeforeLayout = control.calls.length;
  for (const label of ["階層", "円形", "力学"]) {
    await page.getByTestId("wiki-graph-layout").click();
    await expect(page.getByRole("option", { name: "経路順" })).toHaveCount(0);
    await page.getByRole("option", { name: label, exact: true }).click();
    await expect(page.getByTestId("wiki-graph-layout")).toContainText(label);
  }
  expect(control.calls).toHaveLength(callsBeforeLayout);
  await expectOpensReadable(page, canvas);
  // 「検索結果」で選んでも、ページを移っても、図のノードは変わらない（印だけが付く）。
  await page.getByRole("tab", { name: "検索結果" }).click();
  await expect(page.getByText("全 60 件")).toBeVisible();
  await expect(page.getByText("検索の候補は、キーワードと意味のそれぞれで 100 件までです。")).toBeVisible();
  const list = results(page);
  await expect(list.getByRole("checkbox")).toHaveCount(25);
  // チェックボックスの押せる範囲（行の左の欄）は、タッチの最小の幅（44px）以上。
  const hitArea = await rowCheckbox(page, 1).locator("xpath=..").boundingBox();
  expect(hitArea!.width).toBeGreaterThanOrEqual(44);
  expect(hitArea!.height).toBeGreaterThanOrEqual(44);
  await shot(page, info, "wiki-list");
  await rowCheckbox(page, 1).check();
  await rowCheckbox(page, 2).check();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("2 / 10 件");
  const pager = page.getByRole("navigation", { name: "検索結果の一覧" });
  await pager.getByRole("button", { name: "次へ", exact: true }).click();
  await expect(list.getByRole("button", { name: /合成の原文 26/ })).toBeVisible();
  await rowCheckbox(page, 26).check();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("3 / 10 件");
  await expect(selectedList(page).getByRole("listitem")).toHaveCount(3);
  await pager.getByRole("button", { name: "前へ", exact: true }).click();
  await expect(rowCheckbox(page, 1)).toBeChecked();
  await expect(list.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await page.getByRole("tab", { name: "関係図" }).click();
  await expect(page.getByTestId("wiki-graph-node-kinds")).toContainText("選んだ原文 3");
  await expect(page.getByTestId("wiki-graph-node-kinds")).toContainText("原文 77");
  expect(await graphCount(canvas, "nodes")).toBe(80);
  // 検索に当たった原文（選んだ原文を含む）は、図でも検索一致の輪を付ける。隣には付けない。
  await expect.poll(() => canvas.locator(":scope > div").first().evaluate((el) => {
    const cy = (el as unknown as { _cyreg: { cy: { nodes(selector: string): { length: number } } } })._cyreg.cy;
    return cy.nodes(".matched").length;
  })).toBe(60);
  // 凡例の「選んだ原文」と「原文」の印は違う色（塗り）。図では大きさとチェックでも区別する。
  const swatch = (kind: string) => page.getByTestId("wiki-graph-kind-" + kind).locator("span[aria-hidden]").first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await swatch("picked")).not.toBe(await swatch("unit"));
  await shot(page, info, "wiki-graph-picked");
  // 「図の一覧」は図と同じノード。選んだ原文は種類で分かる。当たっていない隣も詳細から選べる。
  await page.getByRole("tab", { name: "図の一覧" }).click();
  await expect(page.getByText("全 80 件")).toBeVisible();
  await expect(nodeList(page).getByRole("row", { name: /合成の原文 1(?!\d)/ })).toContainText("選んだ原文");
  await shot(page, info, "wiki-node-list");
  await nodeList(page).getByRole("button", { name: /^合成の原文 3(?!\d)/ }).click();
  const panel = detail(page, phone);
  await expect(panel.getByText("照合済みの合成原文 3。")).toBeVisible();
  await panel.getByRole("button", { name: "原文を選ぶ" }).click();
  await expect(panel.getByRole("button", { name: "選択から外す" })).toBeVisible();
  if (phone) await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("4 / 10 件");
  // タグの × で外しても、図のノードは減らない。
  await selectedList(page).getByRole("button", { name: /を外す$/ }).first().click();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("3 / 10 件");
  await expect(page.getByText("全 80 件")).toBeVisible();
  // チャットへ渡す。戻るボタンは実際の戻り先（Wiki 検索）を示し、選択は残る。
  await page.getByRole("button", { name: "チャットで質問" }).click();
  await expect(page.locator("#chat-composer")).toHaveValue("資料の確認方法");
  await expect(selectedList(page).getByRole("listitem")).toHaveCount(3);
  // 「Wiki 検索に戻る」は選んだ原文を戻すが、検索は送り直さない（「検索」を押すと選んだ状態で結果を出す。#6132）。
  const searchCalls = () => control.calls.filter(isMainSearch).length;
  const beforeReturn = searchCalls();
  await page.getByRole("button", { name: "Wiki 検索に戻る" }).click();
  await expect(page.locator("#wiki-question")).toHaveValue("資料の確認方法");
  await expect(page.getByTestId("selected-sources-count")).toHaveText("3 / 10 件");
  await expect(page.getByRole("heading", { name: "検索結果と関係" })).toHaveCount(0);
  expect(searchCalls()).toBe(beforeReturn);
  await shot(page, info, "return-from-chat");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByTestId("wiki-graph-node-kinds")).toContainText("選んだ原文 3");
  // 「すべて外す」で選択を空にすると、選んだ原文の欄と印が消える。
  await page.getByRole("button", { name: "すべて外す" }).click();
  await expect(page.getByTestId("wiki-selected")).toHaveCount(0);
  await expect(page.getByTestId("wiki-graph-node-kinds")).not.toContainText("選んだ原文");
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(80);
  // 質問・結果・選んだ原文をまとめて消すボタンは持たない（#5967）。
  await expect(page.getByRole("button", { name: "新しい検索を開始" })).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("ファイルを選ぶと Wiki を検索し直し、選んでいないファイルの隣を見分け、詳細からも選べる (D-7187)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const control = await data(page);
  const searches = () => control.calls.filter((u) => u.pathname.endsWith("/search/stream")).map((u) => u.searchParams.getAll("document"));
  await search(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(60);
  const field = page.locator("#file-scope");
  await field.click();
  const options = page.getByRole("listbox", { name: "ファイル" }).getByRole("option");
  await expect(options).toHaveText([/合成資料 01\.md.*40 件/, /合成資料 02_.*20 件/]);
  await options.nth(0).click();
  expect(searches()).toEqual([[]]);
  await page.getByRole("button", { name: "完了", exact: true }).click();
  // 検索ボタンと同じ 1 回として、実行履歴に残る経路で検索し直す。
  await expect.poll(searches).toEqual([[], ["doc-0"]]);
  await expect(field).toBeFocused();
  await expect(page.getByRole("tab", { name: /^検索結果/ })).toHaveText(/40/);
  // 原文 1 の隣は、当たりの外の別のファイルのものも残る。
  await expect(page.getByTestId("wiki-graph-node-kinds")).toContainText("原文 40");
  await expectNoPageOverflow(page);
  // ページ送りも同じファイルのまま読む。
  await page.getByRole("tab", { name: /^検索結果/ }).click();
  await page.getByRole("navigation", { name: "検索結果の一覧" }).getByRole("button", { name: "次へ", exact: true }).click();
  await expect.poll(() => control.calls.filter((u) => u.pathname.endsWith("/search")).at(-1)?.searchParams.getAll("document")).toEqual(["doc-0"]);
  // 詳細から外すと、全部のファイルに戻る。
  await results(page).getByRole("button", { name: /合成の原文 26/ }).click();
  await detail(page, phone).getByRole("button", { name: /^このファイルを外す/ }).click();
  await expect.poll(searches).toEqual([[], ["doc-0"], []]);
  await expect(field).toHaveText(/すべてのファイル/);
});

test("選んでいないファイルの隣を、図の凡例と一覧で別のファイルと示す (D-7187)", async ({ page }) => {
  await data(page, { hits: [unit(0), unit(1), unit(40)], relations: [{ ...related[0], unit: unit(200), scope: "cross_document" }] });
  await search(page);
  await page.locator("#file-scope").click();
  await page.getByRole("option", { name: /合成資料 01/ }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("wiki-graph-node-kinds")).toContainText("選んでいないファイル 1");
  await page.getByRole("tab", { name: "図の一覧" }).click();
  await expect(nodeList(page).getByRole("row", { name: /選んでいないファイル/ })).toHaveCount(1);
});

test("検索の図は「さらに表示」で隣を最後まで足し、足す前からあるノードを動かさない (#7177)", { tag: "@responsive" }, async ({ page }) => {
  const control = await data(page, { display: { initial_nodes: 40, expand_nodes: 15, max_nodes: 1000 }, relations: Array.from({ length: 10 }, (_, i) => ({ ...related[i], unit: unit(200 + i) })) });
  await search(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(40);
  await expect(page.getByTestId("wiki-graph-range")).toContainText("（70 件中 40 件）");
  const positions = () => page.locator("[data-graph-explorer] > div").first().evaluate((el) => {
    type Node = { id(): string; position(): { x: number; y: number } };
    const cy = (el as unknown as { _cyreg: { cy: { nodes(): { map<T>(f: (n: Node) => T): T[] } } } })._cyreg.cy;
    return Object.fromEntries(cy.nodes().map((n) => [n.id(), n.position()].map((v) => typeof v === "string" ? v : { ...v })) as [string, { x: number; y: number }][]);
  });
  let before = await positions();
  await expect.poll(async () => { const now = await positions(); const same = JSON.stringify(now) === JSON.stringify(before); before = now; return same; }).toBe(true);
  await page.getByRole("button", { name: "さらに表示（残り 30 件）" }).click();
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(55);
  // 図の全体を収め直すので、並び（1 つ目のノードからの位置）で比べる。
  const after = await positions();
  for (const [id, { x, y }] of Object.entries(before)) {
    expect(Math.abs((after[id].x - after[hash(1)].x) - (x - before[hash(1)].x))).toBeLessThan(1);
    expect(Math.abs((after[id].y - after[hash(1)].y) - (y - before[hash(1)].y))).toBeLessThan(1);
  }
  await page.getByRole("button", { name: "さらに表示（残り 15 件）" }).click();
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(70);
  await expect(page.getByRole("button", { name: /^さらに表示/ })).toHaveCount(0);
  // 続きは読み込み済みの候補から足す（検索も隣も読み直さない）。
  expect(control.calls.filter((u) => u.pathname.endsWith("/neighborhood"))).toHaveLength(1);
  expect(control.calls.filter(isMainSearch)).toHaveLength(1);
  await expectNoPageOverflow(page);
});

test("ナレッジベース詳細の図は 300 件で始まり、100 件ずつ足し、上限に達したら折りたたみを案内する (#7177)", { tag: "@responsive" }, async ({ page }, info) => {
  const control = await data(page, { documents: 460, display: { initial_nodes: 300, expand_nodes: 100, max_nodes: 450 } });
  const area = await openKnowledgeBaseGraph(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes"), { timeout: 15_000 }).toBe(300);
  await expect(page.getByTestId("wiki-graph-range")).toContainText("（460 件中 300 件）");
  await page.getByTestId("wiki-graph-layout").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot(page, info, "kb-300");
  await area.getByRole("button", { name: "さらに表示（残り 160 件）" }).click();
  await expect.poll(() => graphCount(canvas, "nodes"), { timeout: 15_000 }).toBe(400);
  await expect(page.getByTestId("wiki-graph-max")).toHaveCount(0);
  // 上限（450 件）までの 50 件だけを足し、残りは数字と案内で示す（黙って打ち切らない）。
  await area.getByRole("button", { name: "さらに表示（残り 60 件）" }).click();
  await expect.poll(() => graphCount(canvas, "nodes"), { timeout: 15_000 }).toBe(450);
  await expect(page.getByTestId("wiki-graph-max")).toContainText("図に出せるのは 450 件までです。枝を折りたたむかノードを外すと、続きを表示できます。");
  const more = area.getByRole("button", { name: "さらに表示（残り 10 件）" });
  await expect(more).toBeDisabled();
  await page.getByTestId("wiki-graph-layout").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot(page, info, "kb-max");
  // ノードを外して空きを作ると、続きを足せる。外した文書は戻さない。
  await page.locator("[data-graph-explorer] > div").first().evaluate((el) => {
    type Node = { select(): void };
    const cy = (el as unknown as { _cyreg: { cy: { elements(s: string): { unselect(): void }; nodes(): { slice(a: number, b: number): Node } } } })._cyreg.cy;
    cy.elements(":selected").unselect();
    cy.nodes().slice(0, 20).select();
  });
  await page.getByTestId("wiki-graph-selection-menu").click();
  await page.getByRole("menuitem", { name: "選択した 20 件を外す" }).click();
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(430);
  await more.click();
  await expect.poll(() => graphCount(canvas, "nodes"), { timeout: 15_000 }).toBe(440);
  await expect(more).toHaveCount(0);
  await expect(page.getByTestId("wiki-graph-max")).toHaveCount(0);
  // 続きは足す分だけを読む。
  // 開発サーバーの StrictMode は最初の読み込みを 2 回送るので、重なりを除いて比べる。
  expect([...new Set(control.calls.filter((u) => u.pathname.endsWith("/document-graph")).map((u) => u.searchParams.get("offset") + "+" + u.searchParams.get("limit")))]).toEqual(["0+300", "300+100", "400+100"]);
  await expectNoPageOverflow(page);
});

test("同じ質問で検索し直すと、変わった当たりと関係で図を作り直す (#7177)", { tag: "@responsive" }, async ({ page }) => {
  const control = await data(page);
  await search(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(60);
  const again = () => page.getByRole("button", { name: "検索", exact: true }).click();
  // 当たりが 60 件から 10 件に変わる（図は原文 1〜10 と、原文 1 の隣の原文 2〜31）。
  control.hits = Array.from({ length: 10 }, (_, i) => unit(i));
  await again();
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(31);
  // 当たりは同じで、原文 1 の関係だけが 2 件に変わる。
  control.relations = [0, 1].map((i) => ({ ...related[i], unit: unit(300 + i) }));
  await again();
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(12);
  await expect(page.getByTestId("wiki-graph-range")).toContainText("（12 件中 12 件）");
});

test("空の図を閉じ、Wiki を構築してから開き直すと、図が出る (#7177)", { tag: "@responsive" }, async ({ page }) => {
  const control = await data(page, { empty: true });
  const area = await openKnowledgeBaseGraph(page);
  await expect(area.getByRole("tab", { name: "関係図" })).toBeVisible();
  await expect(area.getByTestId("wiki-graph-skeleton")).toHaveCount(0);
  await expect(canvasOf(page)).toHaveCount(0);
  await area.locator("summary").press("Enter");
  control.empty = false;
  await area.locator("summary").press("Enter");
  await expect.poll(() => graphCount(canvasOf(page), "nodes")).toBe(30);
});

test("「検索結果」のページ送りが失敗しても、置いた図と「図の一覧」は残る (#7177)", { tag: "@responsive" }, async ({ page }) => {
  const control = await data(page, { candidateLimit: 100 });
  await search(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(60);
  const retry = page.getByRole("button", { name: "再試行" });
  const kept = async () => {
    await page.getByRole("tab", { name: "図の一覧" }).click();
    await expect(page.getByText("全 60 件")).toBeVisible();
    await page.getByRole("tab", { name: "関係図" }).click();
    await expect.poll(() => graphCount(canvas, "nodes")).toBe(60);
    await expect(page.getByTestId("wiki-graph-range")).toContainText("（60 件中 60 件）");
    await expect(page.getByTestId("wiki-graph-range")).toContainText("100 件までです。");
    await expect(retry).toHaveCount(0);
    await page.getByRole("tab", { name: "検索結果" }).click();
  };
  await page.getByRole("tab", { name: "検索結果" }).click();
  control.failHits = true;
  await page.getByRole("navigation", { name: "検索結果の一覧" }).getByRole("button", { name: "次へ", exact: true }).click();
  await expect(retry).toBeVisible();
  await kept();
  // ページ送りで当たりが変わり、その隣が読めなくても、図は最初の検索のまま。
  control.failHits = false;
  control.failNeighborhood = true;
  control.hits = Array.from({ length: 50 }, (_, i) => unit(i));
  await retry.click();
  await expect(results(page).getByRole("button", { name: /合成の原文 26/ })).toBeVisible();
  await kept();
});

test("図が上限でも、図に無い原文を詳細に出し、空きができたら図に出す (#7177)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  await data(page, { display: { initial_nodes: 30, expand_nodes: 10, max_nodes: 30 } });
  const area = await openKnowledgeBaseGraph(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(30);
  // 図内検索の当たり（原文 1）は図に入らないので、詳細に出す。
  await page.locator("#wiki-graph-find").fill("合成");
  const panel = detail(page, phone);
  await expect(panel.getByText("照合済みの合成原文 1。")).toBeVisible();
  await expect(panel.getByTestId("wiki-outside-graph-notice")).toContainText("上限");
  await panel.scrollIntoViewIfNeeded();
  await shot(page, info, "kb-full-detail");
  // 詳細の「関係」から、図に無い原文へ移れる。
  await panel.getByRole("tab", { name: "関係", exact: true }).click();
  await panel.getByRole("region", { name: "関係の一覧" }).getByRole("button", { name: /合成の原文 3(?!\d)/ }).click();
  await expect(panel.getByText("照合済みの合成原文 3。")).toBeVisible();
  if (phone) await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  expect(await graphCount(canvas, "nodes")).toBe(30);
  // 空きを作って次の当たりへ移ると、当たりの原文が図に入る。
  await page.locator("[data-graph-explorer] > div").first().evaluate((el) => {
    type Node = { select(): void };
    const cy = (el as unknown as { _cyreg: { cy: { elements(s: string): { unselect(): void }; nodes(): { slice(a: number, b: number): Node } } } })._cyreg.cy;
    cy.elements(":selected").unselect();
    cy.nodes().slice(20, 30).select();
  });
  await page.getByTestId("wiki-graph-selection-menu").click();
  await page.getByRole("menuitem", { name: "選択した 10 件を外す" }).click();
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(20);
  await area.getByRole("button", { name: "次の一致へ", exact: true }).click();
  await page.getByRole("tab", { name: "図の一覧" }).click();
  await expect(nodeList(page).getByRole("button", { name: /^合成の原文 2(?!\d)/ })).toBeVisible();
  await expectNoPageOverflow(page);
});

test("「さらに表示」で足した文書と、展開で先に入っていた文書の間の参照も線で出す (#7177)", { tag: "@responsive" }, async ({ page }) => {
  const link = (source: number, target: number, count: number) => ({ source_id: "doc-" + source, target_id: "doc-" + target, relation: "reference", count });
  // 参照の多い順に 0・3・1・4・2。文書 2 は展開で先に入り、文書 1 は「さらに表示」で足す。
  await data(page, { links: [link(0, 3, 9), link(1, 4, 3), link(0, 2, 1), link(1, 2, 1)], display: { initial_nodes: 1, expand_nodes: 1, max_nodes: 1000 } });
  const area = await openKnowledgeBaseGraph(page);
  await expect.poll(() => graphCount(canvasOf(page), "nodes")).toBe(1);
  const elements = () => page.locator("[data-graph-explorer] > div").first().evaluate((el) => {
    type Edge = { source(): { id(): string }; target(): { id(): string } };
    const cy = (el as unknown as { _cyreg: { cy: { nodes(): { map<T>(f: (n: { id(): string }) => T): T[] }; edges(): { map<T>(f: (e: Edge) => T): T[] } } } })._cyreg.cy;
    return { nodes: cy.nodes().map((n) => n.id()), edges: cy.edges().map((e) => e.source().id() + ">" + e.target().id()) };
  });
  const expand = (id: string) => page.locator("[data-graph-explorer] > div").first().evaluate((el, key) => {
    (el as unknown as { _cyreg: { cy: { getElementById(id: string): { emit(event: string): void } } } })._cyreg.cy.getElementById(key).emit("dbltap");
  }, id);
  for (const [from, added] of [["doc-0", "sec-0"], ["more:doc-0", "doc-3"], ["more:doc-0", "doc-2"]]) {
    await expand(from);
    await expect.poll(async () => (await elements()).nodes).toContain(added);
  }
  await area.getByRole("button", { name: /^さらに表示/ }).click();
  await expect.poll(async () => (await elements()).nodes).toContain("doc-1");
  await expect.poll(async () => (await elements()).edges).toContain("doc-1>doc-2");
});

test("上限に達すると、選んでいない行のチェックボックスと詳細の「原文を選ぶ」を押せなくして理由を出す", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  // 上限は backend が返す値（合成では 3 件）。
  await data(page, { limit: 3 });
  await begin(page);
  const list = results(page);
  for (const n of [1, 2, 3]) await rowCheckbox(page, n).check();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("3 / 3 件");
  // 選んでいない行は押せない（自動で入れ替えない）。理由は一覧の上に常に出し、チェックボックスの説明にもなる。
  await expect(list.getByRole("checkbox", { disabled: true })).toHaveCount(22);
  const reason = page.getByTestId("wiki-selection-limit");
  await expect(reason).toContainText("一度に選べる原文は 3 件までです。");
  await expect(rowCheckbox(page, 4)).toBeDisabled();
  await expect(rowCheckbox(page, 4)).toHaveAccessibleDescription(/一度に選べる原文は 3 件までです。/);
  await expect(rowCheckbox(page, 1)).toBeEnabled();
  await shot(page, info, "wiki-limit");
  // 詳細の「原文を選ぶ」も押せず、同じ理由を出す。
  await list.getByRole("button", { name: /合成の原文 4 / }).click();
  const panel = detail(page, phone);
  await expect(panel.getByRole("button", { name: "原文を選ぶ" })).toBeDisabled();
  await expect(panel.getByText("一度に選べる原文は 3 件までです。")).toBeVisible();
  await shot(page, info, "wiki-limit-detail");
  if (phone) await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  // 1 件外すと、また選べる。
  await rowCheckbox(page, 2).uncheck();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("2 / 3 件");
  await expect(reason).toHaveCount(0);
  await expect(list.getByRole("checkbox", { disabled: true })).toHaveCount(0);
  await rowCheckbox(page, 4).check();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("3 / 3 件");
  // 再読込では選択を戻さない（入力だけを戻す。#6132）。上限を超えた保存の切り詰めはナレッジベース詳細の図で確かめる。
  await page.reload();
  await expect(page.locator("#wiki-question")).toHaveValue("資料の確認方法");
  await expect(page.getByTestId("wiki-selected")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

for (const mode of ["only", "mix"] as const) {
  test(`チャットへ渡した原文は件数と使い方の選択を出し、要求に wiki_source_mode=${mode} を入れる`, { tag: "@responsive" }, async ({ page }, info) => {
    const phone = info.project.name === "mobile";
    await data(page);
    await mockChatSend(page);
    await begin(page);
    for (const n of [1, 2, 3]) await rowCheckbox(page, n).check();
    await page.getByRole("button", { name: "チャットで質問" }).click();
    // 件数は見出しの後ろに出す（タグは 2 行までで、多いと総数が分からない。#5978）。
    await expect(page.getByTestId("selected-sources-count")).toHaveText("3 / 10 件");
    await expect(selectedList(page).getByRole("listitem")).toHaveCount(3);
    // 既定は「選んだ原文だけで回答」。
    const choice = page.getByRole("radiogroup", { name: "選んだ原文の使い方" });
    await expect(choice.getByRole("radio", { name: "選んだ原文だけで回答" })).toBeChecked();
    if (mode === "mix") {
      await choice.getByRole("radio", { name: "選んだ原文に追加して探す" }).check();
      await expect(choice.getByRole("radio", { name: "選んだ原文に追加して探す" })).toBeChecked();
    }
    // Wiki の原文の欄がある間、空の会話の案内は文字だけ（アイコンなし）で、会話の領域の中に収まる（375px でも切れない）。
    const log = page.getByRole("log", { name: "会話" });
    const hint = page.getByTestId("chat-empty-compact");
    await expect(hint).toContainText("質問を入力して会話を始めます");
    await expect(log.locator("svg")).toHaveCount(0);
    const [logBox, hintBox] = [await log.boundingBox(), await hint.boundingBox()];
    expect(hintBox!.y).toBeGreaterThanOrEqual(logBox!.y);
    expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(logBox!.y + logBox!.height + 0.5);
    // 「Wiki 検索に戻る」は、広い画面ではタグの右、狭い画面ではタグの下の行（タグが幅いっぱいを使い、名前を切らない）。
    const [tagsBox, backBox] = [await selectedList(page).boundingBox(), await page.getByRole("button", { name: "Wiki 検索に戻る" }).boundingBox()];
    if (phone) {
      expect(backBox!.y).toBeGreaterThanOrEqual(tagsBox!.y + tagsBox!.height - 0.5);
      await expect(selectedList(page).getByRole("listitem").first()).toContainText(files[0].name);
      const name = selectedList(page).getByRole("listitem").first().getByText(files[0].name, { exact: true });
      expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    } else {
      expect(backBox!.x).toBeGreaterThanOrEqual(tagsBox!.x + tagsBox!.width - 0.5);
    }
    if (mode === "only") {
      await page.getByTestId("chat-wiki-sources").scrollIntoViewIfNeeded();
      await shot(page, info, "chat-selected");
    }
    const sent = page.waitForRequest((request) => request.url().endsWith("/messages/stream") && request.method() === "POST");
    await page.getByTestId("chat-run-stop").click();
    const body = (await sent).postDataJSON() as { wiki_sources: { unit_id: string }[]; wiki_source_mode: string };
    expect(body.wiki_source_mode).toBe(mode);
    expect(body.wiki_sources.map((source) => source.unit_id)).toEqual([hash(1), hash(2), hash(3)]);
  });
}

test("ダークテーマでも、選んだ原文の欄・図の選んだ原文の印・チャットの選択を読める", async ({ page }, info) => {
  // 見た目は写し（WIKI_GRAPH_SHOTS）で確かめる。desktop だけ。
  test.skip(info.project.name !== "desktop", "ダークテーマの写しは desktop だけ");
  await setDarkTheme(page);
  await data(page);
  await mockChatSend(page);
  await begin(page);
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
  for (const n of [1, 2, 3]) await rowCheckbox(page, n).check();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("3 / 10 件");
  await page.getByTestId("wiki-selected").scrollIntoViewIfNeeded();
  await shot(page, info, "wiki-selected-3", "dark-");
  await page.getByRole("tab", { name: "関係図" }).click();
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(60);
  await expect(page.getByTestId("wiki-graph-node-kinds")).toContainText("選んだ原文 3");
  // 凡例の「選んだ原文」と「原文」の印は違う色（塗り）。
  const swatch = (kind: string) => page.getByTestId("wiki-graph-kind-" + kind).locator("span[aria-hidden]").first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await swatch("picked")).not.toBe(await swatch("unit"));
  await page.getByTestId("wiki-graph-node-kinds").scrollIntoViewIfNeeded();
  await shot(page, info, "wiki-graph", "dark-");
  await page.getByRole("button", { name: "チャットで質問" }).click();
  await expect(page.getByRole("radiogroup", { name: "選んだ原文の使い方" }).getByRole("radio", { name: "選んだ原文だけで回答" })).toBeChecked();
  await shot(page, info, "chat-selected", "dark-");
});

test("ナレッジベース詳細の図から選ぶ原文にも、上限と件数の表示が効く", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const control = await data(page, { limit: 1 });
  await page.route("**/api/wiki-search/profiles-for-kb/**", (r) => r.fulfill({ json: ok([{ id: profiles[0].id, name: profiles[0].name }]) }));
  const area = await openKnowledgeBaseGraph(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(30);
  // 選ぶ操作を出す前に、範囲（上限）を読む。
  expect(control.calls.some((u) => u.pathname.endsWith("/wiki/explore/scope"))).toBe(true);
  await page.locator("#wiki-graph-find").fill("合成");
  await expect(page.getByTestId("wiki-graph-find-nav")).toContainText("1 / 25");
  const panel = detail(page, phone);
  if (phone) await page.getByRole("button", { name: "詳細を開く" }).click();
  await expect(panel.getByText("照合済みの合成原文 1。")).toBeVisible();
  await panel.getByRole("button", { name: "原文を選ぶ" }).click();
  if (phone) await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(area.getByTestId("selected-sources-count")).toHaveText("1 / 1 件");
  // 上限に達したら、ほかの原文の「原文を選ぶ」は押せず、理由を出す。
  await area.getByRole("button", { name: "次の一致へ" }).click();
  if (phone) await page.getByRole("button", { name: "詳細を開く" }).click();
  await expect(panel.getByText("照合済みの合成原文 2。")).toBeVisible();
  await expect(panel.getByRole("button", { name: "原文を選ぶ" })).toBeDisabled();
  await expect(panel.getByText("一度に選べる原文は 1 件までです。")).toBeVisible();
});

test("ナレッジベース詳細は参照の多い順に文書で開き、キーボードで展開し、図内検索の当たりを足してクリアできる", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const control = await data(page, { failSample: true });
  const area = await openKnowledgeBaseGraph(page);
  const retry = area.getByRole("button", { name: /再試行|再読み込み/ }).first();
  // 初回の 503 の後に、1 回目の再試行の 503 を待ってから成功へ切り替える（先に切り替えると 1 回目で成功し、
  // ボタンが消える。#7110）。
  await expect(retry).toBeVisible();
  const refused = page.waitForResponse((response) => response.url().includes("/document-graph") && response.status() === 503);
  await retry.click();
  await refused;
  control.failSample = false;
  await retry.click();
  const canvas = canvasOf(page);
  // 30 文書の全部と、その間の参照 6 本。
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(30);
  await expect.poll(() => graphCount(canvas, "edges")).toBe(docLinks.length);
  await expect(area.getByTestId("wiki-graph-node-kinds")).toContainText("文書 30");
  await expect(area.getByTestId("wiki-graph-range")).toContainText("（30 件中 30 件）");
  await expect(area.getByRole("button", { name: /^さらに表示/ })).toHaveCount(0);
  // 開いた直後に図の全体が画布に収まり（desktop・375px。#5953）、辺の少ない図はすべての辺に種類の文字を出す。
  await expectOpensReadable(page, canvas);
  expect(await edgeLabels(canvas)).toBe("all");
  // 同じ組に 1 本ずつの辺は、文字を回さない（水平のまま）。
  expect(await parallelLabels(canvas)).toBe(0);
  await shot(page, info, "kb-sample");
  // Tab で画布に入り、矢印キーで選び、Enter で隣接（構成と参照の相手）を展開する。
  await canvas.focus();
  await page.keyboard.press("ArrowRight");
  const before = await graphCount(canvas, "nodes");
  await page.keyboard.press("Enter");
  await expect.poll(() => graphCount(canvas, "nodes")).toBeGreaterThan(before);
  // 右クリック（Shift+F10）のメニュー。
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "ノードの操作" });
  await expect(menu).toBeVisible();
  for (const name of ["関係の種類を選んで展開", "このノードを外す", "選択したノードだけ残す"]) {
    await expect(menu.getByRole("menuitem", { name: new RegExp(name) })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // 凡例を押すとその種類のノードをすべて選ぶ。
  await area.getByTestId("wiki-graph-kind-document").click();
  await expect(area.getByTestId("wiki-graph-selected-count")).toContainText("件を選択");
  // 図内検索はナレッジベース全体をサーバーで検索し、当たった原文を今の図に足して強調する。
  const nodesBefore = await graphCount(canvas, "nodes");
  // 図を拡大して全体が収まっていない状態から検索する。
  for (let i = 0; i < 3; i++) await area.getByRole("button", { name: "拡大", exact: true }).click();
  await expect.poll(() => graphContained(canvas)).toBe("false");
  await page.locator("#wiki-graph-find").fill("合成");
  await expect.poll(() => control.calls.some((u) => u.pathname.endsWith("/search") && u.searchParams.get("q") === "合成" && !u.searchParams.has("method"))).toBe(true);
  await expect.poll(() => graphCount(canvas, "nodes")).toBeGreaterThanOrEqual(nodesBefore + 25);
  await expect(page.getByTestId("wiki-graph-find-nav")).toContainText("1 / 25");
  // 当たりと図にある原文の間の関係は、1 回の照会で引く（#5953。Neo4j Browser の「Connect result nodes」）。
  expect(control.connected).toHaveLength(1);
  expect(control.connected[0].unit_ids).toEqual(expect.arrayContaining([hash(1), hash(2), hash(25)]));
  // 当たった原文までの段（文書 → 章節）を位置合わせで開く。
  await expect.poll(() => control.calls.some((u) => u.pathname.endsWith("/locate"))).toBe(true);
  // 足した当たり（と開いた段）は画面の外に出ない（図の全体を収め直す。その前に図を動かしていても）。
  await expect.poll(() => graphContained(canvas)).toBe("true");
  const panel = detail(page, phone);
  if (phone) await page.getByRole("button", { name: "詳細を開く" }).click();
  await expect(panel.getByText("照合済みの合成原文 1。")).toBeVisible();
  if (phone) await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  await shot(page, info, "kb-find");
  // 「一覧」はいま図にあるノード（文書の見本・展開で足したノード・当たりの原文）で、種類・所属の文書・関係の数を出す。
  await page.getByRole("tab", { name: "図の一覧" }).click();
  const firstHit = nodeList(page).getByRole("row", { name: /合成の原文 1(?!\d)/ });
  await expect(firstHit).toBeVisible();
  // 原文 1 は、章節からの構成と、原文 2 との関係（connections）の 2 本。
  await expect(firstHit.getByRole("cell").last()).toHaveText("2");
  await expect(firstHit).toContainText(files[0].name);
  await shot(page, info, "kb-list");
  await expectNoPageOverflow(page);
  await page.getByRole("tab", { name: "関係図" }).click();
  await area.getByRole("button", { name: "画面をクリア" }).click();
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(0);
  await expect(area.getByText(/図は空です/)).toBeVisible();
  // 図を空にすると「一覧」も空になる（同じ集合）。
  await page.getByRole("tab", { name: "図の一覧" }).click();
  await expect(nodeList(page)).toHaveCount(0);
  await expect(area.getByText(/図は空です/)).toBeVisible();
  await expectNoPageOverflow(page);
});

test("関係の多い図は全体が画布に収まり、辺の文字は選んだノードの辺だけに出し、種類を絞るとその種類の辺だけになる", { tag: "@responsive" }, async ({ page }, info) => {
  await data(page, { dense: true });
  const area = await openKnowledgeBaseGraph(page);
  const canvas = canvasOf(page);
  // 30 文書と、うち 25 文書の間の関係 448 本（配備した環境で測った密度の合成。#5953）。同じ向きの 2 点の間の
  // 種類の違う関係は 1 本にまとめるので、線は 409 本（#6127）。
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(30);
  await expect.poll(() => graphCount(canvas, "edges")).toBe(409);
  // 開いた直後に図の全体が画布に収まる（desktop・375px）。
  await expectOpensReadable(page, canvas);
  // 文字つきの辺が多いので、何も選んでいない間は辺の文字を出さない（選んだ・ホバーしたノードの辺だけ）。
  expect(await edgeLabels(canvas)).toBe("focus");
  // 448 本は 283 組なので、同じ組に複数ある辺（文字を曲線に沿って回す辺）がある。
  expect(await parallelLabels(canvas)).toBeGreaterThan(0);
  await shot(page, info, "kb-dense");
  // ノードを 1 つ選ぶ（隣接だけがはっきりし、その辺の文字が出る。見た目は screenshot で確かめる）。
  await canvas.focus();
  await page.keyboard.press("ArrowRight");
  await expect(area.getByTestId("wiki-graph-announcement")).toContainText("を選択しました");
  await shot(page, info, "kb-dense-selected");
  await page.keyboard.press("Escape");
  // 関係の種類を「例外」だけにすると、その 17 本だけになり、すべての辺に種類の文字を出す。
  for (const kind of ["reference", "prerequisite", "continuation"]) await area.getByTestId("wiki-graph-edge-kinds-" + kind).click();
  await expect.poll(() => graphCount(canvas, "edges")).toBe(17);
  await expect.poll(() => edgeLabels(canvas)).toBe("all");
  await shot(page, info, "kb-dense-one-kind");
  await page.getByTestId("wiki-graph-layout").click();
  await page.getByRole("option", { name: "階層", exact: true }).click();
  await expect.poll(() => graphCount(canvas, "edges")).toBe(17);
  await expect.poll(() => edgeLabels(canvas)).toBe("all");
  await expect(area.getByTestId("wiki-graph-edge-kinds-reference")).toHaveAttribute("aria-pressed", "false");
  // 「一覧」の関係の数は、図に出ている関係（絞り込みの前の全部）の数。
  await page.getByRole("tab", { name: "図の一覧" }).click();
  await expect(area.getByText("全 30 件")).toBeVisible();
  await expectNoPageOverflow(page);
});

test("原文の関係は 1 回で取り切り、図に無い原文からも展開でき、「さらに展開（残り n）」で無くなるまで続きを出す", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  // 当たりは 6 件。原文 1 の関係は 30 件（原文 2〜31）で、候補は合わせて 31 件。最初は 10 件だけを出す。
  const control = await data(page, { hits: Array.from({ length: 6 }, (_, i) => unit(i)), display: { initial_nodes: 10, expand_nodes: 8, max_nodes: 1000 } });
  await begin(page);
  await results(page).getByRole("button", { name: /合成の原文 1 / }).click();
  const panel = detail(page, phone);
  // 関係は「関係」のタブを開くまで読まない（選ぶたびに読むと、原文・線の照会と重なる。#5966）。
  await expect(panel.getByRole("button", { name: "原文を選ぶ" })).toBeVisible();
  expect(relationCalls(control)).toHaveLength(0);
  await panel.getByRole("tab", { name: "関係", exact: true }).click();
  // 関係の一覧は詳細の中でも共通のページング（25 件）。
  await expect(panel.getByRole("region", { name: "関係の一覧" }).getByRole("listitem")).toHaveCount(25);
  // 関係の種類（種類 2 × 向き 2）が 2 つ以上のときは、種類で絞り込める。一覧の横の詳細は、一覧と同じ高さにする（#7153）。
  await expect(panel.getByRole("group", { name: "直接の関係" }).getByRole("button")).toHaveCount(4);
  if (phone) await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  await page.getByRole("tab", { name: "図の一覧" }).click();
  await nodeList(page).getByRole("button", { name: /^合成の原文 1(?!\d)/ }).click();
  if (!phone) {
    const bottom = async (name: string) => { const box = (await page.locator(name).boundingBox())!; return box.y + box.height; };
    expect(Math.abs(await bottom(".wiki-explorer-main") - await bottom(".wiki-explorer-detail"))).toBeLessThan(1);
  }
  await panel.getByRole("button", { name: "関連を展開" }).click();
  await expect(page.getByRole("tab", { name: "関係図" })).toHaveAttribute("aria-selected", "true");
  const canvas = canvasOf(page);
  // 10 件 + 8 件と、残り（13 件）の「さらに展開」の点。
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(19);
  await expect(page.getByRole("button", { name: "さらに表示（残り 13 件）" })).toBeVisible();
  // 関係は 1 回の要求で取り切り、ページを繰り返して読まない（#5916）。
  expect(relationCalls(control).length).toBeGreaterThan(0);
  expect(relationCalls(control).every((u) => u.searchParams.get("limit") === "500" && u.searchParams.get("offset") === "0")).toBe(true);
  const more = () => page.locator("[data-graph-explorer] > div").first().evaluate((el, id) => {
    const cy = (el as unknown as { _cyreg: { cy: { getElementById(id: string): { data(key: string): string; emit(event: string): void } } } })._cyreg.cy;
    const point = cy.getElementById("more:" + id);
    const label = point.data("display").replace(/\s/g, "");
    point.emit("dbltap");
    return label;
  }, hash(1));
  expect(await more()).toBe("さらに展開（残り13件）");
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(27);
  expect(await more()).toBe("さらに展開（残り5件）");
  // 全部が出たら、「さらに展開」の点も「さらに表示」も消える。
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(31);
  await expect(page.getByRole("button", { name: /^さらに表示/ })).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("原文を選ぶと「チャットで質問」が画面の下端に出て、結果の枠とフォーカスはその上に収まる（#7144）", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  await data(page);
  for (const size of phone ? [{ width: 375, height: 812 }] : [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(size);
    await begin(page);
    for (const n of [1, 2, 3]) await rowCheckbox(page, n).check();
    const bar = page.locator(".wiki-selected-footer");
    // スクロールしなくても、欄の全部が表示範囲に入る（toBeInViewport は動かさずに測る）。
    await expect(page.getByRole("button", { name: "チャットで質問" })).toBeInViewport({ ratio: 1 });
    await expect(bar).toBeInViewport({ ratio: 0.99 }); // 1px 未満の端数は許す
    // Tab で結果の行とページ送りへ移っても、固定した欄の下に隠れない（WCAG 2.2 の 2.4.11）。
    await rowCheckbox(page, 1).focus();
    const pager = page.getByRole("navigation", { name: "検索結果の一覧" });
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press("Tab");
      const state = await page.evaluate(() => {
        const el = document.activeElement!;
        const footer = document.querySelector(".wiki-selected-footer")!;
        return { inBar: footer.contains(el), below: el.getBoundingClientRect().bottom - footer.getBoundingClientRect().top };
      });
      if (state.inBar) break;
      expect(state.below, `${size.width}px の ${i + 1} 回目の Tab`).toBeLessThanOrEqual(1);
    }
    await expect(pager.getByRole("button", { name: "次へ", exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
  }
  if (phone) {
    // タブ 3 つと全画面のボタンが 1 段に収まり、横に切れない。
    const tablist = page.getByRole("tablist", { name: "検索結果と関係" });
    expect(await tablist.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const [tabs, full] = [await tablist.boundingBox(), await page.getByRole("button", { name: "全画面で表示" }).boundingBox()];
    expect(full!.y).toBeLessThan(tabs!.y + tabs!.height);
    expect(full!.x).toBeGreaterThanOrEqual(tabs!.x + tabs!.width);
  } else {
    // 1080px の高さでは、結果の枠の下端（ページ送り）も欄の上に見える。
    const pager = page.getByRole("navigation", { name: "検索結果の一覧" });
    await page.evaluate(() => { for (const el of document.querySelectorAll("*")) el.scrollTop = 0; });
    await expect(pager).toBeInViewport({ ratio: 1 });
    expect((await pager.boundingBox())!.y + (await pager.boundingBox())!.height).toBeLessThanOrEqual((await page.locator(".wiki-selected-footer").boundingBox())!.y + 1);
  }
  // 全画面でも、どのタブを開いても欄が見える（詳細の本文が画面より高くても流れない）。
  if (!phone) await page.setViewportSize({ width: 1366, height: 560 });
  await page.getByTestId("graph-fullscreen").click();
  await expect(page.locator("[data-graph-screen]")).toBeVisible();
  for (const name of [/^関係図/, /^図の一覧/, /^検索結果/]) {
    await page.getByRole("tab", { name }).click();
    await expect(page.getByRole("button", { name: "チャットで質問" })).toBeInViewport({ ratio: 1 });
    if (phone || !name.test("図の一覧")) continue;
    // 詳細の本文が画面より高くても、詳細の操作は欄に隠れない。
    await nodeList(page).getByRole("button", { name: /合成の原文 1(?!\d)/ }).click();
    await detail(page, phone).getByRole("tab", { name: "関係" }).click();
    await expect(detail(page, phone).getByRole("listitem").nth(9)).toBeAttached();
    const gap = () => page.evaluate(() => document.querySelector(".wiki-selected-footer")!.getBoundingClientRect().top
      - document.querySelector(".pr-graph-inspector-foot")!.getBoundingClientRect().bottom);
    await expect.poll(gap).toBeGreaterThanOrEqual(-1);
  }
  await page.getByTestId("graph-fullscreen").click();
  if (phone) {
    // 行を開いて閉じた後に出る「詳細を開く」も、Tab で移ると欄の上に出る。
    await results(page).getByRole("button", { name: /合成の原文 1 / }).click();
    await detail(page, phone).getByRole("button", { name: "詳細を閉じる" }).click();
    const reopen = page.getByRole("button", { name: "詳細を開く" });
    await page.getByRole("navigation", { name: "検索結果の一覧" }).getByRole("button", { name: "次へ", exact: true }).focus();
    for (let i = 0; i < 4 && !(await reopen.evaluate((el) => el === document.activeElement)); i += 1) await page.keyboard.press("Tab");
    await expect(reopen).toBeFocused();
    await expect.poll(() => reopen.evaluate((el) => document.querySelector(".wiki-selected-footer")!.getBoundingClientRect().top
      - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(-1);
  }
  // 低い画面（拡大表示を含む）では、内容を覆わないように固定しない。
  await page.setViewportSize({ width: phone ? 375 : 1366, height: 400 });
  await expect(page.locator(".wiki-selected-footer")).toHaveCSS("position", "static");
});

test("関係の一覧は種類と名前を 1 行に並べ、文書名は別の文書のときだけ出す（#7144）", { tag: "@responsive" }, async ({ page }, info) => {
  await data(page);
  const [same, other] = [unit(1), unit(UNITS_PER_DOC)];
  await page.route(/\/relations(?:\?.*)?$/, (route) => route.fulfill({ json: ok({ items: [same, other].map((item) => ({ unit: item, scope: "same_document", direction: "outgoing", relation: "reference" })), total: 2, offset: 0, counts: {}, preview: [], has_more: false }) }));
  await begin(page);
  await results(page).getByRole("button", { name: /合成の原文 1 / }).click();
  const panel = detail(page, info.project.name === "mobile");
  await panel.getByRole("tab", { name: "関係", exact: true }).click();
  const rows = panel.getByRole("region", { name: "関係の一覧" }).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  // 関係の種類が 1 つだけなら、絞り込みは出さない（#7153）。
  await expect(panel.getByRole("group", { name: "直接の関係" })).toHaveCount(0);
  const [kind, name] = [await rows.first().getByText("参照", { exact: true }).boundingBox(), await rows.first().getByRole("button").boundingBox()];
  expect(kind!.y).toBeGreaterThanOrEqual(name!.y - 1);
  expect(kind!.y + kind!.height).toBeLessThanOrEqual(name!.y + name!.height + 1);
  expect(name!.x).toBeGreaterThan(kind!.x + kind!.width);
  await expect(rows.first()).not.toContainText(same.document_name);
  await expect(rows.last()).toContainText(other.document_name);
});

test("種類を選んで展開した続きを開いても別の種類は増えない", { tag: "@responsive" }, async ({ page }) => {
  // 原文 1 の関係は、参照 47 件と例外 1 件（原文 49）。最初は当たりの 6 件だけを出す。
  await data(page, {
    hits: Array.from({ length: 6 }, (_, i) => unit(i)),
    display: { initial_nodes: 6, expand_nodes: 25, max_nodes: 1000 },
    relations: Array.from({ length: 48 }, (_, i) => ({ unit: unit(i + 1), scope: "same_document", direction: "outgoing", relation: i === 47 ? "exception" : "reference" })),
  });
  await search(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(6);
  const host = page.locator("[data-graph-explorer] > div").first();
  await host.evaluate((el, id) => {
    const cy = (el as HTMLElement & { _cyreg: { cy: { getElementById(id: string): { select(): void } } } })._cyreg.cy;
    cy.getElementById(id).select();
  }, hash(1));
  await page.getByTestId("wiki-graph-selection-menu").click();
  await page.getByRole("menuitem", { name: "関係の種類を選んで展開" }).click();
  await page.getByRole("menuitem", { name: "参照", exact: true }).click();
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(32);
  await host.evaluate((el, id) => {
    const cy = (el as HTMLElement & { _cyreg: { cy: { getElementById(id: string): { emit(event: string): void } } } })._cyreg.cy;
    cy.getElementById("more:" + id).emit("dbltap");
  }, hash(1));
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(48);
});

test("関係の読み込みの失敗は詳細の同じ場所で再試行でき、Wiki 権限の無い利用者は開けない", async ({ page }, info) => {
  const control = await data(page, { failRelations: true });
  await begin(page);
  await results(page).getByRole("button", { name: /合成の原文 1 / }).click();
  const panel = detail(page, info.project.name === "mobile");
  await panel.getByRole("tab", { name: "関係", exact: true }).click();
  const retry = panel.getByRole("button", { name: /再試行|再読み込み/ });
  await expect(retry).toBeVisible();
  control.failRelations = false;
  await retry.click();
  await expect(panel.getByRole("region", { name: "関係の一覧" })).toBeVisible();
  await page.route("**/api/auth/me", (r) => r.fulfill({ json: ok(dbUser({ permissions: ["menu.search"] })) }));
  await page.reload();
  await expect(page.locator("#wiki-question")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Wiki 検索" })).toHaveCount(0);
});

test("原文の照合の失敗の「再試行」の間は失敗の表示を残し、押した「再試行」だけが回る", async ({ page }, info) => {
  await data(page);
  // 後から登録した route が先に呼ばれる。1 件目の原文の照合を失敗させ、再試行の応答は止める（#5955）。
  let failing = true;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(new RegExp(`/units/${hash(1)}(?:\\?|$)`), async (r) => {
    if (failing) return r.fulfill({ status: 503, json: { detail: "一時的な失敗" } });
    await held;
    return r.fallback();
  });
  await begin(page);
  // 照合に失敗すると選択は外れるので、check() ではなく押すだけにする。
  await rowCheckbox(page, 1).click();
  // 失敗の表示は検索結果の一覧の直前（一覧の領域の外）に出る。
  const failure = page.getByRole("tabpanel", { name: "検索結果" }).locator("[data-failure-layout]");
  const retry = failure.getByRole("button", { name: "再試行" });
  await expect(retry).toBeVisible();
  failing = false;
  await retry.click();
  await expect(retry).toHaveAttribute("aria-busy", "true");
  await expect(failure).toBeVisible();
  await expect(page.locator(".pr-spinner")).toHaveCount(1);
  await expect(retry.locator(".pr-spinner")).toHaveCount(1);
  await info.attach("wiki-pick-retry", { body: await page.screenshot(), contentType: "image/png" });
  release();
  await expect(failure).toHaveCount(0);
  await expect(rowCheckbox(page, 1)).toBeChecked();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("1 / 10 件");
});

test("原文の読み込み中に詳細を別の行へ移しても、選んだ原文が選択に入る (#7151)", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "一覧と詳細を並べて出す幅で確かめる");
  await data(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(new RegExp(`/units/${hash(1)}(?:\\?|$)`), async (r) => { await held; return r.fallback(); });
  await begin(page);
  // 詳細が原文を読み始めてから同じ原文を選び、読み終わる前に詳細を別の行へ移す。
  await results(page).getByRole("button", { name: /合成の原文 1(?!\d)/ }).click();
  await rowCheckbox(page, 1).click();
  await results(page).getByRole("button", { name: /合成の原文 2(?!\d)/ }).click();
  await expect(page.getByRole("complementary", { name: "詳細" }).getByRole("heading", { name: "合成の原文 2", exact: true })).toBeVisible();
  release();
  await expect(rowCheckbox(page, 1)).toBeChecked();
  await expect(page.getByTestId("selected-sources-count")).toHaveText("1 / 10 件");
  await expect(page.locator("[data-failure-layout]")).toHaveCount(0);
});

test("検索中の回転は 1 つだけで、検索の条件の行のボタンは「検索」だけ", { tag: "@responsive" }, async ({ page }, info) => {
  await data(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/wiki-search\/profiles\/[^/]+\/search\/stream\?/, async (r) => { await pending; return r.fallback(); });
  await page.goto("/wiki-search");
  await selectSearchAnswerProfile(page, profiles[0].name);
  await page.locator("#wiki-question").fill("資料の確認方法");
  const button = page.getByRole("button", { name: "検索", exact: true });
  await button.click();
  // 回っているのは処理の経過の今の工程だけ（検索ボタンは押せないだけ・結果の欄の 1 行の表示は出さない。#6247）。
  const progress = page.getByTestId("wiki-run-progress");
  await expect(progress).toContainText("検索の準備");
  await expect(button).toBeDisabled();
  await expect(button).not.toHaveAttribute("aria-busy", "true");
  await expect(page.getByTestId("wiki-wait-results")).toHaveCount(0);
  await shot(page, info, "process-running");
  release();
  await expect(page.getByRole("heading", { name: "検索結果と関係" })).toBeVisible();
  await expect(button).toBeEnabled();
  await expect(page.getByRole("button", { name: "新しい検索を開始" })).toHaveCount(0);
});

test("Wiki 検索の処理の経過は RAG 検索と同じ部品で、終わった後も結果の上に段を出す (#6247)", { tag: "@responsive" }, async ({ page }, info) => {
  const control = await data(page);
  await begin(page);
  const progress = page.getByTestId("wiki-run-progress");
  await expect(progress).toBeVisible();
  // 結果の上に出る（検索の条件と結果の間）。
  const top = (await progress.boundingBox())!.y;
  expect(top).toBeLessThan((await page.getByRole("heading", { name: "検索結果と関係" }).boundingBox())!.y);
  await page.getByTestId("wiki-run-progress-summary").click();
  for (const name of WIKI_STAGES) await expect(progress).toContainText(name);
  await expectNoPageOverflow(page);
  await shot(page, info, "process-done");
  // ダークでも同じ形（撮るだけ。色は共有の部品の token）。
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await shot(page, info, "process-done-dark");
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  // ページ送りは記録しない読み出しで、処理の経過は検索の 1 回のまま残る。
  const streams = () => control.calls.filter((u) => u.pathname.endsWith("/search/stream")).length;
  expect(streams()).toBe(1);
  await page.getByRole("button", { name: "次へ" }).click();
  await expect.poll(() => control.calls.some((u) => u.pathname.endsWith("/search") && u.searchParams.get("offset") === "25")).toBe(true);
  expect(streams()).toBe(1);
  await expect(progress).toBeVisible();
  // ページ送りの読み出しが失敗しても、「再試行」は記録しない読み出しのまま（実行履歴に 2 件目を作らない）。
  let failNext = true;
  await page.route(/\/wiki-search\/profiles\/[^/]+\/search\?.*offset=50/, (r) => {
    if (!failNext) return r.fallback();
    failNext = false;
    return r.fulfill({ status: 503, json: { detail: "一時的な失敗" } });
  });
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "再試行" }).click();
  await expect.poll(() => control.calls.some((u) => u.pathname.endsWith("/search") && u.searchParams.get("offset") === "50")).toBe(true);
  await expect(results(page).getByRole("listitem").first()).toBeVisible();
  expect(streams()).toBe(1);
});

test("検索できるナレッジベースが無いプロファイルで Enter を押しても、処理の経過を始めず、別のプロファイルで検索できる (#6247)", async ({ page }) => {
  await data(page);
  // プロファイル B は検索できるナレッジベースが無い。
  await page.route(new RegExp(`/api/wiki-search/profiles/${profiles[1].id}/scope(?:\\?.*)?$`), (r) =>
    r.fulfill({ json: ok({ knowledge_bases: [], selection_limit: 10, graph_display: DISPLAY }) }),
  );
  await page.goto("/wiki-search");
  await selectSearchAnswerProfile(page, profiles[1].name);
  const button = page.getByRole("button", { name: "検索", exact: true });
  await expect(button).toBeDisabled();
  await page.locator("#wiki-question").fill("資料の確認方法");
  await page.locator("#wiki-question").press("Enter");
  await expect(page.getByTestId("wiki-run-progress")).toHaveCount(0);
  await selectSearchAnswerProfile(page, profiles[0].name);
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByRole("heading", { name: "検索結果と関係" })).toBeVisible();
});

test("Wiki 検索が失敗したら、処理の経過は失敗で終わり、再試行は記録する検索としてやり直す (#6247)", { tag: "@responsive" }, async ({ page }) => {
  const control = await data(page);
  // 1 回目の配信は失敗し、再試行の配信は成功する（trace も送った回に合わせる）。
  let streams = 0;
  await mockTraceApi(page, () => savedSpanProgress(WIKI_RUN_ID, streams > 1 ? wikiRunSpans() : wikiRunSpans(2, "failed"), { terminal: streams > 1 ? "done" : "failed" }));
  await page.route(/\/wiki-search\/profiles\/[^/]+\/search\/stream\?/, (r) => {
    streams += 1;
    if (streams > 1) return r.fallback();
    return r.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `event: run\ndata: ${JSON.stringify({ trace_id: WIKI_RUN_ID })}\n\nevent: error\ndata: ${JSON.stringify({ trace_id: WIKI_RUN_ID, message: "Wiki の検索中にエラーが発生しました。" })}\n\n`,
    });
  });
  await page.goto("/wiki-search");
  await selectSearchAnswerProfile(page, profiles[0].name);
  await page.locator("#wiki-question").fill("資料の確認方法");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Wiki の検索中にエラーが発生しました。" })).toBeVisible();
  const progress = page.getByTestId("wiki-run-progress");
  await page.getByTestId("wiki-run-progress-summary").click();
  await expect(progress).toContainText(WIKI_STAGES[1]);
  await expect(progress).not.toContainText(WIKI_STAGES[5]);
  // 記録しない読み出しで結果を出し直さない（失敗は失敗のまま見せる）。
  expect(control.calls.filter((u) => u.pathname.endsWith("/search")).length).toBe(0);
  await expect(page.getByRole("button", { name: "検索", exact: true })).toBeEnabled();
  await expectNoPageOverflow(page);
  await page.getByRole("button", { name: "再試行" }).click();
  await expect(page.getByRole("heading", { name: "検索結果と関係" })).toBeVisible();
  await page.getByRole("tab", { name: "検索結果" }).click();
  await expect(results(page).getByRole("listitem").first()).toBeVisible();
  expect(control.calls.filter((u) => u.pathname.endsWith("/search/stream")).length).toBe(1);
  expect(control.calls.filter((u) => u.pathname.endsWith("/search")).length).toBe(0);
  await expect(progress).toContainText(WIKI_STAGES[5]);
});

test("検索前の案内は RAG 検索と同じ箱と文で、プロファイルが無いときは作成の導線を出す (#6243・#7159)", { tag: "@responsive" }, async ({ page }) => {
  await data(page);
  await page.goto("/wiki-search");
  // プロファイルが未選択でも、検索前の案内を白い箱の中に出す。
  const guide = page.locator("[data-card]").filter({ hasText: "質問を入力して「検索」を押してください。" });
  await expect(guide).toBeVisible();
  // 足りない欄は「検索」を押したときに欄の下で知らせ、先の欄へフォーカスを移す。
  const run = page.getByRole("button", { name: "検索", exact: true });
  const noProfile = page.getByText("対象の検索・回答プロファイルを選択してください。");
  const noQuestion = page.getByText("質問を入力してください。");
  await expect(noProfile.or(noQuestion)).toHaveCount(0);
  await run.click();
  await expect(noProfile).toBeVisible();
  await expect(noQuestion).toBeVisible();
  await expect(page.locator("#wiki-search-profile")).toBeFocused();
  await expectNoPageOverflow(page);
  await selectSearchAnswerProfile(page, profiles[0].name);
  await expect(noProfile).toHaveCount(0);
  await page.locator("#wiki-question").press("Enter");
  await expect(noQuestion).toBeVisible();
  await expect(page.locator("#wiki-question")).toBeFocused();
  await expect(guide).toBeVisible();
  // プロファイルが 1 件も無いときは、質問の欄を出さず、RAG 検索と同じ案内と作成の導線だけを出す。
  await page.route("**/api/search-answer-profiles**", (r) => r.fulfill({ json: ok(paged([])) }));
  await page.reload();
  const create = page.locator("[data-card]").filter({ hasText: "検索・回答プロファイルを作成してください" });
  await expect(create.getByRole("button", { name: "検索・回答プロファイルを作成" })).toBeVisible();
  await expect(page.locator("#wiki-question")).toHaveCount(0);
});

test("関係の詳細の長い名前は欄の幅で折り返し、画面に横のあふれを作らない", { tag: "@responsive" }, async ({ page }, info) => {
  // 関係の先の原文の見出しとファイル名を長くする（合わせて 100 字を超える。#6054）。
  const long = { label: "第三条（" + "合成の長い見出し".repeat(8) + "）", document_name: "A".repeat(24) + "_" + "合成の長い資料名".repeat(8) + ".json" };
  await data(page, {
    hits: [unit(0)],
    relations: [...related.slice(0, 3), { ...related[0], relation: "warning" }].map((item) => ({ ...item, unit: { ...item.unit!, ...long } })),
  });
  await begin(page);
  await rowCheckbox(page, 1).check();
  await page.getByRole("tab", { name: "関係図" }).click();
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "edges")).toBeGreaterThan(0);
  // 線は画布（canvas）に描くので DOM に無い。線を選ぶ操作は、図の選択（Cytoscape）で起こす。
  await page.locator("[data-graph-explorer] > div").first().evaluate((host) => {
    const cy = (host as HTMLElement & { _cyreg: { cy: { elements(selector: string): { unselect(): void }; edges(): { first(): { select(): void } } } } })._cyreg.cy;
    cy.elements(":selected").unselect();
    cy.edges().first().select();
  });
  // 狭い画面は、選んだ関係の詳細を下のシートに出す。
  if (info.project.name === "mobile") await page.getByRole("button", { name: "詳細を開く", exact: true }).click();
  const edgeDetail = page.getByTestId("wiki-edge-detail");
  await expect(edgeDetail).toBeVisible();
  await expect(edgeDetail.getByRole("region", { name: "関係の始点の原文", exact: true })).toContainText("照合済みの合成原文");
  await expect(detail(page, info.project.name === "mobile").getByRole("heading", { name: "例外・警告" })).toBeVisible();
  const name = long.label + "（" + long.document_name + "）";
  const end = edgeDetail.getByRole("button", { name, exact: true });
  await expect(end).toBeVisible();
  await end.scrollIntoViewIfNeeded();
  // 名前は切らずに全部を出し、詳細の幅の中で複数行に折り返す（1 行の高さは 32px）。
  const [box, frame] = [await end.boundingBox(), await edgeDetail.boundingBox()];
  expect(box!.x).toBeGreaterThanOrEqual(frame!.x);
  expect(box!.x + box!.width).toBeLessThanOrEqual(frame!.x + frame!.width + 0.5);
  expect(box!.height).toBeGreaterThan(40);
  expect(await end.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  expect(await edgeDetail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expectNoPageOverflow(page);
  await shot(page, info, "wiki-edge-long-names");
  if (info.project.name === "desktop") {
    const compact = await page.addStyleTag({ content: ".wiki-explorer-detail { max-height: 12rem }" });
    await expect.poll(() => edgeDetail.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    })).toBeGreaterThan(0);
    await compact.evaluate((el) => { el.parentNode?.removeChild(el); });
    // 768px 以上でも 54rem に満たなければ、1 列の下段に詳細を置く。
    const stacked = await page.addStyleTag({ content: "html { font-size: 16px !important } .wiki-explorer-shell { width: 800px }" });
    await expect.poll(() => edgeDetail.evaluate((el) => el.clientHeight)).toBeGreaterThan(120);
    await expect(page.locator("aside.pr-graph-inspector")).toHaveCSS("contain", "none");
    await stacked.evaluate((el) => { el.parentNode?.removeChild(el); });
  }
  // 短い名前の端は 1 行の高さのまま。
  const short = edgeDetail.getByRole("button", { name: /^合成の原文 1（/ });
  expect((await short.boundingBox())!.height).toBeLessThanOrEqual(info.project.name === "mobile" ? 44 : 32);
  // 複数のノードを選んだときの一覧も、長い名前を折り返して欄に収める。
  const phone = info.project.name === "mobile";
  if (phone) { await page.keyboard.press("Escape"); await expect(page.getByRole("dialog", { name: "詳細" })).toHaveCount(0); }
  await page.locator("[data-graph-explorer] > div").first().evaluate((host) => {
    const cy = (host as HTMLElement & { _cyreg: { cy: { elements(selector: string): { unselect(): void }; nodes(): { select(): void } } } })._cyreg.cy;
    cy.elements(":selected").unselect();
    cy.nodes().select();
  });
  if (phone) await page.getByRole("button", { name: "詳細を開く", exact: true }).click();
  const panel = detail(page, phone);
  const rows = panel.getByRole("button", { name: /合成の長い見出し/ });
  await expect(rows).toHaveCount(3);
  for (const row of await rows.all()) {
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  }
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expectNoPageOverflow(page);
  await shot(page, info, "wiki-multi-long-names");
  // 一覧から長い名前のノードを開いた詳細も、欄と画面からはみ出さない。
  await rows.first().click();
  await expect(panel.getByRole("heading", { name: /合成の長い見出し/ }).first()).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expectNoPageOverflow(page);
  await shot(page, info, "wiki-node-long-names");
  if (phone) {
    // 長い見出しの原文を選んだ狭い画面でも、下端バーの「詳細を開く」ボタンが潰れて切れない（#6123）。
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "詳細" })).toHaveCount(0);
    const openBtn = page.getByRole("button", { name: "詳細を開く", exact: true });
    await expect(openBtn).toBeVisible();
    expect(await openBtn.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
});

test("狭い画面の詳細のシートは、一覧からノードを開いて押した行が消えた後も、Escape で閉じて開くボタンへフォーカスを戻す (#6066)", { tag: "@responsive" }, async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "詳細を下のシートに出す幅で確かめる");
  await data(page);
  await begin(page);
  await rowCheckbox(page, 1).check();
  await page.getByRole("tab", { name: "関係図" }).click();
  await expect.poll(() => graphCount(canvasOf(page), "nodes")).toBeGreaterThan(1);
  // 画布の点は DOM に無いので、複数のノードの選択は図の選択（Cytoscape）で起こす。
  await page.locator("[data-graph-explorer] > div").first().evaluate((host) => {
    const cy = (host as HTMLElement & { _cyreg: { cy: { elements(selector: string): { unselect(): void }; nodes(): { select(): void } } } })._cyreg.cy;
    cy.elements(":selected").unselect();
    cy.nodes().select();
  });
  await page.getByRole("button", { name: "詳細を開く", exact: true }).click();
  const sheet = detail(page, true);
  await expect(sheet).toBeVisible();
  // 一覧の行を押すと、シートの中身がそのノードの詳細へ替わり、押した行（フォーカスを持つ要素）は消える。
  await sheet.getByRole("button", { name: /合成の原文/ }).first().click();
  await expect(sheet.getByRole("heading", { name: /合成の原文/ }).first()).toBeVisible();
  // フォーカスは画面の外（body）へ落ちず、シートへ戻る。
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("dialog");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "詳細" })).toHaveCount(0);
  // 閉じたら、開く前にフォーカスがあった「詳細を開く」へ戻る（シートを開いている間もボタンを描いたままにする）。
  await expect(page.getByRole("button", { name: "詳細を開く", exact: true })).toBeFocused();
});

test("詳細の「選択を中心に表示」は、見えているノードも中心に置き、ツールバーの同じ名前のボタンと同じ位置にする", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "詳細と図を並べて出す幅で確かめる");
  await data(page);
  await begin(page);
  await rowCheckbox(page, 1).check();
  await page.getByRole("tab", { name: "関係図" }).click();
  await expect.poll(() => graphCount(canvasOf(page), "nodes")).toBeGreaterThan(5);
  type Cy = { width(): number; height(): number; zoom(v?: number): number; elements(s: string): { unselect(): void }; nodes(s?: string): { filter(f: (n: Node) => boolean): Node[]; length: number; [index: number]: Node } };
  type Node = { id(): string; renderedPosition(): { x: number; y: number }; select(): void };
  const host = page.locator("[data-graph-explorer] > div").first();
  // 画布の中に見えていて、中心から最も遠い原文のノードを選ぶ（画布の線・点は DOM に無いので、図の選択で起こす）。
  const pickFar = () => host.evaluate((el) => {
    const cy = (el as unknown as { _cyreg: { cy: Cy } })._cyreg.cy;
    const [cx, cyy] = [cy.width() / 2, cy.height() / 2];
    const away = (n: Node) => Math.hypot(n.renderedPosition().x - cx, n.renderedPosition().y - cyy);
    const visible = cy.nodes().filter((n) => { const p = n.renderedPosition(); return !n.id().startsWith("more:") && p.x > 40 && p.y > 40 && p.x < cy.width() - 40 && p.y < cy.height() - 40; });
    const far = [...visible].sort((a, b) => away(b) - away(a))[0];
    cy.elements(":selected").unselect();
    far.select();
    return far.id();
  });
  const where = () => host.evaluate((el) => {
    const cy = (el as unknown as { _cyreg: { cy: Cy } })._cyreg.cy;
    const p = cy.nodes(":selected")[0].renderedPosition();
    return { x: p.x, y: p.y, cx: cy.width() / 2, cy: cy.height() / 2, zoom: cy.zoom() };
  });
  const buttons = page.getByRole("button", { name: "選択を中心に表示", exact: true });
  await pickFar();
  await expect(buttons).toHaveCount(2);
  const before = await where();
  expect(Math.hypot(before.x - before.cx, before.y - before.cy)).toBeGreaterThan(80);
  await shot(page, info, "wiki-center-before");
  // 詳細のボタン（後ろ）。見えているノードでも中心へ動く。
  await buttons.last().click();
  await expect.poll(async () => Math.abs((await where()).x - before.cx)).toBeLessThan(2);
  const byDetail = await where();
  await shot(page, info, "wiki-center-after");
  // 縦は、図の上のツールバーを避けた範囲の中心（画布の中心から 40px 以内）。
  expect(Math.abs(byDetail.y - byDetail.cy)).toBeLessThan(40);
  // 図を動かしてから、ツールバーのボタン（前）を押すと同じ位置・同じ縮尺になる。
  await host.evaluate((el) => { const cy = (el as unknown as { _cyreg: { cy: { panBy(p: { x: number; y: number }): void; zoom(v: number): void } } })._cyreg.cy; cy.zoom(0.6); cy.panBy({ x: 150, y: 90 }); });
  await buttons.first().click();
  await expect.poll(async () => Math.abs((await where()).x - byDetail.x)).toBeLessThan(2);
  const byToolbar = await where();
  expect(Math.abs(byToolbar.y - byDetail.y)).toBeLessThan(2);
  expect(byToolbar.zoom).toBeCloseTo(byDetail.zoom, 2);
});

test("「複数選択」をオンにすると、修飾キーもドラッグも使わずに違う種類の 2 つのノードを選び、メニューから間の関係を表示できる（375px はタップだけ） (#6317・#6331)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const control = await data(page, { hits: Array.from({ length: 6 }, (_, n) => unit(n)), relations: related.slice(0, 5) });
  await begin(page);
  await rowCheckbox(page, 1).check();
  await page.getByRole("tab", { name: "関係図" }).click();
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBeGreaterThan(5);
  const host = page.locator("[data-graph-explorer] > div").first();
  type Point = { x: number; y: number };
  type Node = { id(): string; renderedPosition(): Point; selected(): boolean };
  type Cy = { width(): number; height(): number; getElementById(id: string): Node; nodes(selector?: string): Node[] & { map<T>(f: (n: Node) => T): T[] } };
  // 選んだ原文（種類「選んだ原文」）と、その次の段の原文（種類「原文」）。画布の中は DOM に無いので、位置は図から読む。
  const at = (id: string) => host.evaluate((el, wanted) => {
    const cy = (el as unknown as { _cyreg: { cy: Cy } })._cyreg.cy;
    const node = cy.getElementById(wanted);
    return { ...node.renderedPosition(), selected: node.selected(), width: cy.width(), height: cy.height() };
  }, id);
  const selectedIds = () => host.evaluate((el) => (el as unknown as { _cyreg: { cy: Cy } })._cyreg.cy.nodes(":selected").map((n) => n.id()).sort());
  const [picked, neighbor] = [hash(1), hash(2)];
  // 配置が落ち着いてから、全体を収めて押す（操作の行・端に重ならない位置）。
  let last = await at(neighbor);
  await expect.poll(async () => { const next = await at(neighbor); const same = Math.hypot(next.x - last.x, next.y - last.y) < 0.5; last = next; return same; }).toBe(true);
  await page.getByRole("button", { name: "図全体を収める", exact: true }).click();
  // 広い画面は選んだ原文を選んだ状態で開くので、選択を外してから始める（Escape）。
  await canvas.focus();
  await page.keyboard.press("Escape");
  await expect.poll(selectedIds).toEqual([]);
  const toggle = page.getByTestId("wiki-graph-multi-select");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await shot(page, info, "multi-select-off");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const frame = (await host.boundingBox())!;
  for (const id of [picked, neighbor]) {
    const p = await at(id);
    expect(p.x).toBeGreaterThan(8);
    expect(p.y).toBeGreaterThan(8);
    // 狭い画面はタップ（タッチ）、広い画面は修飾キーなしのクリック。
    if (phone) await page.touchscreen.tap(frame.x + p.x, frame.y + p.y);
    else await page.mouse.click(frame.x + p.x, frame.y + p.y);
  }
  await expect.poll(selectedIds).toEqual([picked, neighbor].sort());
  await expect(page.getByTestId("wiki-graph-selected-count")).toHaveText("2 件を選択");
  await shot(page, info, "multi-select-two");
  // もう一度押すと選択から外す（ほかの選択は残す）。
  const again = await at(neighbor);
  if (phone) await page.touchscreen.tap(frame.x + again.x, frame.y + again.y);
  else await page.mouse.click(frame.x + again.x, frame.y + again.y);
  await expect.poll(selectedIds).toEqual([picked]);
  if (phone) {
    // 狭い画面はタップだけで進める（もう一度タップして加える）。
    await page.touchscreen.tap(frame.x + again.x, frame.y + again.y);
    await expect.poll(selectedIds).toEqual([picked, neighbor].sort());
  } else {
    // キーボード: 矢印キーでは選択を変えずに移り、Space で加える・外す。
    await canvas.focus();
    await page.keyboard.press("Space");
    await expect.poll(selectedIds).toEqual([picked, neighbor].sort());
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await selectedIds()).length).toBe(2);
  }
  // 選んだ 2 つをまとめて操作するメニュー。狭い画面は操作の行のボタンをタップして開き（2 本指のタップの代わり。
  // #6331）、広い画面は右クリック（修飾キーなしのクリック）。項目は同じ。
  const menuButton = page.getByTestId("wiki-graph-selection-menu");
  await expect(menuButton).toBeEnabled();
  if (phone) {
    const box = (await menuButton.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  } else {
    const p = await at(neighbor);
    await page.mouse.click(frame.x + p.x, frame.y + p.y, { button: "right" });
  }
  const menu = page.getByRole("menu", { name: "ノードの操作" });
  await expect(menu.getByRole("menuitem", { name: "選択した 2 件を外す" })).toBeVisible();
  await shot(page, info, "multi-select-menu");
  const connections = () => control.connected.map((asked) => [...asked.unit_ids].sort().join(","));
  const before = (await connections()).length;
  const completed = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/connections") &&
      (response.request().postDataJSON() as { unit_ids: string[] }).unit_ids.sort().join(",") === [picked, neighbor].sort().join(",");
  });
  await menu.getByRole("menuitem", { name: "選択したノードの間の関係を表示" }).click();
  // 押した後の照会が、選んだ 2 つの間の関係を求める。
  await expect.poll(async () => (await connections()).slice(before)).toEqual([[picked, neighbor].sort().join(",")]);
  // 照会開始時の位置は、待機表示が消えると変わる。応答後の画布でクリック位置を取り直す。
  await (await completed).finished();
  await expect(page.getByTestId("wiki-wait-results")).toHaveCount(0);
  // オフに戻すと、押したノードだけを選ぶ（今までどおり）。
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  // 照会後に操作欄が再配置されるので、画布の寸法が安定してから座標を読む。
  await host.evaluate(waitForGraphViewport);
  const currentFrame = (await host.boundingBox())!;
  const one = await at(picked);
  if (phone) await page.touchscreen.tap(currentFrame.x + one.x, currentFrame.y + one.y);
  else await page.mouse.click(currentFrame.x + one.x, currentFrame.y + one.y);
  await expect.poll(selectedIds).toEqual([picked]);
  await expectNoPageOverflow(page);
});

test("関係の読み込みの表示が消えて図が上へ動いた後も、ノードを見えている位置でつかんで動かせる", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "マウスのドラッグで確かめる");
  // 図の全体をスクロールなしで出す（スクロールすると Cytoscape が図の枠の位置を取り直すので、ずれが隠れる。#6056）。
  await page.setViewportSize({ width: 1280, height: 1400 });
  await data(page, { hits: Array.from({ length: 6 }, (_, n) => unit(n)), display: { initial_nodes: 12, expand_nodes: 5, max_nodes: 1000 } });
  // 関係の照会を遅くして、図の上に読み込みの表示が出ている間を作る。
  await page.route(/\/relations(?:\?.*)?$/, async (r) => { await new Promise((done) => setTimeout(done, 1200)); await r.fallback(); });
  await search(page);
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(12);
  const host = page.locator("[data-graph-explorer] > div").first();
  await host.evaluate((el, id) => {
    (el as unknown as { _cyreg: { cy: { getElementById(id: string): { emit(event: string): void } } } })._cyreg.cy.getElementById(id).emit("dbltap");
  }, hash(1));
  const waiting = page.getByTestId("wiki-wait-results");
  await expect(waiting).toBeVisible();
  const loading = (await host.boundingBox())!;
  // 読み込みの表示が消えるまで、図の上でポインターを動かし続ける（タブを押してから図へポインターを移して待つ動き）。
  // Cytoscape はポインターが動いたときに図の枠の位置を控え、タブなどの切り替えの動き（transition）の終わりで
  // 控えを捨てる。読み込みの表示が消える直前まで動かして、控えを持ったまま図が上へ動く状態にする。
  for (let step = 0; (await waiting.count()) > 0; step += 1) {
    await page.mouse.move(loading.x + 200 + (step % 2) * 4, loading.y + 150);
    await page.waitForTimeout(60);
  }
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(18);
  type Point = { x: number; y: number };
  type Node = { id(): string; renderedPosition(): Point; position(): Point; selected(): boolean; renderedOuterWidth(): number };
  type Cy = { width(): number; height(): number; zoom(): number; pan(): Point; nodes(): { filter(f: (n: Node) => boolean): Node[] }; getElementById(id: string): Node };
  const nodeAt = (id?: string) => host.evaluate((el, wanted) => {
    const cy = (el as unknown as { _cyreg: { cy: Cy } })._cyreg.cy;
    // 図の操作の欄（右上）と端を避けた、動かす余地のある原文のノード。
    const node = wanted ? cy.getElementById(wanted) : cy.nodes().filter((n) => { const p = n.renderedPosition(); return !n.id().startsWith("more:") && p.x > 80 && p.y > 120 && p.x < cy.width() - 200 && p.y < cy.height() - 140; })[0];
    // x・y は画面の上の位置（図の枠の左上から）、model は図の中の位置（図の全体を動かしても変わらない）。
    return { id: node.id(), ...node.renderedPosition(), model: { ...node.position() }, pan: { ...cy.pan() }, zoom: cy.zoom(), selected: node.selected() };
  }, id);
  // 連続する2回の取得が同一フレーム内で終わることがある。読み込み表示が消えた後の
  // 画布の移動とリサイズが収まってから、ドラッグ前の節点と表示位置を記録する。
  await host.evaluate(waitForGraphViewport);
  let settled = await nodeAt();
  await expect.poll(async () => { const next = await nodeAt(settled.id); const same = Math.hypot(next.x - settled.x, next.y - settled.y) < 0.5; settled = next; return same; }).toBe(true);
  const frame = (await host.boundingBox())!;
  // 読み込みの表示が消えた分だけ、図は上へ動いている。
  expect(loading.y - frame.y).toBeGreaterThan(20);
  await shot(page, info, "wiki-drag-before");
  // 力学の配置は毎回変わる。置いた先に別のノードが重なると、クリックは上のノードを選ぶ（正しい動き）ので、空いた所へ動かす（#7196）。
  const move = (await host.evaluate((el, id) => {
    const cy = (el as unknown as { _cyreg: { cy: Cy } })._cyreg.cy;
    const node = cy.getElementById(id);
    const from = node.renderedPosition();
    const others = cy.nodes().filter((n) => n.id() !== id);
    return [[90, 60], [90, -60], [-90, 60], [-90, -60], [0, 110], [0, -110], [110, 0], [-110, 0]].map(([x, y]) => ({ x, y })).find((by) => {
      const to = { x: from.x + by.x, y: from.y + by.y };
      return to.x > 40 && to.y > 100 && to.x < cy.width() - 40 && to.y < cy.height() - 40
        && others.every((n) => Math.hypot(n.renderedPosition().x - to.x, n.renderedPosition().y - to.y) > (n.renderedOuterWidth() + node.renderedOuterWidth()) / 2 + 8);
    });
  }, settled.id))!;
  expect(move, "重ならずに置ける場所").toBeTruthy();
  await page.mouse.move(frame.x + settled.x, frame.y + settled.y);
  await page.mouse.down();
  await page.mouse.move(frame.x + settled.x + move.x, frame.y + settled.y + move.y, { steps: 8 });
  await page.mouse.up();
  const moved = await nodeAt(settled.id);
  await shot(page, info, "wiki-drag-after");
  // 図の全体は動かず（背景をつかんでいない）、つかんだノードだけが、ポインターを動かした分だけ動く。
  expect(moved.pan).toEqual(settled.pan);
  expect(Math.abs(moved.model.x - settled.model.x - move.x / settled.zoom)).toBeLessThan(3);
  expect(Math.abs(moved.model.y - settled.model.y - move.y / settled.zoom)).toBeLessThan(3);
  // 見えている位置のクリックは、そのノードを選ぶ。
  await page.mouse.click(frame.x + moved.x, frame.y + moved.y);
  await expect.poll(async () => (await nodeAt(settled.id)).selected).toBe(true);
});

test("詳細は「検索結果」だけ初めから開き、図では選ぶと開いて左端と間隔がそろう（#7143）", async ({ page, isMobile }) => {
  test.skip(isMobile, "狭い幅の詳細はシートで、選ぶまで出さない");
  await data(page);
  await begin(page);
  const details = page.getByRole("complementary", { name: "詳細" });
  await expect(details).toBeVisible();
  await rowCheckbox(page, 1).check();
  await page.getByRole("tab", { name: "関係図" }).click();
  await expect.poll(() => graphCount(canvasOf(page), "nodes")).toBeGreaterThan(1);
  await expect(details).toBeVisible();
  await expect.poll(async () => (await inspectorLayout(details)).insets).toEqual([1, 1, 1, 1]);
  expect((await inspectorLayout(details)).gap).toBeCloseTo(1, 1);
  // ナレッジベース詳細の図は、詳細を閉じて始める。
  await openKnowledgeBaseGraph(page);
  await expect.poll(() => graphCount(canvasOf(page), "nodes")).toBeGreaterThan(1);
  await expect(details).toHaveCount(0);
});

test("Wiki 検索はビューに応じて 2 列比を切り替え、前後移動・図外案内・単一 KB 時の重複省略が効く (#6110)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  // 図は関連の高い 2 件だけを出す（3 件目は図の外）。
  const display = { ...DISPLAY, initial_nodes: 2 };
  await data(page, { display });
  // 単一 KB のプロファイルを模擬して、検索条件の KB 欄と一覧行の KB 名が省略されることを確かめる。
  await page.route(/\/api\/wiki-search\/profiles\/[^/]+\/scope(?:\?.*)?$/, (r) =>
    r.fulfill({ json: ok({ knowledge_bases: [kbs[0]], selection_limit: 10, graph_display: display }) }),
  );
  await begin(page);
  await expect(page.locator("#wiki-search-kb")).toHaveCount(0);
  await expect(results(page)).not.toContainText("ナレッジベース A");

  // 1 件目を開き、詳細の前後移動ボタンで 2 件目へ移れる（desktop）。原文は ExcerptContent で lang が付く。
  await results(page).getByRole("button", { name: /合成の原文 1 / }).click();
  const panel = detail(page, phone);
  await expect(panel.getByText("照合済みの合成原文 1。")).toBeVisible();
  await expect(panel.locator("p[lang='ja']").first()).toContainText("照合済みの合成原文 1。");
  if (!phone) {
    const [listBox, detailBox] = [await results(page).boundingBox(), await panel.boundingBox()];
    expect(detailBox!.width).toBeGreaterThan(listBox!.width);
    await panel.getByRole("button", { name: "次の項目", exact: true }).click();
    await expect(panel.getByText("照合済みの合成原文 2。")).toBeVisible();
    await panel.getByRole("button", { name: "前の項目", exact: true }).click();
    await expect(panel.getByText("照合済みの合成原文 1。")).toBeVisible();
    // キーボードで続けて移れる（項目が変わっても、押したボタンにフォーカスが残る。#7143）。
    const next = panel.getByRole("button", { name: "次の項目", exact: true });
    await next.focus();
    for (const n of [2, 3]) {
      await page.keyboard.press("Enter");
      await expect(panel.getByText(`照合済みの合成原文 ${n}。`)).toBeVisible();
      await expect(next).toBeFocused();
    }
    await results(page).getByRole("button", { name: /合成の原文 1 / }).click();
    await expect(panel.getByText("照合済みの合成原文 1。")).toBeVisible();
  } else {
    await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  }

  // 図に出ていない 3 件目を開いたまま関係図へ移ると、詳細に図外案内が出て、図側が主幅になる。
  await results(page).getByRole("button", { name: /合成の原文 3 / }).click();
  await expect(panel.getByText("照合済みの合成原文 3。")).toBeVisible();
  if (phone) await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  await page.getByRole("tab", { name: "関係図" }).click();
  if (phone) await page.getByRole("button", { name: "詳細を開く", exact: true }).click();
  await expect(detail(page, phone).getByTestId("wiki-outside-graph-notice")).toBeVisible();
  if (!phone) {
    const [graphBox, detailBox] = [await canvasOf(page).boundingBox(), await panel.boundingBox()];
    expect(graphBox!.width).toBeGreaterThan(detailBox!.width);
  }
  await expectNoPageOverflow(page);
});

test("Wiki 検索結果に抜粋と関係件数を表示し、詳細の関係タブで長い関連対象名を折り返す (#6112)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  await data(page);
  const longLabel = "長い合成の関連対象見出し・複数条件が重なる場合の例外手順と確認事項一覧（詳細仕様テスト）";
  await page.route(/\/units\/[^/]+\/relations(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: ok({
        items: [{ unit: { ...unit(1), label: longLabel }, direction: "outgoing", scope: "same_document", relation: "exception" }],
        total: 1,
        offset: 0,
        counts: { exception: 1 },
        preview: [],
        has_more: false,
      }),
    }),
  );
  await begin(page);
  const firstRow = results(page).getByRole("button", { name: /合成の原文 1 / });
  await expect(firstRow).toContainText("合成の原文抜粋 1。一覧で確認できる要点。");
  await expect(firstRow.locator("[lang='ja']")).toContainText("合成の原文抜粋 1。");
  await expect(firstRow).toContainText("関係 30 件");
  // 関係が 0 件の行には関係件数を出さない。
  const secondRow = results(page).getByRole("button", { name: /合成の原文 2 / });
  await expect(secondRow).not.toContainText("関係 0 件");
  // 詳細の「関係」タブで長い関連対象名が折り返され、ボタンが横にあふれない。
  await firstRow.click();
  const panel = detail(page, phone);
  await panel.getByRole("tab", { name: "関係" }).click();
  const relButton = panel.getByRole("button", { name: longLabel });
  await expect(relButton).toBeVisible();
  const fits = await relButton.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  expect(fits).toBe(true);
  await expectNoPageOverflow(page);
});

test("同じ 2 点の間の種類の違う関係は 1 本の線にまとめ、章節に当たらない参照は文書へ結ぶ。検索方法の選択は無い (#6127)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const other = unit(UNITS_PER_DOC + 4);
  const target = files[2];
  await data(page, {
    hits: [unit(0)],
    relations: [
      { unit: other, direction: "outgoing", scope: "cross_document", relation: "reference" },
      { unit: other, direction: "outgoing", scope: "cross_document", relation: "prerequisite" },
      { unit: null, document: { document_id: target.id, name: target.name }, direction: "outgoing", scope: "cross_document", relation: "reference", target_name: "合成の参照先", target_section: "第 9 条" },
    ],
  });
  await begin(page);
  await expect(page.locator("#wiki-search-method")).toHaveCount(0);
  await results(page).getByRole("button", { name: /合成の原文 1 / }).click();
  const panel = detail(page, phone);
  await panel.getByRole("tab", { name: "関係", exact: true }).click();
  // 章節に当たらない参照は、文書（と原文の章節の表記）として開ける。
  await expect(panel.getByRole("button", { name: `${target.name} · 第 9 条` })).toBeVisible();
  if (phone) await panel.getByRole("button", { name: "詳細を閉じる" }).click();
  await page.getByRole("tab", { name: "関係図" }).click();
  const canvas = canvasOf(page);
  // 当たった原文・参照先の原文・参照先の文書の 3 点。参照と前提は 1 本にまとめる。
  await expect.poll(() => graphCount(canvas, "nodes")).toBe(3);
  await expect.poll(() => graphCount(canvas, "edges")).toBe(2);
  await shot(page, info, "merged-edges");
  await expectNoPageOverflow(page);
});

test("Wiki 検索に戻ると入力（質問・プロファイル・ナレッジベースの範囲）だけを戻し、検索は送り直さない (#6132)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const control = await data(page);
  await begin(page);
  // ナレッジベースの範囲はプロファイルの欄のすぐ右（同じ行）に置く。
  const profileBox = await page.getByRole("button", { name: /検索・回答プロファイル/ }).boundingBox();
  const kbBox = await page.locator("#wiki-search-kb").boundingBox();
  if (!phone) expect(kbBox!.x - (profileBox!.x + profileBox!.width)).toBeLessThan(40);
  await shot(page, info, "restore-before");
  await results(page).getByRole("button", { name: /合成の原文 1 / }).click();
  await detail(page, phone).getByRole("button", { name: "原文を選ぶ" }).click();
  if (phone) await detail(page, phone).getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(page.getByTestId("wiki-selected")).toBeVisible();
  const searches = () => control.calls.filter(isMainSearch).length;
  const before = searches();
  await page.goto("/history");
  await page.goto("/wiki-search");
  await expect(page.locator("#wiki-question")).toHaveValue("資料の確認方法");
  await expect(page.getByRole("button", { name: /検索・回答プロファイル/ })).toContainText(profiles[0].name);
  // 結果・選んだ原文は初期化し、「検索」を押すまで検索しない。
  await expect(page.getByText("検索結果と関係")).toHaveCount(0);
  await expect(page.getByTestId("wiki-selected")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(searches()).toBe(before);
  await shot(page, info, "restore-after");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByRole("heading", { name: "検索結果と関係" })).toBeVisible();
  expect(searches()).toBeGreaterThan(before);
  await expectNoPageOverflow(page);
});

test("題名がファイル名のままの原文単位でも、詳細の見出し・出典・関係に同じ名前を 2 回出さない (#6244)", { tag: "@responsive" }, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  // 題名の付け直しの前に保存された形（題名 = ファイル名・章節なし・位置の情報なし）。
  const name = unit(0).document_name;
  const stale = { ...unit(0), label: name, path: [] };
  await data(page, { hits: [stale] });
  await page.route(/\/units\/[0-9a-f]{64}(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: ok({
        ...stale,
        parent_id: null,
        source: { unit_id: stale.id, source_hash: hash(10000) },
        chunks: [{ document_id: stale.document_id, chunk_id: "c-0", file_name: name, text: "照合済みの合成原文 1。", score: 1, metadata: {} }],
        context: "公開済みの合成の案内。",
        possible_questions: [],
        unresolved: [],
      }),
    }),
  );
  await page.route(/\/units\/[^/]+\/relations(?:\?.*)?$/, (r) =>
    r.fulfill({
      json: ok({ items: [{ unit: { ...unit(1), label: name }, direction: "outgoing", scope: "same_document", relation: "exception" }], total: 1, offset: 0, counts: { exception: 1 }, preview: [], has_more: false }),
    }),
  );
  await begin(page);
  await results(page).getByRole("button", { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first().click();
  const panel = detail(page, phone);
  await expect(panel.getByRole("heading", { name, exact: true })).toBeVisible();
  // 見出しと出典の行で 1 回ずつ（見出しの下の行と、出典の行の 2 つ目には出さない）。
  await expect(panel.getByText("照合済みの合成原文 1。")).toBeVisible();
  await expect(panel.getByText(name)).toHaveCount(2);
  await panel.getByRole("tab", { name: "関係" }).click();
  await expect(panel.getByRole("button", { name, exact: true })).toBeVisible();
  // 関係の行はボタンの 1 回だけ（下の文書名の行は出さない）。見出しと合わせて 2 回。
  await expect(panel.getByText(name)).toHaveCount(2);
});

test("固定した点は放射状・階層・力学の配置と再配置で動かず、メニューで解除できる", { tag: "@responsive" }, async ({ page }) => {
  await data(page);
  await begin(page);
  await rowCheckbox(page, 1).check();
  await page.getByRole("tab", { name: "関係図" }).click();
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBeGreaterThan(5);
  await page.getByTestId("wiki-graph-kind-picked").click();
  const menu = page.getByTestId("wiki-graph-selection-menu");
  const selected = () => canvas.locator(":scope > div").first().evaluate((el) => {
    type Node = { id(): string; locked(): boolean; position(): { x: number; y: number } };
    const cy = (el as unknown as { _cyreg: { cy: { nodes(selector: string): Node[] } } })._cyreg.cy;
    return cy.nodes(":selected").map((node) => ({ id: node.id(), locked: node.locked(), ...node.position() }));
  });
  await menu.click();
  await page.getByRole("menuitem", { name: "位置を固定" }).click();
  const pinned = await selected();
  expect(pinned).toHaveLength(1);
  expect(pinned[0].locked).toBe(true);
  for (const label of ["放射状", "階層", "力学"]) {
    await page.getByTestId("wiki-graph-layout").click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await expect(page.getByTestId("wiki-graph-layout")).toContainText(label);
    expect(await selected()).toEqual(pinned);
    await page.getByRole("button", { name: "自動配置に戻す" }).click();
    expect(await selected()).toEqual(pinned);
  }
  await menu.click();
  await page.getByRole("menuitem", { name: "位置の固定を解除" }).click();
  expect((await selected())[0].locked).toBe(false);
});

test("自動テーマの図は OS の変更で塗りと輪を更新し、選択と位置を保つ", { tag: "@responsive" }, async ({ page }) => {
  await data(page);
  await begin(page);
  await rowCheckbox(page, 1).check();
  await page.getByRole("tab", { name: "関係図" }).click();
  const canvas = canvasOf(page);
  await expect.poll(() => graphCount(canvas, "nodes")).toBeGreaterThan(5);
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => {
    document.documentElement.classList.remove("light", "dark");
    document.documentElement.dataset.theme = "auto";
  });
  await page.getByTestId("wiki-graph-kind-picked").click();
  const status = () => canvas.locator(":scope > div").first().evaluate((el) => {
    type Node = {
      data(name: string): string;
      position(): { x: number; y: number };
      selected(): boolean;
      hasClass(name: string): boolean;
      style(key: string): string;
    };
    const cy = (el as unknown as { _cyreg: { cy: { nodes(selector: string): Node[] } } })._cyreg.cy;
    const node = cy.nodes('[kind = "picked"]')[0];
    return {
      checked: node.data("display").startsWith("✓"),
      selected: node.selected(),
      matched: node.hasClass("matched"),
      fill: node.style("background-color"),
      ring: node.style("underlay-color"),
      position: node.position(),
    };
  });
  await expect.poll(status).toMatchObject({ checked: true, selected: true, matched: true });
  const light = await status();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(async () => (await status()).fill).not.toBe(light.fill);
  const dark = await status();
  expect(dark.ring).not.toBe(light.ring);
  expect(dark).toMatchObject({ selected: true, matched: true, position: light.position });
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(status).toEqual(light);
});

test("全画面が許可されなくても図と一覧を切り替え、元の操作に戻れる", { tag: "@responsive" }, async ({ page }) => {
  await page.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.reject(new Error()); });
  await data(page);
  await begin(page);
  await rowCheckbox(page, 1).check();
  await page.getByRole("tab", { name: "関係図" }).click();
  const button = page.getByTestId("graph-fullscreen");
  const surface = page.locator(".pr-graph-surface").first();
  await expect(surface).toBeVisible();
  await button.click();
  const full = page.locator('[data-graph-screen="page"]');
  await expect(full).toBeVisible();
  await expect.poll(() => surface.evaluate(el => innerHeight - el.getBoundingClientRect().bottom)).toBeLessThan(180);
  await full.getByRole("tab", { name: "図の一覧" }).click();
  await full.getByRole("tab", { name: "関係図" }).click();
  await page.keyboard.press("Escape");
  await expect(full).toHaveCount(0);
  await expect(button).toBeFocused();
});

test.describe("図の画像比較", { tag: ["@responsive", "@visual"] }, () => {
  test.use({ deviceScaleFactor: 2, reducedMotion: "reduce" });
  test.describe.configure({ retries: 0 });
  for (const theme of ["light", "dark"] as const) {
    test(`wiki ${theme}`, async ({ page, isMobile }) => {
      await page.setViewportSize(visualViewport(isMobile));
      await page.addInitScript((value) => {
        localStorage.setItem("production-ready-rag.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
        Element.prototype.requestFullscreen = () => Promise.reject(new Error());
      }, theme);
      await data(page, { hits: [unit(0)], relations: related.slice(0, 5) });
      await search(page, async () => {
        // Canvas が初回の代替書体を保持しないよう、節点と線の文字を描画前に読み込む。
        await page.evaluate(async () => {
          const family = getComputedStyle(document.body).fontFamily;
          for (const weight of [400, 500, 600, 700]) {
            await document.fonts.load(weight + " 14px " + family, "合成の原文 123456 参照 例外 ✓");
          }
          await document.fonts.ready;
        });
        await page.evaluate(seedVisualLayout);
      });
      await page.getByRole("tab", { name: "検索結果" }).click();
      await rowCheckbox(page, 1).check();
      await page.getByRole("tab", { name: "関係図" }).click();
      await page.getByTestId("graph-fullscreen").click();
      const canvas = page.locator("[data-graph-explorer]").first();
      await expect.poll(() => graphCount(canvas, "nodes")).toBe(6);
      await canvas.evaluate((el, id) => {
        const host = el.firstElementChild as HTMLElement & { _cyreg: { cy: import("cytoscape").Core } };
        host._cyreg.cy.getElementById(id).select();
      }, hash(1));
      await expect.poll(() => page.locator("html").evaluate((el) => getComputedStyle(el).colorScheme)).toBe(theme);
      await expect(page.locator("[data-graph-screen]")).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.mouse.move(0, 0);
      await canvas.evaluate(waitForGraphViewport);
      await canvas.evaluate(stabilizeGraph, true);
      await expect(page).toHaveScreenshot(`wiki-${theme}.png`, visualOptions);
    });
  }
});
