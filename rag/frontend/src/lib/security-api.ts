/**
 * 認証・ユーザー管理・ロール管理・権限管理の API（#214）。
 *
 * 3 製品で同じ API は platform の `createSecurityApis` が持つ（#7779）。ここに置くのは RAG 固有の
 * `/api/security/access-targets/{kind}`・`PUT /api/security/roles/{id}/access` だけ。
 * 通信（Cookie セッション・CSRF・401 / 403 の通知・エラー形式）は `request`（lib/api.ts）が持つ。
 */

import { apiErrorMessage } from "@production-ready/ui";
import {
  createAnswerStyleApi,
  createSecurityApis,
  jsonRequest,
  rolePermissionTargetSearchParams,
  type DescribeApiError,
  type RolePermissionTargetQuery,
} from "@production-ready/system-settings";

import {
  ApiError,
  request,
  requestFile,
  type AccessTargetKind,
  type AccessTargetPage,
  type CurrentUser,
  type RoleAccessUpdate,
  type SecurityRole,
} from "./api";

const shared = createSecurityApis<CurrentUser, SecurityRole>({
  request,
  // 保存する名前は画面が決めるので、応答の名前は使わない。
  requestBlob: (path) => requestFile(path, "").then((file) => file.blob),
  roleLists: ["search_answer_profile_ids", "knowledge_base_ids"],
});

export const { myApiKeysApi, apiKeysAdminApi, auditLogApi, questionTemplatesApi, recordPageView } = shared;

/** 本人の回答の書き方（RAG だけ。#7304）。 */
export const answerStyleApi = createAnswerStyleApi(request);

export const securityApi = {
  ...shared.securityApi,
  /** 権限管理で選べる検索・回答プロファイル / KB の候補（サーバー側の検索とページング。#608）。 */
  accessTargets: (kind: AccessTargetKind, query: RolePermissionTargetQuery, options: { signal?: AbortSignal } = {}) =>
    request<AccessTargetPage>(
      `/api/security/access-targets/${kind}?${rolePermissionTargetSearchParams(query).toString()}`,
      { signal: options.signal },
    ),
  /** ロールの RAG 権限と対象範囲（検索・回答プロファイル・KB）だけを置き換える。 */
  updateRoleAccess: (update: RoleAccessUpdate) =>
    request<SecurityRole>(
      `/api/security/roles/${encodeURIComponent(update.role_id)}/access`,
      jsonRequest("PUT", {
        version: update.version,
        permissions: update.permissions,
        search_answer_profile_ids: update.search_answer_profile_ids,
        knowledge_base_ids: update.knowledge_base_ids,
      }),
    ).then(shared.normalizeRole),
};

/** 共通のユーザー管理・ロール管理画面へ、入力項目のエラーとエラーコードを渡す。 */
export const describeSecurityApiError: DescribeApiError = (error) => {
  if (error instanceof ApiError) {
    return {
      message: error.message,
      code: error.errorCode,
      fieldErrors: error.fieldErrors.map(({ pointer, message }) => ({ pointer, message })),
    };
  }
  // timeout・通信断は利用者向けの文、組み込みの例外（英語の文）は共通画面の既定の文にする（#906）。
  const message = apiErrorMessage(error, "");
  return message ? { message } : undefined;
};
