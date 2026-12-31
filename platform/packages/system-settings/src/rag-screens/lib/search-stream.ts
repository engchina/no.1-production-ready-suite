/**
 * RAG 検索の SSE ストリーミングクライアント（POST /api/search/stream）。
 * バックエンドは run / stage(複数) / metadata / delta(複数) / citations / done のイベントを送る。
 * `run` は最初に送る実行の id（trace_id）。処理の経過は配信では送らず、画面が実行の trace の API
 * （`GET /api/search/runs/{trace_id}/trace`。共通の span の表の snapshot。#3226）で読む。`stage` は工程の開始・
 * 終了だけ（状態の 1 行に使う）。
 * stream を始めた後の失敗（timeout・回答形式の検証の失敗・内部エラー）は `error` event で届く。
 */

import { appPath } from "./base-path";
import {
  ApiError,
  apiErrorFromEnvelope,
  apiErrorFromFetchFailure,
  notifyResponseAuthStatus,
  withCsrfHeaders,
  type RetrievedChunk,
  type SearchDiagnostics,
  type SearchRequestBody,
} from "./api";
import { t } from "./i18n";

export interface SearchStageEvent {
  occurred_at_ms?: number;
  trace_id: string;
  stage: string;
  outcome: "started" | "success" | "error" | "cancelled" | "skipped";
  elapsed_ms: number;
}

export interface SearchStreamHandlers {
  onStage?: (stage: SearchStageEvent) => void;
  /** 実行の id（trace_id。処理の経過を実行の trace の API で読む。#3226）。最初に 1 回届く。 */
  onRun?: (run: { trace_id: string }) => void;
  onMetadata?: (meta: {
    trace_id: string;
    elapsed_ms: number;
    guardrail_warnings: string[];
    diagnostics: SearchDiagnostics;
    /** 回答の注意書き（回答の本文と根拠の後に出す。無いときは null / 未指定。#2405）。 */
    notice?: string | null;
  }) => void;
  onDelta?: (text: string) => void;
  /** realtime stream 後にガードレールがマスク/差し替えした本文で累積回答を置換する。 */
  onReplace?: (text: string) => void;
  onCitations?: (citations: RetrievedChunk[]) => void;
  onDone?: (meta: { trace_id: string }) => void;
}

/** backend の `error` event の payload（`app/api/routes/search.py`）。 */
export interface SearchStreamErrorPayload {
  trace_id?: string;
  message?: string;
  error_type?: string;
  validation_codes?: string[];
  /** 失敗した工程（時間切れは工程の ID、それ以外は工程の名前。#2023）。 */
  stage?: string | null;
  /** LLM の応答が未完了の理由（`incomplete_details.reason`。#2023）。 */
  reason?: string;
  /** 未完了の出力の上限・使った token・推論の量（「詳細」に出す。#2023）。 */
  detail?: string;
  /** 失敗の code（再処理が要る文書の `RAG_DOCUMENT_REPROCESS_REQUIRED`・ORA の番号など）。 */
  error_code?: string;
}

const SEARCH_STREAM_PATH = "/api/search/stream";

/** `error` event の error_type を、同じ失敗を REST（`POST /api/search`）が返す HTTP status に揃える。 */
const STREAM_ERROR_STATUS: Record<string, number> = {
  TimeoutError: 504,
  GenerationContractError: 502,
  // LLM の応答が送り直しても未完了（REST は 502。#2023）。
  IncompleteResponse: 502,
  // 旧い形式の chunk が残り、文書の再解析・再分割が要る（REST は 409。#4550）。
  UnprojectedVisionSourceError: 409,
};

/**
 * `error` event の技術的な項目を「詳細」の項目にする（messaging.md §10.3。#2023）。
 * 時間切れの工程は文言に名前が入っているので重ねない。
 */
export function streamErrorDetails(outcome: SearchStreamErrorPayload) {
  const stage = outcome.error_type === "TimeoutError" ? "" : (outcome.stage ?? "");
  return [
    { label: t("search.stream.detail.traceId"), value: outcome.trace_id ?? "" },
    { label: t("search.stream.detail.errorType"), value: outcome.error_type ?? "" },
    { label: t("search.stream.detail.stage"), value: stage },
    { label: t("search.stream.detail.reason"), value: outcome.reason ?? "" },
    { label: t("search.stream.detail.output"), value: outcome.detail ?? "" },
  ].filter((item) => item.value.trim());
}

/**
 * SSE の配信を開く。HTTP の失敗（401・範囲外の 403 など）と通信断は ApiError にする。
 * RAG 検索と Wiki 検索の配信で共通（#6247）。
 */
