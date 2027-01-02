import {
  confirmDatabaseUnavailable,
  isDatabaseReadinessRequest,
  PERSISTENCE_RECOVERY_PATH,
  reportDatabaseOperationalFailure,
  shouldConfirmDatabaseUnavailable,
  type DatabaseOperationalFailure,
} from "./database-load-error";
import {
  appPath,
} from "./base-path";
import {
  t,
} from "./i18n";
import {
  ApiTransportError,
  httpApiErrorPresentation,
  isAbortError,
  isNetworkFailure,
  parseSuccessEnvelope,
  isTimeoutError,
  type ApiErrorDetailLabels,
  type ApiErrorPresentable,
  type ApiErrorPresentation,
} from "@production-ready/ui";
import {
  csrfHeader,
  notifyAuthResponse,
} from "../../index";

export { isAbortError, isTransportError } from "@production-ready/ui";


export interface ApiEnvelope<T> {
  data: T;
  error?: string;
  error_code?: string;
  request_id?: string;
  problem?: ApiProblem;
}


export interface ApiFieldProblem {
  pointer: string;
  code: string;
  message: string;
  /** 入力の検証エラー（422）の、利用者に見せる位置（`cases[0].query`）と技術的な原文（#1065）。 */
  location?: string;
  raw_location?: string;
  raw_message?: string;
}


export interface ApiProblem {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  request_id: string;
  retryable: boolean;
  field_errors: ApiFieldProblem[];
}


export interface ApiErrorDetails {
  summary?: string;
  cause?: string;
  actions?: string[];
  target_name?: string;
  target_type?: string;
  operation?: string;
  raw_message?: string;
}


export interface ApiRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: HeadersInit;
}


/** requestSignal が付けた待ち時間の上限（timeout の文に秒数を出すため）。 */
const signalTimeouts = new WeakMap<AbortSignal, number>();


export function requestSignal(options: ApiRequestOptions): AbortSignal | undefined {
  if (!options.timeoutMs || options.timeoutMs <= 0) return options.signal;
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
  signalTimeouts.set(signal, options.timeoutMs);
  return signal;
}


type TransportRequest = { method: string; path: string; timeoutMs?: number };


/** 応答の本文を読むときの失敗に、要求（method・path・上限）を添えるため。 */
const responseRequests = new WeakMap<Response, TransportRequest>();


function transportRequest(
  method: string,
  path: string,
  signal?: AbortSignal | null,
): TransportRequest {
  return {
    method,
    path: path.split("?")[0] ?? path,
    timeoutMs: signal ? signalTimeouts.get(signal) : undefined,
  };
}


let inFlightPersistenceRecovery: Promise<boolean> | null = null;


