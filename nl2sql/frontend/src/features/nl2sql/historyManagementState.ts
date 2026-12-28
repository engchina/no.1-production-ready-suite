// 実行履歴（#1955）の一覧の取得条件と、行 → 共通の実行履歴の形への写し。画面の部品（`RunHistoryTable` など）は
// `@production-ready/ui` が持ち、ここは NL2SQL の行をどう写すかだけを書く（UX 契約 run-history.md「状態の写し方」）。
//
// node:test(jiti)から直接 import されるため、"@/" alias でなく相対 path を使う。
import {
  runUsageView,
  type RunCancellation,
  type RunStatus,
  type RunUsageLabels,
  type RunUsageView,
} from "@production-ready/ui";

import { t } from "../../lib/i18n";
import { APP_ROUTES } from "../../lib/routes";
import { querySqlGenerationUrl } from "./queryPrefillState";
import type { HistoryItem } from "./types";

/** 行の種類（チャットの往復 / SQL 生成 / MCP / 品質評価。backend の `HistoryItem.kind`。#1986）。 */
export type HistoryKind = "chat" | "query" | "mcp" | "evaluation";
/** 一つずつ選ぶ種類の並び（Agent の「画面 → … → MCP → 品質評価」と同じく品質評価を最後に）。 */
export const HISTORY_KINDS: readonly HistoryKind[] = ["chat", "query", "mcp", "evaluation"] as const;

/** 行の状態（共通の 7 つのうち NL2SQL が写せるもの）。 */
export function historyRunStatus(item: HistoryItem): RunStatus {
  if (isCancelledHistory(item)) return "cancelled";
  // MCP の SQL の生成前の確認で SQL を作らずに終えた行（#6030）。文言は `historyRunStatusLabel`。
  if (item.run_status === "needs_clarification") return "waiting";
  if (item.run_status === "unanswerable") return "failed";
  if (!item.safety_is_safe) return "blocked";
  return item.execution_failed ? "failed" : "succeeded";
}

/** 確認待ち・回答不可の行の詳細に出す、SQL を作らなかった理由（#6030）。ほかの行は null。 */
export function historyUnexecutedReason(item: Pick<HistoryItem, "run_status">): string | null {
  if (item.run_status === "needs_clarification") return t("history.detail.needsClarification");
  if (item.run_status === "unanswerable") return t("history.detail.unanswerable");
  return null;
}

/** SQL を実行せずに終わった行か（停止・確認待ち・回答不可。SQL・実行結果・評価を持たない）。 */
export function isUnexecutedHistory(item: Pick<HistoryItem, "run_status">): boolean {
  return Boolean(item.run_status);
}

/** 停止で終わった実行の行か（SQL・実行結果・評価を持たない。#3348）。 */
export function isCancelledHistory(item: Pick<HistoryItem, "run_status">): boolean {
  return item.run_status === "cancelled";
}

/**
 * 停止の行の「取消」（共通の `RunSummary` の `cancellation`。#3348）。表示名を引けない利用者は「削除済みのユーザー」、
 * 取り消した人の記録が無い取消（認証無効の期間）は人を出さずに入口だけを出す。
 */
export function historyCancellation(item: HistoryItem): RunCancellation | null {
  const value = isCancelledHistory(item) ? item.cancellation : null;
  if (!value) return null;
  return {
    via: value.via === "agent_run" ? "agentRun" : value.via,
    actor: value.actor_recorded
      ? { name: value.actor_display_name.trim() || t("history.actor.missing"), isSelf: value.by_me }
      : null,
    apiKeyName: value.api_key_name || null,
  };
}

/** 行の種類。古い応答（`kind` の無い行）はきっかけと会話の持ち主の有無で決める（backend と同じ）。 */
export function historyKind(item: HistoryItem): HistoryKind {
  if (item.kind && (HISTORY_KINDS as readonly string[]).includes(item.kind)) return item.kind;
  if (item.run_source === "mcp" || item.run_source === "evaluation") return item.run_source;
  return item.conversation_owner_display_name != null ? "chat" : "query";
}

/** 種類の名前（絞り込みの選択肢）。 */
export function historyKindLabel(kind: HistoryKind) {
  return t(`history.kind.${kind}`);
}

/**
 * 行の種類の表示。MCP は呼び出し元を添える（外部の MCP クライアントは API キーの名前、Agent の Run は「Agent」。
 * Agent の実行履歴の「MCP（〈キーの名前〉）」と同じ形。#1986）。
 */
export function historyKindDisplay(item: HistoryItem) {
  const kind = historyKind(item);
  if (kind !== "mcp") return historyKindLabel(kind);
  const keyName = item.api_key_name?.trim();
  if (keyName) return t("history.kind.mcpCaller", { name: keyName });
  if (item.agent_run_id?.trim()) return t("history.kind.mcpCaller", { name: t("history.kind.agent") });
  return historyKindLabel(kind);
}

