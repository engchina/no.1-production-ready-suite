export {
  agentCapabilities,
  CAPABILITY_PERMISSIONS,
  useCapabilities,
  type AgentCapabilities,
  type CapabilityPermission,
} from "@production-ready/system-settings/agent-chat";

/**
 * Agent の権限コード（backend `app/security/permissions.py` の `PERMISSION_CATALOG` と同じ。#215）。
 *
 * - メニュー権限（`menu.*`）は画面の表示を許可する。ナビ項目とルートの保護に使う。
 * - capability（`agent.*`）は Run などの実データの閲覧とページ内の操作を許可する（従来の 5 ロール
 *   viewer / operator / approver / auditor / admin に対応）。backend は `implies` を展開済みの
 *   `permissions` を返すため、frontend は一覧に含まれるか（SYSTEM_ADMIN は常に true）だけを見る。
 * システム設定・ユーザーとロールのコードは NL2SQL / RAG と同じ（3製品共通の画面）。
 */
export const MENU_PERMISSIONS = {
  chat: "menu.chat",
  agents: "menu.agents",
  skills: "menu.skills",
  runtimes: "menu.runtimes",
  questionTemplates: "menu.question_templates",
  runs: "menu.history",
  automations: "menu.automations",
  approvals: "menu.approvals",
  evaluation: "menu.evaluation",
  feedback: "menu.feedback",
  usage: "menu.usage",
  settingsSystemTables: "menu.settings_system_tables",
  settingsExternalMcp: "menu.settings_external_mcp",
  settingsOci: "menu.settings_oci",
  settingsUploadStorage: "menu.settings_upload_storage",
  settingsModel: "menu.settings_model",
  settingsDatabase: "menu.settings_database",
  settingsAppearance: "menu.settings_appearance",
  settingsAnswerNotice: "menu.settings_answer_notice",
  settingsAuditLogs: "menu.audit_logs",
  settingsTraceRecording: "menu.settings_trace_recording",
  settingsChatAttachments: "menu.settings_chat_attachments",
  securityUsers: "menu.security_users",
  securityRoles: "menu.security_roles",
  securityApiKeys: "menu.security_api_keys",
  securityPermissions: "menu.security_permissions",
  settingsGuardrail: "menu.settings_guardrail",
} as const;

export type MenuPermission = (typeof MENU_PERMISSIONS)[keyof typeof MENU_PERMISSIONS];
