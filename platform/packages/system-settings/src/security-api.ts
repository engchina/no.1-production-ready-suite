import { deleteRequest, jsonRequest, type ApiRequest } from "./api-request";
import type { ApiKeyCreated, ApiKeyCreateRequest, ApiKeysAdminApi, ApiKeysList, MyApiKeysApi, MyApiKeysList } from "./api-keys/types";
import type { AuditLogApi } from "./audit-log/types";
import type { AuthApi, BaseCurrentUser } from "./auth/types";
import type { PermissionDefinition, PermissionRole } from "./permissions/types";
import { createQuestionTemplatesApi } from "./question-templates/types";
import type {
  IssuedUserPassword,
  RequestOptions,
  RoleDraft,
  RoleManagementApi,
  SecurityUser,
  UserDraft,
  UserImportPreview,
  UserImportResult,
  UserImportSettings,
  UserManagementApi,
  UserWithTemporaryPassword,
} from "./users-roles/types";

export interface SecurityApiClient<R extends PermissionRole> {
  request: ApiRequest;
  /** ファイルの応答（監査ログの CSV・質問テンプレートの書き出し）。 */
  requestBlob: (path: string) => Promise<Blob>;
  /** 製品がロールに足した、対象の ID などの配列の項目。 */
  roleLists: readonly (keyof R)[];
}

/**
 * 認証・ユーザー・ロール・API キー・監査ログ・質問テンプレートの API（backend は 3 製品で同じ共通の router。#7779）。
 * 製品には、権限管理の対象の候補・権限の保存と、自分の通信の関数を渡す行だけを置く。
 */
