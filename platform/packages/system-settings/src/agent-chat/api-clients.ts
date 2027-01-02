import type { ChatSharingApi } from "../chat-sharing/types";
import { createQuestionTemplatesApi } from "../question-templates/types";
import { request, requestBlob } from "./api";

const body = (method: string, value?: unknown): RequestInit => ({
  method,
  body: value === undefined ? undefined : JSON.stringify(value),
});

/** 質問テンプレート（3 製品で共有。#7273）。 */
export const questionTemplatesApi = createQuestionTemplatesApi(request, requestBlob);

/** 会話の共有（D-7303）。 */
export const chatSharingApi: ChatSharingApi = {
  get: request,
  post: (path, value) => request(path, body("POST", value)),
  remove: (path) => request<unknown>(path, { method: "DELETE" }),
};
