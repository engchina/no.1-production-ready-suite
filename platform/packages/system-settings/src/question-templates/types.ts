/**
 * 質問テンプレートの API 契約（backend は `pr_system_settings.question_templates`。3 製品で共有。#7273）。
 * 通信（認証 cookie・CSRF・エラー形式）は製品の API client が持ち、この型を満たす `api` を部品へ渡す。
 */
import { deleteRequest, jsonRequest, type ApiRequest } from "../api-request";
import { QUESTION_TEMPLATE_MESSAGES as m } from "./messages";

export const QUESTION_TEMPLATE_PRODUCTS = ["agent", "rag", "nl2sql"] as const;
export type QuestionTemplateProduct = (typeof QUESTION_TEMPLATE_PRODUCTS)[number];
export type QuestionTemplateKind = "shared" | "personal";
export type QuestionTemplateFormat = "docx" | "csv";

export const QUESTION_TEMPLATE_PRODUCT_LABELS: Record<QuestionTemplateProduct, string> = {
  agent: "Agent",
  rag: "RAG",
  nl2sql: "NL2SQL",
};
export const QUESTION_TEMPLATE_KIND_LABELS: Record<QuestionTemplateKind, string> = {
  shared: m.kindShared,
  personal: m.kindPersonal,
};
/** backend（`question_templates/records.py`）と同じ上限。 */
export const QUESTION_TEMPLATE_LIMITS = { name: 100, description: 300, body: 4000 } as const;

export interface QuestionTemplateContent {
  name: string;
  description: string;
  body: string;
  products: QuestionTemplateProduct[];
}

export interface QuestionTemplate extends QuestionTemplateContent {
  template_id: string;
  kind: QuestionTemplateKind;
  /** 個人のテンプレートの持ち主。システム管理者にだけ返る。 */
  owner_name: string | null;
  can_edit: boolean;
  can_delete: boolean;
  version: number;
  updated_at: string | null;
}

export interface QuestionTemplatePageData {
  items: QuestionTemplate[];
  total: number;
  /** 共通のテンプレートを作れるか。 */
  can_manage_shared: boolean;
  /** 他の利用者の個人のテンプレートも入っているか（システム管理者）。 */
  includes_others: boolean;
}

export interface QuestionTemplatesApi {
  /** `path` は base の無い API の path（query つき）。 */
  get: <T>(path: string, options: { signal?: AbortSignal }) => Promise<T>;
  create: <T>(path: string, body: unknown) => Promise<T>;
  update: <T>(path: string, body: unknown) => Promise<T>;
  /** `version` は `If-Match` で送る。 */
  remove: (path: string, version: number) => Promise<unknown>;
  download: (path: string) => Promise<Blob>;
}

/** 製品の通信の関数から、質問テンプレートの API を作る。 */
export function createQuestionTemplatesApi(
  request: ApiRequest,
  requestBlob: (path: string) => Promise<Blob>,
): QuestionTemplatesApi {
  return {
    get: request,
    create: (path, body) => request(path, jsonRequest("POST", body)),
    update: (path, body) => request(path, jsonRequest("PATCH", body)),
    remove: (path, version) => request(path, deleteRequest(version)),
    download: requestBlob,
  };
}

export const QUESTION_TEMPLATE_QUERY_KEY = ["platform", "question-templates"] as const;

/** 条件を付けた API の path（空の条件は付けない）。 */
export function questionTemplatePath(
  path = "",
  params: Readonly<Record<string, string | number | boolean | undefined>> = {}
): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(name, String(value));
  }
  return `/api/question-templates${path}${query.size ? `?${query}` : ""}`;
}

export const questionTemplateItemPath = (id: string) => questionTemplatePath(`/${encodeURIComponent(id)}`);
