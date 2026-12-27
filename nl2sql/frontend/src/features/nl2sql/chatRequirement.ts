// チャットの回答前の確認（#1442）の決まりごと。
//
// チャットで質問を送ると、SQL を作る前に要件の検査（回答前の確認の session の作成）を自動で行う。確認が要らない
// （SELECT・FROM が明確で、足りない・あいまいな情報が無い）ときは聞かずにそのまま SQL を作り、確認が要るときは
// 会話の中で 1 問ずつ聞く。全部に答えたら、まとめ（再検査・SQL の骨組み）を利用者が確かめてから SQL を作る。
// 送った質問と session の ID は作業状態に残し、再読込・画面の移動の後も同じ確認を続ける。
//
// node:test(jiti)から直接 import されるため、"@/" alias でなく相対 path を使う。
import {
  isChatQuestionEdit,
  type ChatAttachmentItem,
  type ChatQuestionEdit,
  type OptimisticChatMessage,
} from "@production-ready/ui";

import type { QuerySessionCreateRequest } from "./ontology/types";
import type { Nl2SqlEngine } from "./types";

/** チャットの 1 回の送信の内容。再送信は同じ内容（同じ job ID）で送り直す。 */
export interface ChatJobRequest {
  question: string;
  profile_id: string;
  engine: Nl2SqlEngine;
  /** 利用者が選んだモデル（生成方法が Enterprise AI のときだけ。#7234）。 */
  model_id?: string;
  previous_job_id: string | null;
  /** 会話の最初の質問のやり直し（会話の ID。`previous_job_id` と同時に渡さない。#7236）。 */
  retry_conversation_id?: string;
  /** 送信の前に画面が決める job ID（#900）。 */
  client_job_id: string;
  /** チャットの回答前の確認で反映した session（#1442）。確認せずに作るときは無い。 */
  requirement_session_id?: string;
  /** 回答前の確認を「確認せずに SQL を生成」で飛ばした（#1839。会話に残すだけで生成は変えない）。 */
  requirement_skipped?: boolean;
  /** 質問に添付するファイル（`uploadChatAttachment` の `attachment_id`。#2517）。 */
  attachment_ids?: string[];
}

/** 送った質問の要件の検査・確認（作業状態に残す。生成のジョブを投入するまで）。 */
export interface ChatRequirementCheck {
  request: ChatJobRequest;
  /** 送った時刻（要件の検査の経過時間の起点）。 */
  sentAtMs: number;
  /** 作った回答前の確認の session（作成の応答の前は空）。 */
  sessionId: string;
  /** 質問に添付したファイルの表示（再読込・もう一度確認の後も出す。送る ID は `request.attachment_ids`）。 */
  attachments?: ChatAttachmentItem[];
  /** 過去の質問をやり直しているときの編集（中止したら編集に戻す。#7236）。 */
  retry?: ChatQuestionEdit;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ENGINES: readonly Nl2SqlEngine[] = ["select_ai", "select_ai_agent", "enterprise_ai_direct"];

function isAttachmentItem(value: unknown): value is ChatAttachmentItem {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.fileName === "string" &&
    typeof value.sizeBytes === "number"
  );
}

/** 作業状態の編集中の質問（JSON。編集していない・壊れた値は null）。 */
export function decodeQuestionEdit(raw: string): ChatQuestionEdit | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isChatQuestionEdit(value) ? value : null;
  } catch {
    return null;
  }
}