export function createSecurityApis<U extends BaseCurrentUser, R extends PermissionRole>({
  request,
  requestBlob,
  roleLists,
}: SecurityApiClient<R>) {
  const usersPath = "/api/security/users";
  const rolesPath = "/api/security/roles";
  const userPath = (userUuid: string) => `${usersPath}/${encodeURIComponent(userUuid)}`;
  const rolePath = (roleId: string) => `${rolesPath}/${encodeURIComponent(roleId)}`;

  /** 古い応答や部分応答でも一覧・件数の表示が崩れないよう、配列の項目を補う。 */
  const normalizeRole = (role: R): R => ({
    ...role,
    ...Object.fromEntries((["permissions", ...roleLists] as const).map((key) => [key, role[key] ?? []])),
  });

  const securityApi = {
    me: ({ signal }: RequestOptions = {}) => request<U>("/api/auth/me", { signal }),
    login: (loginUserId: string, password: string) =>
      request<U>("/api/auth/login", jsonRequest("POST", { login_user_id: loginUserId, password })),
    logout: () => request<{ logged_out: boolean }>("/api/auth/logout", jsonRequest("POST")),
    changePassword: (currentPassword: string, newPassword: string) =>
      request<{ changed: boolean }>(
        "/api/auth/password/change",
        jsonRequest("POST", { current_password: currentPassword, new_password: newPassword }),
      ),

    users: ({ signal }: RequestOptions = {}) => request<SecurityUser[]>(usersPath, { signal }),
    createUser: (draft: UserDraft) => request<UserWithTemporaryPassword>(usersPath, jsonRequest("POST", draft)),
    updateUser: (user: SecurityUser) =>
      request<SecurityUser>(
        userPath(user.user_uuid),
        jsonRequest("PATCH", {
          version: user.version,
          display_name: user.display_name,
          status: user.status,
          role_ids: user.role_ids,
        }),
      ),
    deleteUser: (user: SecurityUser) => request<unknown>(userPath(user.user_uuid), deleteRequest(user.version)),
    resetPassword: (userUuid: string, temporaryPassword?: string) =>
      request<UserWithTemporaryPassword>(
        `${userPath(userUuid)}/reset-password`,
        jsonRequest("POST", { temporary_password: temporaryPassword || null }),
      ),
    unlockUser: (userUuid: string) => request<SecurityUser>(`${userPath(userUuid)}/unlock`, jsonRequest("POST")),
    setUserEnabled: (user: SecurityUser, enabled: boolean) =>
      request<SecurityUser>(
        `${userPath(user.user_uuid)}/${enabled ? "enable" : "disable"}`,
        jsonRequest("POST", { version: user.version }),
      ),
    /** CSV からの取り込みと一時パスワードの一括発行（#7233）。 */
    userImport: {
      settings: ({ signal }: RequestOptions = {}) => request<UserImportSettings>(`${usersPath}/import`, { signal }),
      preview: (form: FormData) =>
        request<UserImportPreview>(`${usersPath}/import/preview`, { method: "POST", body: form }),
      apply: (form: FormData) => request<UserImportResult>(`${usersPath}/import`, { method: "POST", body: form }),
      issuePasswords: (userUuids: string[]) =>
        request<{ issued: IssuedUserPassword[] }>(
          `${usersPath}/issue-passwords`,
          jsonRequest("POST", { user_uuids: userUuids }),
        ),
    },

    roles: (includeArchived = false, { signal }: RequestOptions = {}) =>
      request<R[]>(`${rolesPath}?include_archived=${String(includeArchived)}`, { signal }).then((rows) =>
        rows.map(normalizeRole),
      ),
    createRole: (draft: RoleDraft) => request<R>(rolesPath, jsonRequest("POST", draft)).then(normalizeRole),
    // 基本情報だけを送る。権限と対象は、製品の権限管理の保存で送る（#206）。
    updateRole: (role: R) =>
      request<R>(
        rolePath(role.role_id),
        jsonRequest("PATCH", {
          version: role.version,
          display_name: role.display_name,
          description: role.description,
        }),
      ).then(normalizeRole),
    archiveRole: (role: R) =>
      request<R>(`${rolePath(role.role_id)}/archive`, jsonRequest("POST", { version: role.version })).then(normalizeRole),
    restoreRole: (role: R) =>
      request<R>(`${rolePath(role.role_id)}/restore`, jsonRequest("POST", { version: role.version })).then(normalizeRole),
    deleteRole: (role: R) => request<unknown>(rolePath(role.role_id), deleteRequest(role.version)),
    permissions: ({ signal }: RequestOptions = {}) =>
      request<PermissionDefinition[]>("/api/security/permissions", { signal }),
  } satisfies AuthApi<U> & UserManagementApi<R> & RoleManagementApi<R> & Record<string, unknown>;

  const myKeysPath = "/api/account/api-keys";
  const allKeysPath = "/api/security/api-keys";
  const myApiKeysApi: MyApiKeysApi = {
    list: () => request<MyApiKeysList>(myKeysPath),
    create: (payload: ApiKeyCreateRequest) => request<ApiKeyCreated>(myKeysPath, jsonRequest("POST", payload)),
    revoke: (keyId) => request(`${myKeysPath}/${encodeURIComponent(keyId)}`, jsonRequest("DELETE")),
  };
  const apiKeysAdminApi: ApiKeysAdminApi = {
    list: () => request<ApiKeysList>(allKeysPath),
    revoke: (keyId) => request(`${allKeysPath}/${encodeURIComponent(keyId)}`, jsonRequest("DELETE")),
  };
  const auditLogApi: AuditLogApi = { list: request, get: request, exportCsv: requestBlob };

  return {
    securityApi,
    /** 権限の保存の応答にも使う。 */
    normalizeRole,
    myApiKeysApi,
    apiKeysAdminApi,
    auditLogApi,
    questionTemplatesApi: createQuestionTemplatesApi(request, requestBlob),
    /** 画面を開いた記録（ログインだけで送れる。#7231）。 */
    recordPageView: (permission: string) =>
      request<unknown>("/api/audit-logs/page-views", jsonRequest("POST", { permission })),
  };
}
