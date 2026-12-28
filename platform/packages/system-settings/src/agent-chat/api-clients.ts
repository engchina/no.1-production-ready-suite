import type { ChatSharingApi } from "../chat-sharing/types";
import type { QuestionTemplatesApi } from "../question-templates/types";
import { request, requestBlob } from "./api";

const body = (method: string, value?: unknown): RequestInit => ({
  method,
  body: value === undefined ? undefined : JSON.stringify(value),
});

/** 質問テンプレート（3 製品で共有。#7273）。 */
export const questionTemplatesApi: QuestionTemplatesApi = {
  get: request,
  create: (path, value) => request(path, body("POST", value)),
  update: (path, value) => request(path, body("PATCH", value)),
  remove: (path, version) => request<unknown>(path, { method: "DELETE", headers: { "If-Match": `"${version}"` } }),
  download: requestBlob,
};

/** 会話の共有（D-7303）。 */
export const chatSharingApi: ChatSharingApi = {
  source: "agent-chat",
  get: request,
  post: (path, value) => request(path, body("POST", value)),
  remove: (path) => request<unknown>(path, { method: "DELETE" }),
};
