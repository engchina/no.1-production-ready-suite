import {chatProgressStepsFromEvents, parseChatProgressEvents, chatProgressTimelineStep} from "@production-ready/ui";
import {CHAT_PROGRESS_STEP_DEFINITIONS, historyTracePath} from "../src/features/nl2sql/chatProgress.ts";
// 実行履歴（#1955）の取得条件と、行 → 共通の実行履歴の形への写し。
import assert from "node:assert/strict";
import test from "node:test";

import {
  historyCancellation,
  historyConversationHref,
  historyExecutor,
  historyKind,
  historyKindDisplay,
  historyOwner,
  historyRunStatus,
  isUnexecutedHistory,
  historyUnexecutedReason,
  historySqlGenerationHref,
  historyUsageView,
} from "../src/features/nl2sql/historyManagementState.ts";
import { formatRunCancellation } from "@production-ready/ui";
import { prefillFromSearchParams } from "../src/features/nl2sql/queryPrefillState.ts";
import type { HistoryItem } from "../src/features/nl2sql/types.ts";

const base: HistoryItem = {
  id: "h1",
  question: "先月の売上は？",
  engine: "select_ai",
  generated_sql: "SELECT 1 FROM DUAL",
  created_at: "2026-10-15T00:00:00+00:00",
  elapsed_ms: 320,
  feedback_rating: null,
  profile_id: "sales",
  profile_name: "販売分析",
  rewritten_question: "",
  executable_sql: "SELECT 1 FROM DUAL",
  safety_is_safe: true,
  result_row_count: 1,
  result_columns: ["1"],
  feedback_comment: "",
};

test("history rows map to the common status, kind, executor and owner", () => {
  assert.equal(historyRunStatus(base), "succeeded");
  assert.equal(historyRunStatus({ ...base, safety_is_safe: false }), "blocked");
  assert.equal(historyKind({ ...base, kind: "chat" }), "chat");
  // `kind` の無い古い応答は会話の持ち主の有無で決める。
  assert.equal(historyKind({ ...base, conversation_owner_display_name: "山田" }), "chat");
  assert.equal(historyKind(base), "query");
  // MCP・品質評価（#1986）。`kind` の無い応答はきっかけ（`run_source`）を先に見る。
  assert.equal(historyKind({ ...base, kind: "evaluation" }), "evaluation");
  assert.equal(historyKind({ ...base, run_source: "mcp" }), "mcp");
  assert.equal(historyKindDisplay({ ...base, kind: "evaluation", agent_run_id: "run-1" }), "品質評価");
  assert.equal(historyKindDisplay({ ...base, kind: "mcp", api_key_name: "会社の PC" }), "MCP（会社の PC）");
  assert.equal(historyKindDisplay({ ...base, kind: "mcp", agent_run_id: "run-1" }), "MCP（Agent）");
  assert.equal(historyKindDisplay({ ...base, kind: "mcp" }), "MCP");
  assert.equal(historyKindDisplay(base), "SQL 生成");

  const own = { ...base, actor_user_uuid: "u1", executor_display_name: "山田", executed_by_me: true };
  assert.deepEqual(historyExecutor(own), { name: "山田", isSelf: true });
  assert.deepEqual(historyExecutor({ ...base, actor_user_uuid: "" }), { name: "記録なし", isSelf: true });
  assert.deepEqual(historyExecutor({ ...base, actor_user_uuid: "gone", executed_by_me: false }), {
    name: "削除済みのユーザー",
    isSelf: false,
  });

  // 持ち主は実行者と違うときだけ。
  assert.equal(historyOwner(base), null);
  assert.equal(historyOwner({ ...own, conversation_owner_display_name: "山田", owned_by_me: true }), null);
  assert.deepEqual(
    historyOwner({ ...own, executed_by_me: false, executor_display_name: "管理者", conversation_owner_display_name: "山田", owned_by_me: true }),
    { name: "山田", isSelf: true }
  );
  assert.equal(
    historyOwner({ ...own, executed_by_me: false, conversation_owner_display_name: "山田", owned_by_me: false }),
    null
  );
});

