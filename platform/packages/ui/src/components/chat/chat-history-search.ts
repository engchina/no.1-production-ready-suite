/**
 * チャットの「会話の履歴」のキーワードの検索（3 製品の 4 つのチャットで同じ。#7301）。
 *
 * 検索の API は一覧と同じページの型を返し、各会話に「どこに一致したか」（`match`）を付ける。期間の外の会話も、
 * 開いている利用者の会話だけから探す。検索語は作業状態にだけ持ち、URL に書かない（API にも本文で送る）。
 */

/** 会話の中の一致した所（backend の `ChatHistoryMatch`）。範囲は Unicode の符号位置の [開始, 終わり)。 */
export interface ChatHistoryMatch {
  title_ranges: [number, number][];
  /** 一致した質問・回答の前後の文（会話名だけに一致したときは空）。 */
  excerpt: string;
  excerpt_ranges: [number, number][];
  /** 一致した質問・回答（メッセージ・ジョブ・Run など）の ID。その分岐を開くのに使う（#7236）。 */
  item_id?: string | null;
}

/** 検索語とページの位置（作業状態の値）。`target` は選んでいる対象（プロファイル・業務 Agent）で、変わったら使わない。 */
export interface ChatHistorySearchState {
  target: string;
  query: string;
  offset: number;
}

export const NO_CHAT_HISTORY_SEARCH: ChatHistorySearchState = { target: "", query: "", offset: 0 };

export function isChatHistorySearchState(value: unknown): value is ChatHistorySearchState {
  const search = value as ChatHistorySearchState;
  return (
    typeof search === "object" &&
    search !== null &&
    typeof search.target === "string" &&
    typeof search.query === "string" &&
    Number.isInteger(search.offset) &&
    search.offset >= 0
  );
}

/** 検索語の上限（backend の `CHAT_HISTORY_QUERY_MAX_LENGTH`）。 */
export const CHAT_HISTORY_QUERY_MAX_LENGTH = 200;

export const CHAT_HISTORY_SEARCH_LABELS = {
  field: "会話名・質問・回答で検索",
  clear: "検索語をクリア",
  refreshing: "検索しています",
  resultCount: (total: number) => `${total.toLocaleString("ja-JP")} 件が一致しました`,
  noMatch: (query: string) => `「${query}」に一致する会話がありません`,
} as const;
