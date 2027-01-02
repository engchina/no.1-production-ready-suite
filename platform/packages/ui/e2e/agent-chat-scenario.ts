/**
 * RAG・NL2SQL の画面で開く Agent のチャット（#7352）の API の mock。値はすべて合成。
 *
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。製品の mock の後に呼ぶ（Playwright は後に登録した
 * handler を先に使う。`**` で始まる製品の mock が `/agent/api/...` にも当たるため）。
 */
type Json = Record<string, unknown>;
interface AgentRoute {
  request(): { method(): string; url(): string; postDataJSON(): unknown };
  fulfill(response: { json: unknown; status?: number }): Promise<void>;
}
interface AgentPage {
  route(url: RegExp, handler: (route: AgentRoute) => Promise<void>): Promise<unknown>;
}

const TIME = "2026-06-01T09:00:00Z";
const THREAD_ID = `thread_${"a".repeat(32)}`;
const agent = (id: string, name: string, created_at: string): Json => ({
  id, name, description: "", enabled: true, archived: false, status: "published", published: true, version: 1,
  published_version: 1, created_at, updated_at: created_at, owner_user_uuid: null, owned: false, builtin: true,
  allowed_tools: [], skill_ids: [], data_scope: {}, model_id: "", published_model_id: "", latest_version: 1,
});

/** API の Run の形（配列は必ずある）。 */
const completeRun = (run: Json): Json => ({
  runtime_id: "builtin", status: "completed", steps: [], events: [], approvals: [], pending_tool_calls: [], artifacts: [], metadata: {},
  thread_id: THREAD_ID, created_at: TIME, updated_at: TIME, created_by_user_uuid: "u-1", ...run,
});

export interface AgentChatScenario {
  runs: Json[];
  /** 質問への応答に足す項目（成果物・手順など）。 */
  answer: Json;
  /** `POST /api/runs` の本文。 */
  sent: Json[];
  permissions: string[];
  /** true の間は Agent の API に届かない。 */
  down: boolean;
  /** 質問を受け付けない理由（422）。空なら受け付ける。 */
  refusal: string;
  /** 評価を送れなかった製品（`rag` / `nl2sql`）。 */
  undelivered: string[];
  /** `PUT /api/runs/{id}/feedback` の本文。 */
  rated: Json[];
}

/** 終わった質問の実行 1 件（実行履歴から開く詳細。#7353）。 */
export const agentChatRun = (id: string): Json => ({
  id, goal: "合成の質問", agent_id: "default", runtime_id: "builtin", status: "completed", steps: [], events: [], approvals: [],
  pending_tool_calls: [], thread_id: THREAD_ID, created_at: TIME, updated_at: TIME, created_by_user_uuid: "u-1", metadata: {},
  artifacts: [{ id: `a-${id}`, kind: "answer", name: "回答", content: { text: "合成の回答です。" }, created_at: TIME }],
  executed_by_me: true, executor_display_name: "利用者 A", owned_by_me: true, conversation_owner_display_name: "利用者 A", can_decide: true,
});

export async function mockAgentChat(page: AgentPage, overrides: Partial<AgentChatScenario> = {}): Promise<AgentChatScenario> {
  const state: AgentChatScenario = {
    runs: [], answer: {}, sent: [], down: false, refusal: "", undelivered: [], rated: [],
    permissions: ["menu.chat", "agent.runs.operate", "agent.runs.view", "menu.personal_documents", "menu.direct_sql"],
    ...overrides,
  };
  state.runs = state.runs.map(completeRun);
  await page.route(/\/agent\/api\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^.*\/agent\/api/, "");
    const ok = (data: unknown) => route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
    if (state.down) return route.fulfill({ status: 503, json: { data: null, error_messages: ["Agent に接続できません。"], warning_messages: [] } });
    if (path === "/auth/me") {
      return ok({
        user_uuid: "u-1", login_user_id: "user-a", display_name: "利用者 A", is_system_admin: false, status: "active",
        password_change_required: false, permissions: state.permissions, roles: [], role_codes: [], allowed_agent_ids: null,
      });
    }
    if (path === "/agents") {
      return ok({ agents: [agent("default", "既定の業務 Agent", "2026-01-01T00:00:00Z"), agent("rag-chat", "資料への質問", "2026-01-02T00:00:00Z")] });
    }
    if (path === "/chat-models") return ok([]);
    if (path === "/threads") {
      const wanted = url.searchParams.get("agent_id");
      const runs = state.runs.filter((run) => !wanted || run.agent_id === wanted);
      const last = runs.at(-1);
      const items = last
        ? [{ thread_id: THREAD_ID, agent_id: last.agent_id, title: runs[0].goal, run_count: runs.length, last_status: last.status, created_at: TIME, updated_at: TIME, owned: true }]
        : [];
      return ok({ items, total: items.length, limit: 100, offset: 0, has_next: false });
    }
    if (path === `/threads/${THREAD_ID}`) {
      return ok({ thread_id: THREAD_ID, agent_id: state.runs.at(-1)?.agent_id, runs: state.runs, owned: true });
    }
    if (path === "/runs" && request.method() === "POST") {
      const body = request.postDataJSON() as Json;
      state.sent.push(body);
      if (state.refusal) return route.fulfill({ status: 422, json: { data: null, error_messages: [state.refusal], warning_messages: [] } });
      const scope = body.file_scope as Json | undefined;
      const run = completeRun({
        id: `run-${state.runs.length + 1}`, goal: body.goal, agent_id: body.agent_id,
        artifacts: [{ id: `a-${state.runs.length + 1}`, kind: "answer", name: "回答", content: { text: "合成の回答です。" } }],
        metadata: { ...(scope ? { file_scope: scope } : {}), ...(body.include_personal_documents === false ? { personal_documents_off: true } : {}) },
        ...state.answer,
      });
      state.runs.push(run);
      return ok(run);
    }
    const feedback = /^\/runs\/([^/]+)\/feedback$/.exec(path);
    if (feedback && request.method() === "PUT") {
      const run = state.runs.find((item) => item.id === feedback[1])!;
      state.rated.push(request.postDataJSON() as Json);
      run.feedback = { comment: "", reason: null, ...(request.postDataJSON() as Json), user_uuid: "u-1", updated_at: TIME, undelivered: state.undelivered };
      return ok(run);
    }
    // 実行の詳細（実行履歴から開く。#7353）。
    const detail = /^\/runs\/([^/]+)$/.exec(path);
    const run = detail && state.runs.find((item) => item.id === detail[1]);
    if (run) return ok(run);
    // 添付の設定・処理の経過・質問テンプレートなど、このシナリオで使わないもの。
    return route.fulfill({ status: 404, json: { data: null, error_messages: [`unmocked: ${request.method()} ${path}`], warning_messages: [] } });
  });
  return state;
}