test("「会話を開く」はチャットの往復だけ、会話を見られる人に出す (#2343)", () => {
  const chat: HistoryItem = { ...base, id: "history-1", job_id: "job-1", kind: "chat", session_id: "conv-1", owned_by_me: true };
  const canOpen = { seesAllUsers: false, canOpenChat: true };
  assert.equal(historyConversationHref(chat, canOpen), `/previous-chat?profile_id=sales&conversation_id=conv-1&job_id=job-1`);
  // もう一度実行した行は `chat_job_id`。往復の ID が残っていない前の行は、最後に使った分岐を開く（#7236）。
  assert.equal(
    historyConversationHref({ ...chat, job_id: "", chat_job_id: "job-2" }, canOpen),
    "/previous-chat?profile_id=sales&conversation_id=conv-1&job_id=job-2",
  );
  assert.equal(historyConversationHref({ ...chat, job_id: "" }, canOpen), "/previous-chat?profile_id=sales&conversation_id=conv-1");
  // SQL 生成・MCP・品質評価の実行は開く元の会話が無い。
  for (const kind of ["query", "mcp", "evaluation"] as const) {
    assert.equal(historyConversationHref({ ...chat, kind }, canOpen), null);
  }
  assert.equal(historyConversationHref({ ...chat, session_id: "" }, canOpen), null);
  assert.equal(historyConversationHref({ ...chat, owned_by_me: false }, canOpen), null);
  assert.equal(historyConversationHref(chat, { seesAllUsers: false, canOpenChat: false }), null);
  // system_admin は他の利用者の会話も開ける。
  assert.equal(
    historyConversationHref({ ...chat, owned_by_me: false }, { seesAllUsers: true, canOpenChat: true }),
    `/previous-chat?profile_id=sales&conversation_id=conv-1&job_id=job-1`
  );
});

test("「SQL 生成で開く」は本人の SQL 生成の実行だけ、質問と条件を入れた SQL 生成の URL にする (#3309)", () => {
  const query: HistoryItem = { ...base, question: "合成の質問 A", kind: "query", executed_by_me: true };
  const canOpen = { canOpenQuery: true };
  const href = historySqlGenerationHref(query, canOpen);
  assert.equal(href, "/query?question=%E5%90%88%E6%88%90%E3%81%AE%E8%B3%AA%E5%95%8F+A&engine=select_ai&profile_id=sales");
  // 画面が URL から読む値と同じ（質問は書き換えない）。
  assert.deepEqual(prefillFromSearchParams(new URLSearchParams(href?.split("?")[1])), {
    question: "合成の質問 A",
    engine: "select_ai",
    profileId: "sales",
  });
  // 画面で選べない方式は入れない（業務プロファイルの既定に任せる）。
  assert.equal(
    historySqlGenerationHref({ ...query, engine: "auto" as HistoryItem["engine"] }, canOpen),
    "/query?question=%E5%90%88%E6%88%90%E3%81%AE%E8%B3%AA%E5%95%8F+A&profile_id=sales"
  );
  // 他の人の実行（system_admin が見る）・権限が無い・チャット・MCP・品質評価・古い応答は出さない。
  assert.equal(historySqlGenerationHref({ ...query, executed_by_me: false }, canOpen), null);
  assert.equal(historySqlGenerationHref({ ...query, executed_by_me: undefined }, canOpen), null);
  assert.equal(historySqlGenerationHref(query, { canOpenQuery: false }), null);
  for (const kind of ["chat", "mcp", "evaluation"] as const) {
    assert.equal(historySqlGenerationHref({ ...query, kind, session_id: "conv-1" }, canOpen), null);
  }
  assert.equal(historySqlGenerationHref({ ...query, question: " " }, canOpen), null);
});

const TRACE_ID = "b".repeat(32);
const ROOT = "0".repeat(16);

/** 実行の span の木（実行の全体の下に工程の span。合成の値）。 */
function spanEvents(): unknown[] {
  const at = { emitted_at: "2026-10-23T00:00:02Z", started_at: "2026-10-23T00:00:00Z" };
  const event = (seq: number, value: Record<string, unknown>) => ({ schema_version: 1, target_id: "synthetic", seq, attempt: 0, type: "step", trace_id: TRACE_ID, ...at, ...value });
  return [
    event(1, { step_id: ROOT, name: "nl2sql.execute", root: true, status: "running" }),
    event(2, { step_id: "1".padStart(16, "0"), kind: "generate_sql", name: "nl2sql.generate_sql", parent_id: ROOT, status: "done", finished_at: "2026-10-23T00:00:02Z", params: { engine: "enterprise_ai_direct" } }),
    event(3, { step_id: "2".padStart(16, "0"), name: "gen_ai.chat", parent_id: "1".padStart(16, "0"), status: "done", finished_at: "2026-10-23T00:00:01Z" }),
    event(4, { step_id: "3".padStart(16, "0"), kind: "safety_check", name: "nl2sql.safety_check", parent_id: ROOT, status: "skipped", finished_at: "2026-10-23T00:00:02Z", params: { safety_check_skipped: true }, details: { fields: [{ label: "結果", value: "合成の結果" }] } }),
    event(5, { step_id: ROOT, name: "nl2sql.execute", root: true, status: "done", finished_at: "2026-10-23T00:00:02Z" }),
    { schema_version: 1, target_id: "synthetic", seq: 6, attempt: 0, type: "terminal", status: "done", emitted_at: "2026-10-23T00:00:02Z" },
  ];
}