function recoverPersistenceForSafeRead(): Promise<boolean> {
  if (inFlightPersistenceRecovery) return inFlightPersistenceRecovery;
  const recovery: Promise<boolean> = (async () => {
    const headers = new Headers({
      Accept: "application/json",
      ...csrfHeader("POST"),
    });
    try {
      const response = await fetch(appPath(PERSISTENCE_RECOVERY_PATH), {
        method: "POST",
        headers,
        credentials: "include",
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return false;
      const payload = (await response.json()) as {
        data?: { ready?: unknown; writable?: unknown };
      };
      return payload.data?.ready === true && payload.data?.writable === true;
    } catch {
      return false;
    }
  })().finally(() => {
    if (inFlightPersistenceRecovery === recovery)
      inFlightPersistenceRecovery = null;
  });
  inFlightPersistenceRecovery = recovery;
  return recovery;
}


/**
 * 応答の 401 / 403 を共通の認証イベントとして通知する。403 は error_code が経路の権限拒否の
 * ときだけ権限なしの画面へ移し、権限の付与の制限などは画面がその場で表示する（#224）。
 * 本文を読む前に呼ぶ（本文は消費しない）。
 */
function notifyResponseAuthStatus(response: Response) {
  if (response.ok) return;
  void notifyAuthResponse(response);
}


async function recoverAndRetrySafeRequest(
  path: string,
  method: string,
  init: RequestInit,
  failure: DatabaseOperationalFailure | null,
): Promise<Response | null> {
  if (
    failure?.kind !== "persistence" ||
    (method !== "GET" && method !== "HEAD") ||
    !(await recoverPersistenceForSafeRead())
  ) {
    return null;
  }
  try {
    return await fetch(appPath(path), init);
  } catch {
    return null;
  }
}


/** 要求の signal（待ち時間の上限・中止）が先に来たら、promise を待たずにその理由で終える。 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (cause: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(cause);
      },
    );
  });
}


/**
 * 失敗が DB の未到達によるものかを確かめる。確認は要求の signal（待ち時間の上限・中止）でも打ち切る（#1160）。
 * 確認が返らない間に要求の上限を過ぎたら、要求の timeout として失敗にする（取り直しを止めたままにしない）。
 */
async function confirmDatabaseUnavailableFor(
  method: string,
  path: string,
  signal: AbortSignal | null | undefined,
): Promise<DatabaseOperationalFailure | null> {
  let failure: DatabaseOperationalFailure | null = null;
  try {
    await untilAborted(
      confirmDatabaseUnavailable(fetch, (next) => {
        failure = next;
      }),
      signal,
    );
  } catch (cause) {
    if (isTimeoutError(cause)) {
      throw new ApiTransportError("timeout", transportRequest(method, path, signal), cause);
    }
    throw cause;
  }
  return failure;
}


/**
 * アプリ全体の API 境界。Cookie セッション、CSRF、認証状態イベントを一箇所で扱う。
 * `path` は画面の書く `/api/...` のまま受け取り、送る直前に配信の前置き（`/nl2sql/` など。#1316）を付ける。
 * 判定・エラーの文（readiness の判定・transport の失敗の path）は前置きの無い `path` で行う。
 */
export async function apiFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  headers.set("Accept", headers.get("Accept") ?? "application/json");
  for (const [name, value] of Object.entries(csrfHeader(method))) {
    headers.set(name, value);
  }
  const requestInit = {
    ...init,
    headers,
    credentials: "include",
  } satisfies RequestInit;
  let response: Response;
  try {
    response = await fetch(appPath(path), requestInit);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    if (isTimeoutError(cause)) {
      throw new ApiTransportError(
        "timeout",
        transportRequest(method, path, init.signal),
        cause,
      );
    }
    if (!isDatabaseReadinessRequest(path)) {
      const failure = await confirmDatabaseUnavailableFor(method, path, init.signal);
      const retried = await recoverAndRetrySafeRequest(
        path,
        method,
        requestInit,
        failure,
      );
      if (retried) {
        notifyResponseAuthStatus(retried);
        return retried;
      }
      if (failure) reportDatabaseOperationalFailure(failure);
    }
    if (isNetworkFailure(cause)) {
      throw new ApiTransportError(
        "network",
        transportRequest(method, path, init.signal),
        cause,
      );
    }
    throw cause;
  }
  responseRequests.set(response, transportRequest(method, path, init.signal));
  notifyResponseAuthStatus(response);
  if (shouldConfirmDatabaseUnavailable(path, response.status)) {
    const failure = await confirmDatabaseUnavailableFor(method, path, init.signal);
    const retried = await recoverAndRetrySafeRequest(
      path,
      method,
      requestInit,
      failure,
    );
    if (retried) {
      notifyResponseAuthStatus(retried);
      return retried;
    }
    if (failure) reportDatabaseOperationalFailure(failure);
  }
  return response;
}


/** 本文の読み取り中に待ち時間の上限を超えた・接続が切れたときも、利用者向けの失敗にする（#900）。 */
async function readBody<T>(response: Response, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    const request = responseRequests.get(response) ?? { method: "", path: "" };
    if (isTimeoutError(cause)) throw new ApiTransportError("timeout", request, cause);
    if (isNetworkFailure(cause)) throw new ApiTransportError("network", request, cause);
    throw cause;
  }
}


/** 成功の応答の envelope。本文が無ければ null、読めない本文は投げる（空の成功にしない。#7961）。 */
export function readSuccessEnvelope(response: Response): Promise<object | null> {
  return readBody(response, async () => parseSuccessEnvelope(await response.text()));
}


export async function parseJson<T>(response: Response): Promise<T> {
  const payload = (await readBody(response, () => response.json())) as ApiEnvelope<T> & {
    error_messages?: unknown;
    detail?: unknown;
    error_details?: ApiErrorDetails;
  };
  if (!response.ok) {
    // 共通例外ハンドラは ApiResponse { error_messages: [...] } 形式で返す
    const errorMessages = payload.error_messages;
    const detailMessages =
      typeof payload.detail === "object" &&
      payload.detail !== null &&
      "errors" in payload.detail
        ? (payload.detail as { errors?: unknown }).errors
        : undefined;
    const messages = Array.isArray(detailMessages)
      ? detailMessages.map(String)
      : Array.isArray(errorMessages) && errorMessages.length > 0
        ? errorMessages.map(String)
        : [
            payload.error ||
              (payload.detail
                ? String(payload.detail)
                : "API リクエストに失敗しました"),
          ];
    const problem = decodeApiProblem(payload.problem);
    const requestId =
      problem?.request_id ||
      response.headers.get("X-Request-ID") ||
      payload.request_id;
    throw new ApiError(
      response.status,
      messages,
      payload.error_code,
      payload.error_details,
      problem,
      requestId,
    );
  }
  return payload.data;
}


export interface ApiResponseMetadata<T> {
  data: T;
  etag: string;
}


export async function apiGet<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const response = await apiFetch(path, { signal: requestSignal(options) });
  return parseJson<T>(response);
}