/** 実行した人の表示名（空ならログイン ID）。UUID は出さず、引けない利用者は削除済みの文言（#1696・#1954）。 */
export function historyExecutorName(item: HistoryItem) {
  if (!item.actor_user_uuid?.trim()) return t("history.actor.unrecorded");
  return (
    item.executor_display_name?.trim() ||
    item.actor_display_name?.trim() ||
    item.actor_login_user_id?.trim() ||
    t("history.actor.missing")
  );
}

/** 実行者（`executed_by_me` の無い古い応答は自分の行とみなす）。 */
export function historyExecutor(item: HistoryItem) {
  return { name: historyExecutorName(item), isSelf: item.executed_by_me !== false };
}

/**
 * 会話の持ち主（実行者と違うときだけ。#1954）。会話の無い実行（SQL 生成）は null。
 * 自分が実行して自分が持ち主の行と、表示名が実行者と同じ行は出さない。
 */
export function historyOwner(item: HistoryItem) {
  if (item.conversation_owner_display_name == null) return null;
  const executor = historyExecutor(item);
  const ownerIsSelf = item.owned_by_me === true;
  if (executor.isSelf && ownerIsSelf) return null;
  const name = item.conversation_owner_display_name || t("history.actor.missing");
  if (!executor.isSelf && !ownerIsSelf && name === executor.name) return null;
  return { name, isSelf: ownerIsSelf };
}

/**
 * 実行の詳細の「会話を開く」の URL（3 製品で同じ規則。#2343）。チャットの往復（`kind` が chat）で会話の ID があり、
 * 会話を見られる人（system_admin か会話の持ち主）がチャットを開けるときだけ。SQL 生成・MCP・品質評価の実行は
 * 開く元の会話が無いので null（操作を出さない）。開いた会話は backend が見え方を確かめる（見えなければ 404）。
 */
export function historyConversationHref(
  item: HistoryItem,
  { seesAllUsers, canOpenChat }: { seesAllUsers: boolean; canOpenChat: boolean }
): string | null {
  if (!canOpenChat || historyKind(item) !== "chat" || !item.session_id) return null;
  if (!seesAllUsers && item.owned_by_me !== true) return null;
  // その往復の分岐を開く（#7236）。往復の ID が残っていない行は、最後に使った分岐。
  const jobId = item.job_id || item.chat_job_id;
  const query = { profile_id: item.profile_id, conversation_id: item.session_id, ...(jobId ? { job_id: jobId } : {}) };
  return `${APP_ROUTES.previousChat}?${new URLSearchParams(query).toString()}`;
}

/**
 * 実行の詳細の「SQL 生成で開く」の URL（#3309。run-history.md「詳細」）。SQL 生成の画面の実行（`kind` が query）を、
 * 質問・業務プロファイル・生成の方式を入れて SQL 生成の画面に開く（SQL の生成と実行はしない）。出すのは実行した本人で、
 * SQL 生成の画面の権限があるときだけ（system_admin でも他の人の実行には出さない。#3244）。チャット・MCP・品質評価の
 * 実行は null（チャットは「会話を開く」）。
 */
export function historySqlGenerationHref(
  item: HistoryItem,
  { canOpenQuery }: { canOpenQuery: boolean }
): string | null {
  if (!canOpenQuery || historyKind(item) !== "query" || item.executed_by_me !== true) return null;
  if (!item.question.trim()) return null;
  return querySqlGenerationUrl(item, APP_ROUTES.query);
}

/** 利用量の文言（NL2SQL の i18n。RAG と同じ文言。表示の規則は共通の `runUsageView` / `runListUsage`。#3543）。 */
function historyUsageLabels(): RunUsageLabels {
  return {
    unmeasured: t("history.detail.usageUnmeasured"),
    partial: t("history.detail.usagePartial"),
    modelCalls: (values) => t("history.detail.modelCallsValue", values),
    modelCallsPartial: (values) => t("history.detail.modelCallsPartial", values),
  };
}

/** 利用量を計測できない呼び出しの出どころの表示名（DB の中でモデルを呼ぶ Select AI。知らない値は ID のまま）。 */
function historyUsageSourceLabel(source: string): string {
  if (source === "select_ai") return t("history.usage.source.selectAi");
  if (source === "select_ai_agent") return t("history.usage.source.selectAiAgent");
  return source;
}

/**
 * 詳細の概要の「モデル」「token」「モデルの呼び出し」と「未計測の呼び出し」（RAG と同じ形。#3543）。記録の無い行は
 * 「未計測」（0 にしない）、Select AI だけの実行は数を作らず「未計測」、Enterprise AI の呼び出しと混ざれば「一部計測」。
 */
export function historyUsageView(item: Pick<HistoryItem, "usage">): RunUsageView {
  return runUsageView(item.usage, { labels: historyUsageLabels(), sourceLabel: historyUsageSourceLabel });
}

