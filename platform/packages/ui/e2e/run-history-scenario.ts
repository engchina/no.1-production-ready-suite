/**
 * 3 製品で同じ実行履歴の一覧（`GET /api/run-history`。#7353）の API の mock。値はすべて合成。絞り込み・件数・ページは
 * backend（`pr_system_settings.run_history`）と同じ規則で返す。`@playwright/test` は import しない（`layout-checks.ts` と
 * 同じ理由）。製品の mock の後に呼ぶ。
 */
export interface RunHistoryMockRow {
  product: "agent" | "rag" | "nl2sql";
  run_id: string;
  kind: string;
  status: string;
  question: string | null;
  target_name: string;
  models: string[];
  total_tokens: number | null;
  usage_measurement: string | null;
  executed_by_me: boolean;
  executor_display_name: string;
  started_at: string;
  elapsed_ms: number | null;
}
interface RunHistoryRoute {
  request(): { url(): string };
  fulfill(response: { json: unknown; status?: number }): Promise<void>;
}
interface RunHistoryPage {
  route(url: RegExp, handler: (route: RunHistoryRoute) => Promise<void>): Promise<unknown>;
}

export const runHistoryRow = (overrides: Partial<RunHistoryMockRow> = {}): RunHistoryMockRow => ({
  product: "agent", run_id: "run-1", kind: "chat", status: "succeeded", question: "合成の質問", target_name: "業務 Agent A",
  models: ["model-a"], total_tokens: 1200, usage_measurement: "complete", executed_by_me: true, executor_display_name: "利用者 A",
  started_at: new Date(Date.now() - 60 * 60_000).toISOString(), elapsed_ms: 3200, ...overrides,
});

/** 3 製品の実行が混ざった一覧（新しい順）。 */
export function runHistoryRows(count: number): RunHistoryMockRow[] {
  const samples: [RunHistoryMockRow["product"], string, string, string][] = [
    ["agent", "chat", "waiting", "業務 Agent A"],
    ["rag", "rag_search", "succeeded", "検索・回答プロファイル A"],
    ["nl2sql", "sql_generation", "blocked", "業務プロファイル A"],
    ["rag", "wiki_search", "succeeded", "ナレッジベース A"],
    ["rag", "graph_search", "failed", "ナレッジベース A"],
    ["agent", "automation", "cancelled", "業務 Agent A"],
    ["nl2sql", "mcp", "succeeded", "業務プロファイル A"],
  ];
  return Array.from({ length: count }, (_, index) => {
    const [product, kind, status, target_name] = samples[index % samples.length];
    const number = String(index + 1).padStart(3, "0");
    return runHistoryRow({
      product, kind, status, target_name, run_id: `run-${number}`, question: `合成の質問 ${number}`,
      started_at: new Date(Date.now() - (index + 1) * 60_000).toISOString(),
    });
  });
}

/** 一覧の 1 ページ（backend の `list_run_history` と同じ規則）。 */
export function runHistoryPage(rows: RunHistoryMockRow[], params: URLSearchParams) {
  const limit = Number(params.get("limit") ?? 100);
  const offset = Number(params.get("offset") ?? 0);
  const kind = params.get("kind");
  const executor = params.get("executor");
  const status = params.get("status");
  const keyword = params.get("keyword")?.toLowerCase();
  const since = params.get("since");
  const matched = rows.filter(
    (row) =>
      (!kind || (kind === "not_evaluation" ? row.kind !== "evaluation" : row.kind === kind)) &&
      (!status || row.status === status) &&
      (!executor || executor === "all" || row.executed_by_me === (executor === "mine")) &&
      (!since || row.started_at >= since) &&
      (!keyword ||
        row.run_id.toLowerCase() === keyword ||
        [row.question, row.target_name].some((value) => value?.toLowerCase().includes(keyword)))
  );
  const evaluation = rows.filter((row) => row.kind === "evaluation").length;
  return {
    items: matched.slice(offset, offset + limit), total: matched.length, limit, offset,
    has_next: offset + limit < matched.length,
    unfiltered_total: !kind || kind === "evaluation" ? rows.length : rows.length - evaluation,
    evaluation_total: evaluation, others_visible: rows.some((row) => !row.executed_by_me),
  };
}

export interface RunHistoryScenario {
  rows: RunHistoryMockRow[];
  /** 一覧の要求の検索パラメータ（新しいものが最後）。 */
  requests: URLSearchParams[];
  /** 失敗の応答（null なら成功）。 */
  failure: { status: number; message: string } | null;
  /** 解けるまで応答しない（読み込み中の表示を確かめる）。 */
  gate: Promise<void> | null;
}

export async function mockRunHistory(page: RunHistoryPage, rows: RunHistoryMockRow[] = []): Promise<RunHistoryScenario> {
  const state: RunHistoryScenario = { rows, requests: [], failure: null, gate: null };
  await page.route(/\/api\/run-history(\?|$)/, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    state.requests.push(params);
    await state.gate;
    if (state.failure) {
      const { status, message } = state.failure;
      return route.fulfill({ status, json: { data: null, error_messages: [message], warning_messages: [] } });
    }
    return route.fulfill({ json: { data: runHistoryPage(state.rows, params), error_messages: [], warning_messages: [] } });
  });
  return state;
}