export async function apiGetWithMetadata<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<ApiResponseMetadata<T>> {
  const response = await apiFetch(path, { signal: requestSignal(options) });
  const data = await parseJson<T>(response);
  return {
    data,
    etag: response.headers.get("ETag")?.replaceAll('"', "") ?? "",
  };
}


export async function apiPost<T>(
  path: string,
  body?: unknown,
  options: ApiRequestOptions = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  headers.set("Content-Type", "application/json");
  const response = await apiFetch(path, {
    method: "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: requestSignal(options),
  });
  return parseJson<T>(response);
}


/** API 由来のエラー。`messages` は日本語のユーザー向け文言。 */
export class ApiError extends Error implements ApiErrorPresentable {
  readonly status: number;
  /** 表示用メッセージ。認証・rate limit・5xx・migration 未適用では request ID を付与する */
  readonly messages: string[];
  /** リクエスト ID を付与していない元メッセージ(利用者向けに ID を出したくない画面で使う) */
  readonly baseMessages: string[];
  readonly errorCode?: string;
  readonly details?: ApiErrorDetails;
  readonly problem?: ApiProblem;
  readonly fieldErrors: ApiFieldProblem[];
  readonly requestId?: string;
  readonly retryable: boolean;
  /** 応答に理由がなく、代用の文（「API エラー (状態コード)」）にしたか。文の一致では判定しない。 */
  readonly isFallbackMessage: boolean;

  constructor(
    status: number,
    messages: string[],
    errorCode?: string,
    details?: ApiErrorDetails,
    problem?: ApiProblem,
    requestId?: string,
  ) {
    const isFallbackMessage = messages.length === 0;
    const baseMessages = isFallbackMessage ? [`API エラー (${status})`] : messages;
    const displayMessages = errorMessagesWithRequestId(
      status,
      baseMessages,
      problem?.request_id || requestId,
      problem?.code ?? errorCode,
    );
    super(displayMessages[0] ?? `API エラー (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.messages = displayMessages;
    this.baseMessages = baseMessages;
    this.isFallbackMessage = isFallbackMessage;
    this.errorCode = problem?.code ?? errorCode;
    this.details = details;
    this.problem = problem;
    this.fieldErrors = problem?.field_errors ?? [];
    this.requestId = problem?.request_id || requestId;
    this.retryable = problem?.retryable ?? false;
  }

  /** 失敗の面の要約（request ID を重ねない元の文）と「詳細」（共通の `ApiErrorBanner`。#900 / #906）。 */
  toApiErrorPresentation(labels?: ApiErrorDetailLabels): ApiErrorPresentation {
    return httpApiErrorPresentation(
      {
        status: this.status,
        // 理由の無い応答の代用の文は要約にしない（要約は画面の既定の文、状態コードは「詳細」にだけ出る。#6223）。
        messages: this.isFallbackMessage ? [] : this.baseMessages,
        errorCode: this.errorCode,
        requestId: this.requestId,
        fieldErrors: this.fieldErrors,
      },
      labels,
    );
  }
}


/** 新旧 envelope の共存期間中、妥当な problem だけを採用する。 */
export function decodeApiProblem(value: unknown): ApiProblem | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Partial<ApiProblem>;
  if (
    typeof candidate.type !== "string" ||
    typeof candidate.title !== "string" ||
    typeof candidate.status !== "number" ||
    typeof candidate.detail !== "string" ||
    typeof candidate.code !== "string"
  ) {
    return undefined;
  }
  const fieldErrors = Array.isArray(candidate.field_errors)
    ? candidate.field_errors.filter(isApiFieldProblem)
    : [];
  return {
    type: candidate.type,
    title: candidate.title,
    status: candidate.status,
    detail: candidate.detail,
    code: candidate.code,
    request_id:
      typeof candidate.request_id === "string" ? candidate.request_id : "",
    retryable: candidate.retryable === true,
    field_errors: fieldErrors,
  };
}


function isApiFieldProblem(value: unknown): value is ApiFieldProblem {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ApiFieldProblem>;
  return (
    typeof candidate.pointer === "string" &&
    candidate.pointer.startsWith("/") &&
    typeof candidate.code === "string" &&
    typeof candidate.message === "string"
  );
}


function errorMessagesWithRequestId(
  status: number,
  messages: string[],
  requestId?: string | null,
  errorCode?: string,
): string[] {
  if (
    !requestId ||
    !(
      status === 401 ||
      status === 403 ||
      status === 429 ||
      status >= 500 ||
      errorCode === "SECURITY_SCHEMA_MIGRATION_REQUIRED"
    )
  ) {
    return messages;
  }
  const [first, ...rest] = messages;
  return [
    t("common.errorWithRequestId", {
      message: first || t("security.common.saveError"),
      requestId,
    }),
    ...rest,
  ];
}
