import { normalizeExpression } from "./scope-expression";
import { formatDbObjectPart } from "@/features/nl2sql/dbObjectIdentity";
import { apiGet, apiGetBlob, apiPatch, apiPost, apiPut, request, type ApiRequestOptions } from "@/lib/api";
import {
  createSecurityApis,
  rolePermissionTargetSearchParams,
  type RolePermissionTargetQuery,
} from "@production-ready/system-settings";

import type {
  CurrentUser,
  ScopeProfile,
  ScopeRelationCatalog,
  DeepSecDataEntitlementApplyResult,
  DeepSecDataEntitlementPreview,
  DeepSecPlan,
  DeepSecRoleEntitlements,
  DeepSecStep,
  DeepSecStatus,
  DeepSecTargetObject,
  DeepSecTargetObjectDetail,
  DeepSecTargetObjectPage,
  DeepSecVerification,
  ProfileAccessProfilePage,
  SecurityRole,
} from "./types";

/** 権限管理画面が送る、ロールの権限と業務プロファイル利用権限（#206）。 */
export type RolePermissionsDraft = Pick<
  SecurityRole,
  "role_id" | "version" | "permissions" | "allowed_profile_ids"
>;

function dataEntitlementPayload(role: Pick<DeepSecRoleEntitlements, "data_entitlements">) {
  return role.data_entitlements.map(
    ({
      entitlement_id,
      resource_code,
      scope_code,
      capability,
      target_owner,
      target_object,
      target_type,
      column_names,
      scope_mode,
      scope_column,
      scope_filters,
      scope_expression,
      scope_expression_version,
    }) => ({
      ...(entitlement_id ? { entitlement_id } : {}),
      resource_code,
      scope_code,
      capability,
      target_owner,
      target_object,
      target_type,
      column_names,
      scope_mode,
      scope_column,
      scope_filters: scope_filters ?? [],
      ...(scope_expression ? { scope_expression: normalizeExpression(scope_expression) } : {}),
      ...(scope_expression_version ? { scope_expression_version } : {}),
    })
  );
}

export interface DeepSecTargetObjectsQuery extends ApiRequestOptions {
  q?: string;
  ownerPrefix?: string;
  cursor?: string | null;
  limit?: number;
}

const shared = createSecurityApis<CurrentUser, SecurityRole>({
  request,
  requestBlob: apiGetBlob,
  roleLists: ["allowed_profile_ids", "data_entitlements"],
});

export const { myApiKeysApi, apiKeysAdminApi, auditLogApi, questionTemplatesApi, recordPageView } = shared;

