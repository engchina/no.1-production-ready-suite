// DB 管理チャット（#2264）の画面のロジック。会話とターンはサーバーが保存し（#2319）、続きの質問の
// 文脈もサーバーが保存した会話から作る。結果の行は保存しない（開き直したら要約と「もう一度実行」）。
//
// 生成した SQL はサーバーが文に分け（PL/SQL のブロックは 1 文）、文ごとに分類・実行する（#2333。
// SQL Developer などのワークシートと同じ）。「すべて実行」は上から順に実行し、最初のエラーで止める。
//
// 処理の経過は backend が生成のときに共通の span の表に書いた span の木（#3226 の案 A）を、ターンの処理の経過の
// API で読み、SQL 生成と同じ工程の定義（`CHAT_PROGRESS_STEP_DEFINITIONS`）と共通の `ChatProgress` で出す
// （生成 → SQL の確認（サーバーの分類））。実行は経過に足さない（文の区画に出す）。
import {
  chatProgressHasSpans,
  chatProgressStepsFromEvents,
  chatProgressTraceIdOf,
  chatProgressTerminalOf,
  parseChatProgressEvents,
  type ChatProgressStep,
  type ChatProgressTerminalStatus,
  type ChatProgressStepStatus,
  type TraceDetailsLabels,
  operationTimestampMs,
} from "@production-ready/ui";

// node:test(jiti)から直接 import されるため、"@/" alias でなく相対 path を使う。
import { t } from "../../lib/i18n";
import { CHAT_PROGRESS_STEP_DEFINITIONS, type TraceProgressResponse } from "./chatProgress";
import type {
  DbAdminChatExecuteData,
  DbAdminChatPlan,
  DbAdminChatRunAllSummary,
  DbAdminChatStatementLastExecution,
  DbAdminChatStatementOutcome,
  DbAdminChatStatementPlan,
  DbAdminChatTurn,
  DbAdminExecuteData,
} from "./types";

/** 会話の往復の上限（backend の DB_ADMIN_CHAT_TURN_LIMIT と同じ。超えたら新しい会話を勧める）。 */
export const DB_ADMIN_CHAT_TURN_LIMIT = 50;

/** 1 文の実行の状態。 */
export interface DbAdminChatExecution extends ServerComparable {
  /** `not_run` は「すべて実行」が前の文の失敗で止めたため実行しなかった文。 */
  status: "running" | "done" | "failed" | "not_run";
  startedAtMs: number;
  finishedAtMs?: number;
  result?: DbAdminExecuteData | null;
  /** 開き直したときの保存した要約（行は持たない）。この画面で受け取った結果には無い。 */
  saved?: DbAdminChatStatementLastExecution | null;
  /** 実行の要求そのものの失敗（権限・通信・timeout）。SQL の失敗は `result` の文の状態。 */
  requestError?: unknown;
}

/** 実行の状態のうち、サーバーの状態と比べるための項目（#7609）。 */
interface ServerComparable {
  /** サーバーの時計の時刻（結果は終わった時刻、実行中は始めた時刻、要求の失敗はその前に知っていた状態の時刻）。 */
  serverAt?: string;
  /** サーバーが知らせた実行の状態（この画面で待っている実行ではない）。 */
  active?: "running" | "unconfirmed";
}

/** ターンの「すべて実行」の状態。 */
export interface DbAdminChatRunAll extends ServerComparable {
  status: "running" | "done" | "failed";
  startedAtMs: number;
  finishedAtMs?: number;
  data?: DbAdminChatExecuteData | null;
  /** 開き直したときの保存した要約。 */
  saved?: DbAdminChatRunAllSummary | null;
  requestError?: unknown;
}

/** 1 往復の実行の状態（文の番号ごとの実行と「すべて実行」）。 */
export interface DbAdminChatTurnExecutions {
  statements: Record<number, DbAdminChatExecution>;
  runAll: DbAdminChatRunAll | null;
}

/** 文の分類（バッジ）: 読み取り専用 / 変更あり / 実行できない。 */
export type DbAdminChatStatementKind = "readOnly" | "change" | "blocked";

export function dbAdminChatStatementKind(statement: DbAdminChatStatementPlan): DbAdminChatStatementKind {
  if (statement.blocked_reason) return "blocked";
  return statement.select_only ? "readOnly" : "change";
}

function savedTimes(executedAt: string, elapsedMs: number): { startedAtMs: number; finishedAtMs?: number } {
  const finishedAtMs = operationTimestampMs(executedAt) ?? Number.NaN;
  return Number.isFinite(finishedAtMs)
    ? { startedAtMs: finishedAtMs - elapsedMs, finishedAtMs }
    : { startedAtMs: Date.now() };
}

