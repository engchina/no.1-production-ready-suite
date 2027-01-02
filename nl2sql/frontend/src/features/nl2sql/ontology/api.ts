import type {
  OntologyBuildJob,
  OntologyContextSearchResult,
  OntologyGraph,
  OntologyMarkdownDraftPatch,
  OntologyMarkdownState,
  OntologyProposal,
  OntologyProposalReviewData,
  OntologyPublishJob,
  OntologyRevision,
  OntologySourceDocument,
} from "@production-ready/system-settings/sql-screens/ontology/types";
import {
  apiErrorDetail,
  DEFAULT_API_ERROR_DETAIL_LABELS,
  httpApiErrorPresentation,
  type ApiErrorDetailLabels,
  type ApiErrorPresentable,
  type ApiErrorPresentation,
} from "@production-ready/ui";

import { apiFetch } from "../../../lib/api.ts";
import { readSuccessEnvelope } from "@production-ready/system-settings/sql-screens/lib/api";
import { API_TIMEOUT_MS } from "@production-ready/system-settings/sql-screens/lib/requestPolicy";

interface ApiEnvelope<T> {
  data?: T;
  error?: string;
  detail?: unknown;
}

interface RequestOptions {
  signal?: AbortSignal;
  idempotencyKey?: string;
  ifMatch?: string;
}

/** 失敗の応答の、画面の「詳細」に出す値（problem の code・request ID）。 */
export interface ApiErrorMeta {
  errorCode?: string;
  requestId?: string;
}

// HTTP status を保持するエラー(ポーリング側で 404 = job 消失を判別するため)
export class ApiError extends Error implements ApiErrorPresentable {
  readonly status: number;
  readonly errorCode?: string;
  readonly requestId?: string;

  constructor(message: string, status: number, meta: ApiErrorMeta = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errorCode = meta.errorCode;
    this.requestId = meta.requestId;
  }

  /**
   * 失敗の面の要約（backend の利用者向けの文）と「詳細」（HTTP ステータス・エラーコード・request ID）。共通の `ApiErrorBanner` が使う（messaging.md §10.3）。
   */
  toApiErrorPresentation(labels?: ApiErrorDetailLabels): ApiErrorPresentation {
    const resolved = labels ?? DEFAULT_API_ERROR_DETAIL_LABELS;
    const base = httpApiErrorPresentation(
      { status: this.status, messages: [this.message], errorCode: this.errorCode },
      resolved
    );
    return {
      summary: base.summary,
      details: [
        ...base.details,
        ...apiErrorDetail(resolved.requestId, this.requestId),
      ],
    };
  }
}