export async function openSseStream(method: "GET" | "POST", path: string, init: { body?: string; signal?: AbortSignal } = {}): Promise<Response> {
  const request = { method, path };
  let res: Response;
  try {
    // 送る URL には配信の base を付ける（#1316）。エラーの表示の path は付けない。
    res = await fetch(appPath(path), {
      method,
      // Cookie セッションの CSRF（#214）。
      headers: withCsrfHeaders(method, {
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        Accept: "text/event-stream",
      }),
      credentials: "same-origin",
      body: init.body,
      signal: init.signal,
    });
  } catch (cause) {
    // 通信断（`TypeError: Failed to fetch`）は利用者向けの文の ApiError にする。中止はそのまま（#906）。
    throw apiErrorFromFetchFailure(cause, request) ?? cause;
  }

  if (!res.ok || !res.body) {
    // 401 はログインへ。範囲外の 403（RAG_SCOPE_FORBIDDEN）は検索結果の位置で理由を見せる（#224）。
    notifyResponseAuthStatus(res);
    let envelope: unknown = null;
    try {
      envelope = await res.json();
    } catch {
      // SSE エラー時に JSON でない場合は既定メッセージを使う
    }
    throw apiErrorFromEnvelope(res.status, envelope, res.headers.get("X-Request-ID"));
  }
  return res;
}

/**
 * SSE の `event:`/`data:` ブロックを解析しながら `dispatch` へ流し、`dispatch` が終わり（null 以外）を返したら
 * そこで読むのをやめて返す。終わりを受けずに stream が終わったら null。
 */
export async function readSseStream<O>(
  res: Response,
  request: { method: string; path: string },
  dispatch: (event: string, payload: unknown) => O | null,
): Promise<O | null> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let outcome: O | null = null;
  const handle = (block: string): O | null => {
    const parsed = parseSseBlock(block);
    return parsed ? dispatch(parsed.event, parsed.payload) : null;
  };

  while (outcome === null) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (cause) {
      // 受信の途中で接続が切れた（`TypeError: network error` など）。中止はそのまま（#906）。
      throw apiErrorFromFetchFailure(cause, request) ?? cause;
    }
    const { value, done } = chunk;
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n");

    let separator: number;
    while (outcome === null && (separator = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      outcome = handle(block);
    }
  }

  if (outcome === null) {
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, "\n").trim();
    if (buffer) outcome = handle(buffer);
  } else {
    // error / done の後は読まない（backend はその後に event を送らない）。
    void reader.cancel().catch(() => undefined);
  }
  return outcome;
}

function parseSseBlock(block: string): { event: string; payload: unknown } | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, payload: JSON.parse(dataLines.join("\n")) };
  } catch {
    return null;
  }
}

/**
 * SSE の `event:`/`data:` ブロックを解析しながらハンドラへ流す。
 *
 * `error` event を受けたら、または `done` を受けずに stream が終わったら ApiError を投げる
 * （途中の失敗を「該当なし」の完了として見せない。#285）。
 */
export async function streamSearch(
  body: SearchRequestBody,
  handlers: SearchStreamHandlers,
  signal?: AbortSignal
): Promise<void> {
  const request = { method: "POST", path: SEARCH_STREAM_PATH };
  const res = await openSseStream("POST", SEARCH_STREAM_PATH, { body: JSON.stringify(body), signal });
  const requestId = res.headers.get("X-Request-ID") ?? undefined;
  const outcome = await readSseStream<Exclude<StreamOutcome, null>>(res, request, (event, payload) => dispatchEvent(event, payload, handlers));

  if (outcome === "done") return;
  throw streamError(outcome, requestId);
}

/**
 * 配信の終わり方を ApiError にする。`null` は `done` を受けずに終わった（proxy の timeout・接続断など）。
 * `status` は `error` event が HTTP の status を持つとき（Wiki 検索の 404 など）に使う。
 */
export function streamError(outcome: (SearchStreamErrorPayload & { status?: number }) | null, requestId?: string): ApiError {
  if (outcome === null) return new ApiError(502, [t("search.stream.incomplete")], { requestId });
  return new ApiError(
    outcome.status ?? STREAM_ERROR_STATUS[outcome.error_type ?? ""] ?? 500,
    [outcome.message?.trim() || t("search.stream.failed")],
    { requestId, errorCode: outcome.error_code, extraDetails: streamErrorDetails(outcome) }
  );
}

/** stream の終わり方。null はまだ終わっていない（done も error も受けていない）。 */
type StreamOutcome = "done" | SearchStreamErrorPayload | null;

function dispatchEvent(event: string, payload: unknown, handlers: SearchStreamHandlers): StreamOutcome {
  switch (event) {
    case "stage":
      handlers.onStage?.(payload as SearchStageEvent);
      break;
    case "run": {
      const traceId = (payload as { trace_id?: unknown } | null)?.trace_id;
      if (typeof traceId === "string" && traceId) handlers.onRun?.({ trace_id: traceId });
      break;
    }
    case "metadata":
      handlers.onMetadata?.(payload as Parameters<NonNullable<SearchStreamHandlers["onMetadata"]>>[0]);
      break;
    case "delta":
      handlers.onDelta?.((payload as { text: string }).text);
      break;
    case "replace":
      handlers.onReplace?.((payload as { text: string }).text);
      break;
    case "citations":
      handlers.onCitations?.(payload as RetrievedChunk[]);
      break;
    case "done":
      handlers.onDone?.(payload as { trace_id: string });
      return "done";
    case "error":
      return (payload && typeof payload === "object" ? payload : {}) as SearchStreamErrorPayload;
  }
  return null;
}
