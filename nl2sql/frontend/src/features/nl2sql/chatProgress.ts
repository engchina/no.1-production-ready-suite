// NL2SQL の処理の経過の工程の定義（#1145 / #1359 / #3226）。
//
// 処理の経過は実行の trace（span の木）の投影（#3226 の案 A）。span は共通の span の表にあり（開始待ち・準備・生成・
// 安全性の確認・実行・結果の整形と、その中のモデルの呼び出しなど）、画面は記録ごとの API（`.../trace`。span の表の
// snapshot）を共有の `useTraceProgressSnapshot` で読んで木にする。ここは工程の span（`kind`）の名前（i18n）と
// 補足（参照した表・行数）を付けるだけにする。状態と時刻は span の実測。
export {
  CHAT_PROGRESS_LABELS,
  chatStageName,
  NL2SQL_TRACE_DETAILS_LABELS,
  CHAT_PROGRESS_STEP_DEFINITIONS,
  chatQueueProgressSteps,
  jobTracePath,
} from "@production-ready/system-settings/sql-screens/chatProgress";


/** 実行履歴の行の処理の経過の API。 */
export const historyTracePath = (historyId: string) =>
  `/api/nl2sql/history/${encodeURIComponent(historyId)}/trace`;


/** DB 管理チャットのターンの処理の経過の API。 */
export const dbAdminChatTurnTracePath = (conversationId: string, turnId: string) =>
  `/api/nl2sql/db-admin-chat/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/trace`;


/** 処理の経過の API の応答（未検証の入力）。イベントは共有の検証（`parseChatProgressEvents`）に渡す。 */
export interface TraceProgressResponse {
  events: unknown;
  readTruncated?: boolean;
  /** 書けなかった span の数（1 以上なら「一部の処理だけを記録しています」）。 */
  droppedSpans: number;
}


export function parseTraceProgressResponse(value: unknown): TraceProgressResponse {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const dropped = source.dropped_spans;
  return {
    events: Array.isArray(source.events) ? source.events : [],
    droppedSpans: typeof dropped === "number" && Number.isInteger(dropped) && dropped > 0 ? dropped : 0,
    readTruncated: source.read_truncated === true,
  };
}