test("実行の詳細の処理の経過はチャットと同じ span の木（#3226）", () => {
  // 行の処理の経過の API（span の表の snapshot）を、チャットと同じ工程の定義で行にする。
  const events = parseChatProgressEvents(spanEvents());
  const rows = chatProgressStepsFromEvents(events, CHAT_PROGRESS_STEP_DEFINITIONS).map(chatProgressTimelineStep);
  // 実行の全体は行にせず、段の中の span（モデルの呼び出し）は段の下に入れ子。
  assert.deepEqual(rows.map((row) => [row.status, row.level ?? 0]), [["done", 0], ["done", 1], ["skipped", 0]]);
  assert.equal(rows[0].label, "SQL を生成しました");
  assert.equal(historyTracePath(base.id), "/api/nl2sql/history/h1/trace");
});

test("停止の行は状態「停止」と、取り消した人と入口の「取消」に写す（#3348）", () => {
  const cancelled = (cancellation: HistoryItem["cancellation"]): HistoryItem => ({
    ...base,
    generated_sql: "",
    executable_sql: "",
    run_status: "cancelled",
    cancellation,
  });
  const view = (item: HistoryItem) => {
    const value = historyCancellation(item);
    return value ? formatRunCancellation(value) : null;
  };
  const recorded = { actor_recorded: true, actor_display_name: "管理者", by_me: false, api_key_name: "" };
  assert.equal(historyRunStatus(cancelled(null)), "cancelled");
  // 停止の行は安全性の判定（safety_is_safe）を持たない。
  assert.equal(historyRunStatus({ ...cancelled(null), safety_is_safe: false }), "cancelled");
  assert.equal(view(cancelled({ ...recorded, via: "mcp", api_key_name: "合成のキー" })), "管理者 · MCP（合成のキー）");
  assert.equal(view(cancelled({ ...recorded, via: "mcp" })), "管理者 · MCP");
  assert.equal(view(cancelled({ ...recorded, via: "agent_run", by_me: true })), "自分 · Agent の実行から");
  assert.equal(view(cancelled({ ...recorded, via: "screen", actor_display_name: "" })), "削除済みのユーザー · 画面");
  assert.equal(view(cancelled({ ...recorded, via: "screen", actor_recorded: false, actor_display_name: "" })), "画面");
  // 停止でない行・記録の無い行は「取消」を出さない。
  assert.equal(view({ ...base, cancellation: { ...recorded, via: "screen" } }), null);
  assert.equal(view(cancelled(null)), null);
});

test("SQL を作らずに終えた行は、評価・SQL の対象にしない（#6030）", () => {
  const row = (run_status: HistoryItem["run_status"]): HistoryItem => ({
    ...base,
    generated_sql: "",
    executable_sql: "",
    run_status,
  });
  assert.equal(historyRunStatus(row("needs_clarification")), "waiting");
  assert.equal(historyRunStatus(row("unanswerable")), "failed");
  assert.equal(isUnexecutedHistory(row("needs_clarification")), true);
  assert.equal(isUnexecutedHistory(row("cancelled")), true);
  assert.equal(isUnexecutedHistory(base), false);
  assert.match(historyUnexecutedReason(row("unanswerable")) ?? "", /SQL を作れない/);
  assert.equal(historyUnexecutedReason(row("cancelled")), null);
});

test("model usage: Enterprise AI は記録した数、Select AI は数を作らず未計測、記録の無い行は未計測（#3543）", () => {
  const measured = historyUsageView({
    usage: {
      models: ["model-a"],
      requests: 2,
      input_tokens: 1200,
      output_tokens: 80,
      total_tokens: 1280,
      measurement: "complete",
      measured_requests: 2,
      unmeasured_sources: [],
    },
  });
  assert.deepEqual(measured, {
    model: "model-a",
    usage: { tokens: 1280, note: null },
    modelCalls: "2 回（入力 1,200 / 出力 80 トークン）",
    unmeasuredCalls: null,
  });

  const selectAi = historyUsageView({
    usage: {
      models: [],
      requests: 0,
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      measurement: "unmeasured",
      measured_requests: 0,
      unmeasured_sources: ["select_ai"],
    },
  });
  assert.deepEqual(selectAi.usage, { tokens: null, note: "未計測" });
  assert.equal(selectAi.modelCalls, "未計測");
  assert.equal(selectAi.unmeasuredCalls, "Select AI（データベースの中で呼ぶモデル）");

  const mixed = historyUsageView({
    usage: {
      models: ["model-a"],
      requests: 1,
      input_tokens: 10,
      output_tokens: 2,
      total_tokens: 12,
      measurement: "partial",
      measured_requests: 1,
      unmeasured_sources: ["select_ai_agent"],
    },
  });
  assert.deepEqual(mixed.usage, { tokens: 12, note: "一部計測" });
  assert.equal(mixed.modelCalls, "1 回（うち 1 回を計測。入力 10 / 出力 2 トークン）");
  assert.equal(mixed.unmeasuredCalls, "Select AI Agent（データベースの中で呼ぶモデル）");

  // この機能より前の行: 0 にしない。
  assert.deepEqual(historyUsageView({ usage: null }).usage, { tokens: null, note: "未計測" });
  assert.deepEqual(historyUsageView({}).usage, { tokens: null, note: "未計測" });

});
