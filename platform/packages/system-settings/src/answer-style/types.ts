/** 本人の回答の書き方（`GET /api/account/answer-style`。#7304）。 */
export interface AnswerStyleData {
  /** 管理者がこの機能を使えるようにしているか。 */
  available: boolean;
  enabled: boolean;
  text: string;
  /** 本人が直した内容か（自動の更新を止めている）。 */
  edited: boolean;
  updated_at: string | null;
  version: number;
  max_chars: number;
  questions_per_update: number;
}

export interface AnswerStyleApi {
  get: (options?: { signal?: AbortSignal }) => Promise<AnswerStyleData>;
  setEnabled: (enabled: boolean) => Promise<AnswerStyleData>;
  save: (payload: { text: string; version: number }) => Promise<AnswerStyleData>;
  resumeAuto: () => Promise<AnswerStyleData>;
  clear: () => Promise<AnswerStyleData>;
}

export interface AnswerStyleSettingsData {
  enabled: boolean;
}

/** 機能を使うかの設定（`/api/settings/answer-style`。system_admin だけ）。 */
export interface AnswerStyleSettingsApi {
  get: (options?: { signal?: AbortSignal }) => Promise<AnswerStyleSettingsData>;
  update: (payload: AnswerStyleSettingsData) => Promise<AnswerStyleSettingsData>;
}

export const ANSWER_STYLE_QUERY_KEY = ["account", "answer-style"] as const;
export const ANSWER_STYLE_SETTINGS_QUERY_KEY = ["settings", "answer-style"] as const;

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;

function send(method: string, body?: unknown): RequestInit {
  return body === undefined
    ? { method }
    : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

/** 製品の通信の関数（Cookie・CSRF・失敗の形式を持つ）から、本人の画面の API を作る。 */
export function createAnswerStyleApi(request: Request): AnswerStyleApi {
  const path = "/api/account/answer-style";
  return {
    get: ({ signal } = {}) => request(path, { signal }),
    setEnabled: (enabled) => request(`${path}/enabled`, send("PUT", { enabled })),
    save: (payload) => request(path, send("PUT", payload)),
    resumeAuto: () => request(`${path}/auto`, send("POST")),
    clear: () => request(path, send("DELETE")),
  };
}

export function createAnswerStyleSettingsApi(request: Request): AnswerStyleSettingsApi {
  const path = "/api/settings/answer-style";
  return {
    get: ({ signal } = {}) => request(path, { signal }),
    update: (payload) => request(path, send("PUT", payload)),
  };
}