/** 保存した 1 文の最後の実行の要約を、画面の実行の状態にする（行は保存していない）。 */
export function dbAdminChatSavedStatementExecution(
  saved: DbAdminChatStatementLastExecution,
): DbAdminChatExecution {
  if (saved.status === "unconfirmed") {
    return {
      status: "failed",
      ...savedTimes(saved.executed_at, 0),
      serverAt: saved.executed_at,
      active: "unconfirmed",
    };
  }
  return {
    status: saved.status === "succeeded" ? "done" : saved.status === "not_run" ? "not_run" : "failed",
    ...savedTimes(saved.executed_at, saved.result?.timing?.elapsed_ms ?? 0),
    serverAt: saved.executed_at,
    result: saved.result,
    saved,
  };
}

/** 保存したターンの文ごとの最後の実行・「すべて実行」の要約・実行中の印を、画面の実行の状態にする。 */
export function dbAdminChatSavedExecutions(turn: DbAdminChatTurn): DbAdminChatTurnExecutions {
  const statements: Record<number, DbAdminChatExecution> = {};
  for (const saved of turn.statement_executions ?? []) {
    statements[saved.index] = dbAdminChatSavedStatementExecution(saved);
  }
  const last = turn.last_run_all;
  let runAll: DbAdminChatRunAll | null = last
    ? {
        status: last.succeeded ? "done" : "failed",
        ...savedTimes(last.executed_at, 0),
        serverAt: last.executed_at,
        saved: last,
      }
    : null;
  const run = turn.active_run;
  if (run) {
    const state = {
      status: run.status === "running" ? ("running" as const) : ("failed" as const),
      startedAtMs: operationTimestampMs(run.started_at) ?? Date.now(),
      serverAt: run.started_at,
      active: run.status,
    };
    if (run.statement_index !== null) statements[run.statement_index] = state;
    else {
      runAll = state;
      // 止まった「すべて実行」は、どの文まで進んだか分からない。文ごとの「実行」の近くにも知らせる。
      if (run.status === "unconfirmed") {
        for (const { index } of turn.plan.statements) statements[index] = state;
      }
    }
  }
  return { statements, runAll };
}

/** この画面の実行の状態と、サーバーの状態のうち新しい方（同じなら行を持つこの画面の結果）。 */
function newerState<T extends ServerComparable & { status: string }>(local: T, saved: T | null | undefined): T {
  if (!saved || local.status === "running") return local;
  // 「すべて実行」が手前で止まって実行しなかった文は、前の「結果を確認できません」を消さない。
  if (local.status === "not_run" && saved.active === "unconfirmed") return saved;
  return (saved.serverAt ?? "") > (local.serverAt ?? "") ? saved : local;
}

/**
 * この画面で受け取った結果に、サーバーの状態を重ねる（#7609）。ほかの画面の実行や、応答を受け取れなかった実行が
 * 後から進んだら、そちらを出す。
 */
export function dbAdminChatMergeExecutions(
  saved: DbAdminChatTurnExecutions,
  local: DbAdminChatTurnExecutions | null | undefined,
): DbAdminChatTurnExecutions {
  const statements = { ...saved.statements };
  for (const [index, execution] of Object.entries(local?.statements ?? {})) {
    statements[Number(index)] = newerState(execution, saved.statements[Number(index)]);
  }
  return { statements, runAll: local?.runAll ? newerState(local.runAll, saved.runAll) : saved.runAll };
}