/** 3 製品で同じ API は platform の `createSecurityApis` が持つ（#7779）。ここに書くのは NL2SQL 固有の API だけ。 */
export const securityApi = {
  ...shared.securityApi,
  deepSecScopeProfiles: () => apiGet<ScopeProfile[]>("/api/security/deepsec/scope-profiles"),
  deepSecRelations: (profileId: string, owner: string, objectName: string) => apiGet<ScopeRelationCatalog>(
    "/api/security/deepsec/relations?" + new URLSearchParams({ profile_id: profileId, owner, object_name: objectName })),
  updateRolePermissions: (role: RolePermissionsDraft) =>
    apiPut<SecurityRole>(`/api/security/roles/${role.role_id}/permissions`, {
      version: role.version,
      permissions: role.permissions,
      allowed_profile_ids: role.allowed_profile_ids,
    }),
  /** 権限管理で選べる業務プロファイルの候補（サーバー側の検索とページング。#608）。 */
  profileAccessProfiles: (query: RolePermissionTargetQuery, options: ApiRequestOptions = {}) =>
    apiGet<ProfileAccessProfilePage>(
      `/api/security/profile-access/profiles?${rolePermissionTargetSearchParams(query).toString()}`,
      options,
    ),
  deepSecStatus: (options: ApiRequestOptions = {}) =>
    apiGet<DeepSecStatus>("/api/security/deepsec/status", options),
  deepSecPlan: (options: ApiRequestOptions = {}) =>
    apiGet<DeepSecPlan>("/api/security/deepsec/plan", options),
  deepSecDataEntitlements: (options: ApiRequestOptions = {}) =>
    apiGet<DeepSecRoleEntitlements[]>("/api/security/deepsec/data-entitlements", options),
  deepSecTargetObjects: ({
    q = "",
    ownerPrefix = "",
    cursor = null,
    limit = 50,
    ...options
  }: DeepSecTargetObjectsQuery = {}) => {
    const params = new URLSearchParams({
      limit: String(limit),
    });
    if (q.trim()) params.set("q", q.trim());
    if (ownerPrefix.trim()) params.set("owner_prefix", ownerPrefix.trim());
    if (cursor) params.set("cursor", cursor);
    return apiGet<DeepSecTargetObjectPage>(
      `/api/security/deepsec/target-objects?${params.toString()}`,
      options
    );
  },
  deepSecTargetObjectDetail: (object: DeepSecTargetObject, options: ApiRequestOptions = {}) => {
    const params = new URLSearchParams({ object_type: object.object_type });
    return apiGet<DeepSecTargetObjectDetail>(
      // backend は path を canonical token として解釈する。カタログ値 `Mixed_Case` をそのまま送ると
      // 大文字の MIXED_CASE と解釈されるため、引用が必要な部分だけ "..." にして送る。
      `/api/security/deepsec/target-objects/${encodeURIComponent(
        formatDbObjectPart(object.owner)
      )}/${encodeURIComponent(formatDbObjectPart(object.name))}?${params.toString()}`,
      options
    );
  },
  updateDeepSecDataEntitlements: (role: DeepSecRoleEntitlements) =>
    apiPatch<DeepSecRoleEntitlements>(
      `/api/security/deepsec/data-entitlements/${role.role_id}`,
      {
        version: role.version,
        data_entitlements: dataEntitlementPayload(role),
      }
    ),
  previewDeepSecDataEntitlements: (
    role: Pick<DeepSecRoleEntitlements, "role_id" | "version" | "data_entitlements">
  ) =>
    apiPost<DeepSecDataEntitlementPreview>(
      `/api/security/deepsec/data-entitlements/${role.role_id}/preview`,
      {
        version: role.version,
        data_entitlements: dataEntitlementPayload(role),
      }
    ),
  applyDeepSecDataEntitlements: (
    role: Pick<DeepSecRoleEntitlements, "role_id" | "version" | "data_entitlements">,
    confirmation: string
  ) =>
    apiPost<DeepSecDataEntitlementApplyResult>(
      `/api/security/deepsec/data-entitlements/${role.role_id}/apply`,
      {
        version: role.version,
        confirmation,
        data_entitlements: dataEntitlementPayload(role),
      }
    ),
  updateDeepSecConfig: (dataUserPassword: string) =>
    apiPatch<DeepSecStatus>("/api/security/deepsec/config", {
      data_user_password: dataUserPassword,
    }),
  syncDeepSecConfigPassword: () =>
    apiPost<DeepSecStatus>("/api/security/deepsec/config/sync-password"),
  applyDeepSecStep: (version: string, step: DeepSecStep, confirmation: string) =>
    apiPost<{ version: string; step_no: number; status: string }>(
      `/api/security/deepsec/plan/${version}/steps/${step.step_no}/apply`,
      {
        checksum: step.checksum,
        confirmation,
      }
    ),
  resetDeepSecPlan: (version: string, confirmation: string) =>
    apiPost<{ version: string; status: string; step_numbers: number[] }>(
      `/api/security/deepsec/plan/${version}/reset`,
      { confirmation }
    ),
  verifyDeepSec: () => apiPost<DeepSecVerification>("/api/security/deepsec/verify"),
};
