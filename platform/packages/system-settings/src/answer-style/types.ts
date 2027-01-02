import { jsonRequest, type ApiRequest } from "../api-request";

/** 本人の回答の書き方（`GET /api/account/answer-style`。#7304）。 */
export interface AnswerStyleData {
  enabled: boolean;
  text: string;
  updated_at: string | null;
  version: number;
  max_chars: number;
}

export interface AnswerStyleApi {
  get: (options?: { signal?: AbortSignal }) => Promise<AnswerStyleData>;
  setEnabled: (enabled: boolean) => Promise<AnswerStyleData>;
  save: (payload: { text: string; version: number }) => Promise<AnswerStyleData>;
  clear: () => Promise<AnswerStyleData>;
}

export const ANSWER_STYLE_QUERY_KEY = ["account", "answer-style"] as const;

/** 製品の通信の関数（Cookie・CSRF・失敗の形式を持つ）から、本人の画面の API を作る。 */
export function createAnswerStyleApi(request: ApiRequest): AnswerStyleApi {
  const path = "/api/account/answer-style";
  return {
    get: ({ signal } = {}) => request(path, { signal }),
    setEnabled: (enabled) => request(`${path}/enabled`, jsonRequest("PUT", { enabled })),
    save: (payload) => request(path, jsonRequest("PUT", payload)),
    clear: () => request(path, jsonRequest("DELETE")),
  };
}