/** 実行の応答の 1 文の結果を、画面の実行の状態にする。 */
export function dbAdminChatExecutionFromOutcome(
  outcome: DbAdminChatStatementOutcome,
  data: DbAdminChatExecuteData,
  startedAtMs: number,
  finishedAtMs: number,
): DbAdminChatExecution {
  if (outcome.status === "not_run") {
    return { status: "not_run", startedAtMs, finishedAtMs, serverAt: data.timing.finished_at ?? undefined, result: null };
  }
  if (outcome.status === "confirmation_required") {
    // 画面は確認語が合うまで押せないので、ここに来るのは確認語の規則が変わったときだけ。
    return {
      status: "failed",
      startedAtMs,
      finishedAtMs,
      result: null,
      requestError: new Error(data.warnings[0] ?? t("dbAdminChat.execute.failed")),
    };
  }
  return {
    status: outcome.status === "succeeded" ? "done" : "failed",
    startedAtMs,
    finishedAtMs,
    serverAt: data.timing.finished_at ?? undefined,
    result: outcome.result,
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** 段階の名前は SQL 生成と同じ定義から作る。 */
function stepLabel(stage: "generate_sql" | "safety_check", status: ChatProgressStepStatus) {
  return CHAT_PROGRESS_STEP_DEFINITIONS[stage]?.label(status, {}) ?? stage;
}

/** 生成の段階（送信中・失敗の表示。応答が届くまでの仮の行）。 */
export function dbAdminChatGenerateStep(
  status: ChatProgressStepStatus,
  startedAtMs: number,
  finishedAtMs?: number,
): ChatProgressStep {
  return {
    id: "generate_sql",
    label: stepLabel("generate_sql", status),
    status,
    startedAt: iso(startedAtMs),
    finishedAt: finishedAtMs === undefined ? undefined : iso(finishedAtMs),
  };
}

/** 1 往復の処理の経過（#3226 の案 A）。 */
export interface DbAdminChatProgress {
  terminal: ChatProgressTerminalStatus | null;
  steps: ChatProgressStep[];
  traceId?: string;
  /** span の無い古い形式のターン（処理の経過の位置に古い形式の案内を出す）。 */
  legacy: boolean;
  /** 書けなかった span がある（「一部の処理だけを記録しています。」を出す）。 */
  partial: boolean;
  readTruncated: boolean;
  droppedSpans: number;
}

/**
 * 1 往復の処理の経過: ターンの処理の経過の API（共通の span の表の snapshot）の span の木（生成 → SQL の確認と、その中の
 * モデルの呼び出し）。実行（「実行」「もう一度実行」「すべて実行」）は利用者が後から押す操作なので経過に足さず、その文の
 * 区画の実行の表示に出す。経過は生成したときのまま変わらない。まだ読めていない（`trace` が無い）ときは何も出さない。
 */
export function dbAdminChatTraceProgress(
  turnId: string,
  trace: TraceProgressResponse | undefined,
  traceLabels?: TraceDetailsLabels,
): DbAdminChatProgress {
  const events = parseChatProgressEvents(trace?.events);
  const steps = chatProgressStepsFromEvents(events, CHAT_PROGRESS_STEP_DEFINITIONS, turnId, { traceLabels });
  const traceId = chatProgressTraceIdOf(events);
  const droppedSpans = trace?.droppedSpans ?? 0;
  const readTruncated = trace?.readTruncated === true;
  const partial = droppedSpans > 0 || readTruncated;
  return {
    steps,
    terminal: chatProgressTerminalOf(events, turnId),
    ...(traceId ? { traceId } : {}),
    legacy: events.length > 0 && !chatProgressHasSpans(events) && !partial,
    partial,
    readTruncated,
    droppedSpans,
  };
}

/** 実行の結果が成功か（全部の文が成功・実行済み）。 */
export function dbAdminExecutionSucceeded(result: DbAdminExecuteData): boolean {
  return (
    result.statements.length > 0 &&
    result.statements.every((item) => item.status === "success" || item.status === "executed")
  );
}

/** 実行の結果のうち、AI のエラー分析に渡す失敗の内容（失敗の文と ORA のメッセージ・警告）。 */
export function dbAdminFailureText(result: DbAdminExecuteData): string {
  const lines = result.statements
    .filter((item) => item.error_message)
    .map((item) => `#${item.index} ${item.statement_type}: ${item.error_message}`);
  return [...lines, ...result.warnings].join("\n");
}

/** 確認語が一致したか（前後の空白は無視。確認語が要らないなら常に true）。 */
export function dbAdminChatConfirmed(
  target: { requires_confirmation: boolean; confirmation_target: string },
  value: string,
): boolean {
  if (!target.requires_confirmation) return true;
  return value.trim() === target.confirmation_target;
}

/** 1 文を実行できるか（止める文でなく、確認語が要るなら一致している）。 */
export function dbAdminChatCanRunStatement(statement: DbAdminChatStatementPlan, confirmation: string): boolean {
  return !statement.blocked_reason && dbAdminChatConfirmed(statement, confirmation);
}

/** 「すべて実行」できるか（止める文が無く、確認語が要るなら一致している）。 */
export function dbAdminChatCanRunAll(plan: DbAdminChatPlan, confirmation: string): boolean {
  return plan.statements.length > 0 && !plan.blocked && dbAdminChatConfirmed(plan, confirmation);
}

/** 「すべて実行」を止める文の番号（「#2・#4」）。 */
export function dbAdminChatBlockedStatementLabels(plan: DbAdminChatPlan): string {
  return plan.statements
    .filter((statement) => statement.blocked_reason)
    .map((statement) => `#${statement.index}`)
    .join("・");
}
