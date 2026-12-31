/**
 * 実行の詳細（RAG の `/api/history/runs/<id>` と NL2SQL の `/api/nl2sql/history/<id>`。#7520）の API の mock。値はすべて合成。
 * 3 製品の実行履歴で、ほかの製品が持つ実行も開いている製品の中で開くことを確かめる。`@playwright/test` は import しない
 * （`layout-checks.ts` と同じ理由）。製品の mock の後に呼ぶ。
 */
import { runHistoryRow } from "./run-history-scenario";

const TIME = "2026-06-01T09:00:00Z";
const SURFACES = { "rag-run": "search", "wiki-run": "wiki", "graph-run": "graph" } as const;

/** 4 種類の実行の一覧の行。 */
export const runDetailRows = () => [
  runHistoryRow({ product: "rag", run_id: "rag-run", kind: "rag_search", question: "合成の検索の質問", started_at: new Date().toISOString() }),
  runHistoryRow({ product: "rag", run_id: "wiki-run", kind: "wiki_search", question: "合成の Wiki の質問", started_at: new Date().toISOString() }),
  runHistoryRow({ product: "rag", run_id: "graph-run", kind: "graph_search", question: "合成の Graph の質問", started_at: new Date().toISOString() }),
  runHistoryRow({ product: "nl2sql", run_id: "sql-run", kind: "sql_generation", question: "合成の SQL の質問", started_at: new Date().toISOString() }),
  // 質問を残していない実行（安全の検査で止めた）。
  runHistoryRow({ product: "nl2sql", run_id: "blocked-run", kind: "sql_generation", question: null, status: "blocked", started_at: new Date().toISOString() }),
];

/** 処理の経過の 1 段（終わった span）。`target_id` は実行の id。 */
export const traceStep = (target_id: string, product: string, seq: number, kind: string, display_name: string, params: Record<string, string | number>) => ({
  schema_version: 1, seq, target_id, attempt: 0, emitted_at: TIME, type: "step", step_id: `${product}-${seq}`, kind, status: "done",
  started_at: TIME, finished_at: TIME, name: `${product}.${kind}`, trace_id: "0123456789abcdef0123456789abcdef", attributes: {}, product, display_name, params,
});
/** 実行 → 処理の経過のイベント。 */
export const RUN_DETAIL_TRACES: Record<string, Record<string, unknown>[]> = {
  "rag-run": [traceStep("rag-run", "rag", 1, "answer_step", "合成の工程", { name: "合成の工程", note: "合成の補足" })],
  "sql-run": [
    traceStep("sql-run", "nl2sql", 1, "safety_check", "安全性の確認", { tables: "APP.SYNTHETIC_ORDERS", table_count: 1 }),
    traceStep("sql-run", "nl2sql", 2, "execute_sql", "SQL の実行", { rows: 2 }),
  ],
};

/** 持ち主の製品の画面だけが付ける、処理の経過の行の名前と補足（行を開くと出る）。どの製品で開いても同じに出る。 */
export const RUN_DETAIL_PROGRESS: Record<string, [step: string, note: string][]> = {
  "rag-run": [["合成の工程", "合成の補足"]],
  "sql-run": [["SQL を実行しました", "2 行"]],
};

function ragRun(id: keyof typeof SURFACES) {
  const surface = SURFACES[id];
  const search = surface === "search";
  return {
    run_id: id, surface, search_answer_profile_id: search ? "p-A" : null, search_answer_profile_name: search ? "検索設定 A" : null,
    question: { "rag-run": "合成の検索の質問", "wiki-run": "合成の Wiki の質問", "graph-run": "合成の Graph の質問" }[id],
    answer_generated: search, status: "success", answer_outcome: search ? "answered" : null, confidence: null, needs_human_review: null,
    citation_count: 1, elapsed_ms: 1200, error_stage: null, error_type: null, model_id: null, created_at: TIME, executed_by_me: true,
    executor_display_name: "利用者 A", answer: search ? "合成の検索の回答です。" : null, answer_available: search,
    citations: [{ document_id: "doc-1", chunk_id: "doc-1:c1", file_name: "合成の手引き A.pdf", text: "合成の根拠です。", score: 0.9, metadata: {} }],
    withheld_evidence_count: 0, answer_diagnostics: search ? { outcome: "answered" } : null,
    feedback: search ? [{ feedback_id: "fb-1", target_type: "answer", rating: "helpful", reason: null, document_id: null, created_at: TIME }] : [],
    wiki_search: surface === "wiki" ? { knowledge_bases: [{ id: "kb-1", name: "ナレッジベース A" }], total: 1 } : null,
    graph_search: surface === "graph"
      ? { mode: "question", strategy: "native", nodes: 1, edges: 0, evidence: 1, paths: 0, max_hops: 0, partial: false, truncated: false }
      : null,
  };
}

const SQL_RUN = {
  id: "sql-run", question: "合成の SQL の質問", generated_sql: "SELECT ITEM_NAME FROM APP.SYNTHETIC_ORDERS", executable_sql: "SELECT ITEM_NAME FROM APP.SYNTHETIC_ORDERS",
  created_at: TIME, elapsed_ms: 250, profile_id: "profile-A", profile_name: "業務プロファイル A", rewritten_question: "", safety_is_safe: true,
  result_row_count: 2, result_columns: ["ITEM_NAME"], feedback_rating: null, feedback_comment: "", executed_by_me: true, actor_user_uuid: "u-1",
  executor_display_name: "利用者 A", kind: "query",
};

interface DetailRoute {
  request(): { url(): string };
  fulfill(response: { json: unknown; status?: number }): Promise<void>;
  continue(): Promise<void>;
}
interface DetailPage {
  route(url: RegExp, handler: (route: DetailRoute) => Promise<void>): Promise<unknown>;
}

/** 詳細の API。`calls` は呼ばれた path（どの製品の API を呼んだかを確かめる）。`down` は持ち主の製品に届かない状態。 */
export async function mockRunDetails(page: DetailPage) {
  const state = { calls: [] as string[], down: false };
  // 詳細の画面は開いたときに読み込む。遅いときも、読み込んだ後に見出しへフォーカスが移ることを確かめる。
  await page.route(/\/assets\/(RunHistoryClient|HistoryRunDetail)-[^/]+\.js/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  await page.route(/\/api\/(history\/runs|nl2sql\/history)\/[^/?]+(\/trace)?(\?|$)/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    state.calls.push(path);
    if (state.down) return route.fulfill({ status: 502, json: {} });
    const [, id, trace] = path.match(/\/(?:runs|history)\/([^/]+)(\/trace)?$/) ?? [];
    const data = trace ? { events: RUN_DETAIL_TRACES[id] ?? [], dropped_spans: 0 } : id === "sql-run" ? SQL_RUN : id in SURFACES ? ragRun(id as keyof typeof SURFACES) : null;
    if (data) return route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
    return route.fulfill({ status: 404, json: { data: null, detail: "実行が見つかりません。", error_messages: ["実行が見つかりません。"], warning_messages: [] } });
  });
  return state;
}
