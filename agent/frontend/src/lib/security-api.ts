/**
 * 認証・ユーザー管理・ロール管理・権限管理の API（#215。RAG #214 と同じ形）。
 *
 * 3 製品で同じ API は platform の `createSecurityApis` が持つ（#7779）。ここに置くのは Agent 固有の
 * `/api/security/access-targets/{kind}`・`PUT /api/security/roles/{id}/access` だけ。
 * 通信（Cookie セッション・CSRF・401 / 403 の通知・エラー形式）は `request`（lib/api.ts）が持つ。
 */

import { apiErrorMessage } from "@production-ready/ui";
import {
  createSecurityApis,
  jsonRequest,
  rolePermissionTargetSearchParams,
  type DescribeApiError,
  type RolePermissionTargetQuery,
} from "@production-ready/system-settings";

import {
  ApiError,
  request,
  requestBlob,
  type AccessTargetPage,
  type AgentAccessTarget,
  type CurrentUser,
  type RoleAccessUpdate,
  type SecurityRole,
} from "./api";

const shared = createSecurityApis<CurrentUser, SecurityRole>({ request, requestBlob, roleLists: ["agent_ids"] });

export const { myApiKeysApi, apiKeysAdminApi, auditLogApi, recordPageView } = shared;

export const securityApi = {
  ...shared.securityApi,
  /** 権限管理で選べるエージェントの候補（サーバー側の検索とページング。#608）。 */
  agentTargets: (query: RolePermissionTargetQuery, options: { signal?: AbortSignal } = {}) =>
    request<AccessTargetPage<AgentAccessTarget>>(
      `/api/security/access-targets/agents?${rolePermissionTargetSearchParams(query).toString()}`,
      { signal: options.signal },
    ),
  /** ロールの Agent 権限と対象範囲（エージェント）だけを置き換える。 */
  updateRoleAccess: (update: RoleAccessUpdate) =>
    request<SecurityRole>(
      `/api/security/roles/${encodeURIComponent(update.role_id)}/access`,
      jsonRequest("PUT", {
        version: update.version,
        permissions: update.permissions,
        agent_ids: update.agent_ids,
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