function errorMeta(payload: ApiEnvelope<unknown>): ApiErrorMeta {
  const record = payload as Record<string, unknown>;
  const problem = isRecord(record.problem) ? record.problem : {};
  const code = typeof problem.code === "string" ? problem.code : record.error_code;
  const requestId = problem.request_id;
  return {
    errorCode: typeof code === "string" && code ? code : undefined,
    requestId: typeof requestId === "string" && requestId ? requestId : undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function payloadMessage(payload: ApiEnvelope<unknown>, status: number): string {
  // 共通例外ハンドラは ApiResponse { error_messages: [...] } 形式で返す
  const errorMessages = (payload as { error_messages?: unknown }).error_messages;
  if (Array.isArray(errorMessages) && errorMessages.length > 0) {
    return errorMessages.map(String).join(" ");
  }
  if (payload.error) return payload.error;
  if (typeof payload.detail === "string") return payload.detail;
  if (isRecord(payload.detail)) {
    const message = payload.detail.message_ja ?? payload.detail.message ?? payload.detail.error;
    if (typeof message === "string") return message;
  }
  return `オントロジーの操作を処理できませんでした（HTTP ${status}）。`;
}

async function request<T>(
  path: string,
  method: "DELETE" | "GET" | "POST" | "PATCH",
  body?: unknown,
  options: RequestOptions = {}
): Promise<T> {
  const idempotencyKey =
    method === "POST"
      ? options.idempotencyKey ?? createIdempotencyKey(path, body)
      : undefined;
  const response = await apiFetch(path, {
    method,
    signal: options.signal,
    headers: {
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      ...(options.ifMatch ? { "If-Match": `"${options.ifMatch}"` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload: ApiEnvelope<T> = {};
  // 成功の応答の読めない本文は、空の成功にせず失敗にする（#7961）。
  if (response.ok) payload = ((await readSuccessEnvelope(response)) as ApiEnvelope<T> | null) ?? {};
  else {
    try {
      payload = (await response.json()) as ApiEnvelope<T>;
    } catch {
      // 理由の無い失敗として、状態コードの文で知らせる。
    }
  }
  if (!response.ok) {
    const message = payloadMessage(payload, response.status);
    throw new ApiError(message, response.status, errorMeta(payload));
  }
  if (payload.data !== undefined) return payload.data;
  return payload as T;
}

function createIdempotencyKey(path: string, body: unknown): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const bodyHint = isRecord(body)
    ? Object.keys(body)
        .sort()
        .join(".")
    : "empty";
  return `nl2sql:${path}:${bodyHint}:${random}`;
}

// --- AI オントロジー構築 ---

// 大きな資料アップロードでは受付にも時間がかかるため、長時間 job と同じ猶予を使う。
const ONTOLOGY_BUILD_START_TIMEOUT_MS = API_TIMEOUT_MS.longRunningJob;

export interface OntologyBuildStartInput {
  businessText: string;
  qaFile?: File | null;
  runSchemaNaming: boolean;
  runQaExtraction: boolean;
  runTextExtraction: boolean;
}

export async function startOntologyBuild(
  profileId: string,
  input: OntologyBuildStartInput
): Promise<OntologyBuildJob> {
  const form = new FormData();
  form.set("business_text", input.businessText);
  form.set("run_schema_naming", String(input.runSchemaNaming));
  form.set("run_qa_extraction", String(input.runQaExtraction));
  form.set("run_text_extraction", String(input.runTextExtraction));
  if (input.qaFile) form.set("qa_file", input.qaFile, input.qaFile.name);
  const idempotencyKey = createIdempotencyKey(
    `/api/nl2sql/profiles/${profileId}/ontology-build`,
    { businessText: input.businessText, qaFilename: input.qaFile?.name }
  );
  const response = await apiFetch(
    `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/ontology-build`,
    {
      method: "POST",
      headers: { Accept: "application/json", "Idempotency-Key": idempotencyKey },
      body: form,
      signal: AbortSignal.timeout(ONTOLOGY_BUILD_START_TIMEOUT_MS),
    }
  );
  let payload: ApiEnvelope<{ job: OntologyBuildJob }>;
  try {
    payload = (await response.json()) as ApiEnvelope<{ job: OntologyBuildJob }>;
  } catch {
    payload = {};
  }
  if (!response.ok || !payload.data) {
    throw new ApiError(payloadMessage(payload, response.status), response.status);
  }
  return payload.data.job;
}

export function getOntologyBuildJob(
  jobId: string,
  options?: RequestOptions
): Promise<OntologyBuildJob> {
  return request<{ job: OntologyBuildJob }>(
    `/api/nl2sql/ontology-build/${encodeURIComponent(jobId)}`,
    "GET",
    undefined,
    options
  ).then((data) => data.job);
}

export function listOntologyBuildJobs(
  profileId: string,
  limit = 5,
  options?: RequestOptions
): Promise<OntologyBuildJob[]> {
  return request<{ jobs: OntologyBuildJob[] }>(
    `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/ontology-build-jobs?limit=${limit}`,
    "GET",
    undefined,
    options
  ).then((data) => data.jobs ?? []);
}

export function listOntologySourceDocuments(
  profileId: string,
  limit = 20,
  options?: RequestOptions
): Promise<OntologySourceDocument[]> {
  return request<{ source_documents: OntologySourceDocument[] }>(
    `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/ontology-source-documents?limit=${limit}`,
    "GET",
    undefined,
    options
  ).then((data) => data.source_documents ?? []);
}

export function deleteOntologySourceDocument(
  profileId: string,
  sourceDocumentId: string,
  options?: RequestOptions
): Promise<{ source_document_id: string; deleted: boolean }> {
  return request<{ source_document_id: string; deleted: boolean }>(
    `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/ontology-source-documents/${encodeURIComponent(sourceDocumentId)}`,
    "DELETE",
    undefined,
    options
  );
}

export function cancelOntologyBuildJob(
  jobId: string,
  options?: RequestOptions
): Promise<OntologyBuildJob> {
  return request<{ job: OntologyBuildJob }>(
    `/api/nl2sql/ontology-build/${encodeURIComponent(jobId)}/cancel`,
    "POST",
    undefined,
    options
  ).then((data) => data.job);
}

export function retryOntologyBuildJob(
  jobId: string,
  options?: RequestOptions
): Promise<OntologyBuildJob> {
  return request<{ job: OntologyBuildJob }>(
    `/api/nl2sql/ontology-build/${encodeURIComponent(jobId)}/retry`,
    "POST",
    undefined,
    options
  ).then((data) => data.job);
}

export interface OntologyContextSearchParams {
  question: string;
  ontologyRevisionId: string;
  topK?: number;
  maxHops?: number;
}

/**
 * SQL 生成が実際に使うサーバ側 ontology-context 検索(語彙+埋め込み)。
 * 接地確認のサーバ検索 tier から呼ぶ(公開済み revision が前提)。
 */
export function searchOntologyContext(
  profileId: string,
  params: OntologyContextSearchParams,
  options?: RequestOptions
): Promise<OntologyContextSearchResult> {
  return request<OntologyContextSearchResult>(
    `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/ontology-context/search`,
    "POST",
    {
      question: params.question,
      ontology_revision_id: params.ontologyRevisionId,
      top_k: params.topK ?? 8,
      max_hops: params.maxHops ?? 2,
    },
    options
  );
}

export function getOntologyMarkdownState(
  profileId: string,
  options?: RequestOptions
): Promise<OntologyMarkdownState> {
  return request<OntologyMarkdownState>(
    `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/semantic-layer`,
    "GET",
    undefined,
    options
  );
}

export function saveOntologyMarkdownDraft(
  profileId: string,
  patch: OntologyMarkdownDraftPatch,
  options?: RequestOptions
): Promise<OntologyMarkdownState> {
  return request<OntologyMarkdownState>(
    `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/semantic-layer/draft`,
    "PATCH",
    patch,
    options
  );
}

export function listProfileOntologyProposals(
  profileId: string,
  options?: RequestOptions
): Promise<OntologyProposal[]> {
  return request<{ proposals: OntologyProposal[] }>(
    `/api/nl2sql/profiles/${encodeURIComponent(profileId)}/ontology-proposals`,
    "GET",
    undefined,
    options
  ).then((data) => data.proposals ?? []);
}

export function acceptOntologyProposal(
  proposalId: string,
  options?: RequestOptions
): Promise<OntologyProposalReviewData> {
  return request(
    `/api/nl2sql/ontology/proposals/${encodeURIComponent(proposalId)}/accept`,
    "POST",
    undefined,
    options
  );
}

export function rejectOntologyProposal(
  proposalId: string,
  options?: RequestOptions
): Promise<OntologyProposalReviewData> {
  return request(
    `/api/nl2sql/ontology/proposals/${encodeURIComponent(proposalId)}/reject`,
    "POST",
    undefined,
    options
  );
}

export interface OntologyProposalBatchReviewData {
  proposals: OntologyProposal[];
  draft: OntologyProposalReviewData["draft"];
}

export function acceptOntologyProposalsBatch(
  proposalIds: string[],
  options?: RequestOptions
): Promise<OntologyProposalBatchReviewData> {
  return request(
    "/api/nl2sql/ontology/proposals/batch-accept",
    "POST",
    { proposal_ids: proposalIds },
    options
  );
}

export function listOntologyRevisions(
  options?: RequestOptions
): Promise<{ revisions: OntologyRevision[]; active_revision_id: string }> {
  return request("/api/nl2sql/ontology/revisions", "GET", undefined, options);
}

export function createOntologyRevisionDraft(
  revisionId: string,
  baseEtag: string,
  nodeUpserts: OntologyGraph["nodes"],
  options?: RequestOptions
): Promise<OntologyGraph> {
  return request(
    `/api/nl2sql/ontology/revisions/${encodeURIComponent(revisionId)}/drafts`,
    "POST",
    {
      base_etag: baseEtag,
      note: "業務モデル画面で意味定義を編集",
      node_upserts: nodeUpserts,
      edge_upserts: [],
      remove_node_ids: [],
      remove_edge_ids: [],
    },
    options
  );
}

export function publishOntologyRevision(
  revisionId: string,
  etag: string,
  profileId = "",
  options?: RequestOptions
): Promise<OntologyPublishJob> {
  return request<{ job: OntologyPublishJob }>(
    `/api/nl2sql/ontology/revisions/${encodeURIComponent(revisionId)}/publish`,
    "POST",
    { etag, profile_id: profileId },
    { ...options, ifMatch: etag }
  ).then((data) => data.job);
}

export function getOntologyPublishJob(
  jobId: string,
  options?: RequestOptions
): Promise<OntologyPublishJob> {
  return request<{ job: OntologyPublishJob }>(
    `/api/nl2sql/ontology-publish/${encodeURIComponent(jobId)}`,
    "GET",
    undefined,
    options
  ).then((data) => data.job);
}