/** 作業状態から戻した値を検査する（古い形・壊れた値は捨てる）。 */
export function parseChatRequirementCheck(value: unknown): ChatRequirementCheck | null {
  if (!isRecord(value) || !isRecord(value.request)) return null;
  const request = value.request;
  if (
    typeof request.question !== "string" ||
    !request.question.trim() ||
    typeof request.profile_id !== "string" ||
    typeof request.client_job_id !== "string" ||
    !request.client_job_id ||
    !ENGINES.includes(request.engine as Nl2SqlEngine) ||
    !(request.previous_job_id === null || typeof request.previous_job_id === "string")
  ) {
    return null;
  }
  if (typeof value.sentAtMs !== "number" || typeof value.sessionId !== "string") return null;
  return {
    request: {
      question: request.question,
      profile_id: request.profile_id,
      engine: request.engine as Nl2SqlEngine,
      ...(typeof request.model_id === "string" ? { model_id: request.model_id } : {}),
      previous_job_id: request.previous_job_id,
      ...(typeof request.retry_conversation_id === "string"
        ? { retry_conversation_id: request.retry_conversation_id }
        : {}),
      client_job_id: request.client_job_id,
      // 質問に添付したファイル（#2517）。確認の後に SQL の生成へ渡す。
      ...(Array.isArray(request.attachment_ids) &&
      request.attachment_ids.every((item) => typeof item === "string")
        ? { attachment_ids: request.attachment_ids as string[] }
        : {}),
    },
    sentAtMs: value.sentAtMs,
    sessionId: value.sessionId,
    ...(Array.isArray(value.attachments) && value.attachments.every(isAttachmentItem)
      ? { attachments: value.attachments }
      : {}),
    ...(value.retry && isChatQuestionEdit(value.retry) ? { retry: value.retry } : {}),
  };
}

/** 作業状態に残す文字列（JSON。確認が無ければ空）。 */
export function encodeChatRequirementCheck(check: ChatRequirementCheck | null): string {
  return check ? JSON.stringify(check) : "";
}

/** 作業状態の文字列から戻す（空・壊れた値は確認なし）。 */
export function decodeChatRequirementCheck(raw: string): ChatRequirementCheck | null {
  if (!raw) return null;
  try {
    return parseChatRequirementCheck(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 送った質問（#907）と、その送信の内容（作業状態に残す。ジョブを投入できるまで。#7309）。 */
export interface PendingSend {
  message: OptimisticChatMessage;
  request: ChatJobRequest;
  /** 質問に添付したファイル（#2517。送った質問の下に出す）。 */
  attachments: ChatAttachmentItem[];
  /** 過去の質問をやり直しているときの編集（その質問とその後を画面から外す。#7236）。 */
  retry?: ChatQuestionEdit;
  /** 別の会話を見ている間に安全チェックが止めた。会話に戻ったら、質問と添付を入力欄に戻す（1 回だけ）。 */
  restore?: boolean;
}

export function encodePendingSend(pending: PendingSend | null): string {
  return pending ? JSON.stringify(pending) : "";
}

const PENDING_STATUSES: readonly unknown[] = ["sending", "failed", "blocked"];

/** 作業状態の文字列から戻す（空・壊れた値は送った質問なし）。 */
export function decodePendingSend(raw: string): PendingSend | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !isRecord(value.message)) return null;
    const { localId, status, sentAtMs } = value.message;
    const { requirement_session_id, requirement_skipped } = isRecord(value.request) ? value.request : {};
    const sent = parseChatRequirementCheck({ ...value, sentAtMs, sessionId: "" });
    if (!sent || typeof localId !== "string" || !PENDING_STATUSES.includes(status)) return null;
    return {
      message: {
        localId,
        content: sent.request.question,
        status: status as OptimisticChatMessage["status"],
        sentAtMs: sent.sentAtMs,
      },
      // 確認の結果（確かめた session・確認せずに作る）は、投入のときに付けたもの。
      request: {
        ...sent.request,
        ...(typeof requirement_session_id === "string" ? { requirement_session_id } : {}),
        ...(requirement_skipped === true ? { requirement_skipped } : {}),
      },
      attachments: sent.attachments ?? [],
      ...(sent.retry ? { retry: sent.retry } : {}),
      ...(value.restore === true ? { restore: true } : {}),
    };
  } catch {
    return null;
  }
}

/** 要件の検査の session を作る要求（チャットの業務プロファイル・会話の続き）。 */
export function chatRequirementSessionRequest(request: ChatJobRequest): QuerySessionCreateRequest {
  return {
    question: request.question,
    profile_id: request.profile_id,
    engine: request.engine,
    clarification_mode: "guided",
    chat: true,
    previous_job_id: request.previous_job_id,
    retry_conversation_id: request.retry_conversation_id,
    attachment_ids: request.attachment_ids,
    client_job_id: request.client_job_id,
  };
}

/**
 * 同じ送信（job ID）の検査は同じ session にする（再読込で作り直しても二重に作らない。作成が終わっていれば
 * サーバーは作った session を返す）。
 */
export function chatRequirementIdempotencyKey(clientJobId: string): string {
  return `nl2sql:chat-requirement:${clientJobId}`;
}

