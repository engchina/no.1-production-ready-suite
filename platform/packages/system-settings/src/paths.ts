import {
  Waypoints,
  ShieldAlert,
  BrainCog,
  Cloud,
  Database,
  FileClock,
  History,
  KeyRound,
  KeySquare,
  MessageSquareWarning,
  MessagesSquare,
  Palette,
  Paperclip,
  Shield,
  TextQuote,
  Users,
  type LucideIcon,
} from "lucide-react";

/**
 * 共有システム設定画面のパス。3製品で同じ URL にそろえる（#70）。
 * 各製品の lib/routes.ts はこの値を参照する。
 */
export const SYSTEM_SETTINGS_PATHS = {
  oci: "/settings/oci",
  uploadStorage: "/settings/upload-storage",
  model: "/settings/model",
  database: "/settings/database",
  appearance: "/settings/appearance",
} as const;

export type SystemSettingsKey = keyof typeof SYSTEM_SETTINGS_PATHS;

export interface SystemSettingsNavItem {
  key: SystemSettingsKey;
  href: string;
  /** 製品の i18n の key（3製品で同じ key を持つ。文言は製品側で上書きできる）。 */
  labelKey: string;
  sidebarLabelKey?: string;
  icon: LucideIcon;
}

/**
 * サイドナビ「システム設定」の共通5項目（#116）。項目・並び順・アイコンは共有パッケージが決め、
 * 各製品の nav config はこれをそのまま使う（NL2SQL は各項目に menu 権限を付ける）。
 */
export const SYSTEM_SETTINGS_NAV_ITEMS = [
  {
    key: "oci",
    href: SYSTEM_SETTINGS_PATHS.oci,
    labelKey: "nav.settingsOci",
    sidebarLabelKey: "nav.settingsOci.sidebar",
    icon: KeyRound,
  },
  {
    key: "uploadStorage",
    href: SYSTEM_SETTINGS_PATHS.uploadStorage,
    labelKey: "nav.settingsUploadStorage",
    icon: Cloud,
  },
  {
    key: "model",
    href: SYSTEM_SETTINGS_PATHS.model,
    labelKey: "nav.settingsModel",
    sidebarLabelKey: "nav.settingsModel.sidebar",
    icon: BrainCog,
  },
  {
    key: "database",
    href: SYSTEM_SETTINGS_PATHS.database,
    labelKey: "nav.settingsDatabase",
    sidebarLabelKey: "nav.settingsDatabase.sidebar",
    icon: Database,
  },
  {
    key: "appearance",
    href: SYSTEM_SETTINGS_PATHS.appearance,
    labelKey: "nav.settingsAppearance",
    icon: Palette,
  },
] as const satisfies readonly SystemSettingsNavItem[];

/** 回答の注意書きの画面のパス（画面は共有パッケージ。設定は製品ごと。#2405・#2449）。 */
export const ANSWER_NOTICE_PATH = "/settings/answer-notice";

/**
 * サイドナビ「運用設定」の「システムテーブル」の下に置く「回答の注意書き」（3 製品で同じ位置とアイコン。#2449）。
 * 設定は製品ごとで、各製品の画面はその製品の回答に付ける注意書きだけを扱う。
 */
export const ANSWER_NOTICE_NAV_ITEM = {
  key: "answerNotice",
  href: ANSWER_NOTICE_PATH,
  labelKey: "nav.settingsAnswerNotice",
  icon: MessageSquareWarning,
} as const;

/** チャットの添付の設定の画面のパス（画面は共有パッケージ。設定は製品ごと。#2517）。 */
export const CHAT_ATTACHMENT_SETTINGS_PATH = "/settings/chat-attachments";

/**
 * サイドナビ「運用設定」の「回答の注意書き」の下に置く「チャットの添付」（3 製品で同じ位置とアイコン。#2517）。
 * 設定は製品ごとで、各製品の画面はその製品のチャットの添付を使うかだけを扱う。
 */
export const CHAT_ATTACHMENT_SETTINGS_NAV_ITEM = {
  key: "chatAttachments",
  href: CHAT_ATTACHMENT_SETTINGS_PATH,
  labelKey: "nav.settingsChatAttachments",
  icon: Paperclip,
} as const;

/**
 * 共有のユーザー管理・ロール管理画面のパス（#206）。NL2SQL の既存 URL をそのまま使う。
 * ロールに付ける権限の管理は製品固有の画面（NL2SQL は権限管理）で行う。
 */
export const USER_ROLE_PATHS = {
  users: "/settings/security/users",
  roles: "/settings/security/roles",
} as const;

export type UserRoleKey = keyof typeof USER_ROLE_PATHS;

export interface UserRoleNavItem {
  key: UserRoleKey;
  href: string;
  labelKey: string;
  icon: LucideIcon;
}

/** サイドナビ「ユーザーとロール」の共通2項目。製品の nav config はこれをそのまま使う。 */
export const USER_ROLE_NAV_ITEMS = [
  { key: "users", href: USER_ROLE_PATHS.users, labelKey: "nav.securityUsers", icon: Users },
  { key: "roles", href: USER_ROLE_PATHS.roles, labelKey: "nav.securityRoles", icon: Shield },
] as const satisfies readonly UserRoleNavItem[];

/**
 * アカウントの画面（3 製品で同じ。#1873）。サイドナビの下部のアカウントの欄から開き、タブ（`?tab=`）で
 * 「API キー」「パスワード変更」を切り替える（「回答の書き方」は RAG だけ。#7304）。初回のログインのパスワードの変更の強制は、単独の画面のまま。
 */
export const ACCOUNT_PATH = "/account";
export const ACCOUNT_TABS = ["api-keys", "password", "answer-style"] as const;
export type AccountTab = (typeof ACCOUNT_TABS)[number];

/** アカウントの画面のタブの URL（`/account?tab=password` など）。 */
export function accountTabPath(tab: AccountTab): string {
  return `${ACCOUNT_PATH}?tab=${tab}`;
}

/**
 * API キー（外部の MCP クライアント向け。#1805）の管理の画面のパス（全員のキー。「ユーザーとロール」）。
 * 自分のキーはアカウントの画面の「API キー」のタブ（`accountTabPath("api-keys")`）。
 */
export const API_KEY_PATHS = {
  admin: "/settings/security/api-keys",
} as const;

/**
 * サイドナビ「ユーザーとロール」の末尾に置く「API キー」（管理の画面。RAG / NL2SQL / Agent 共通。#1805・#1874・#3123）。
 * KeyRound は共通の OCI 認証が使うため、別のアイコンにする（#658）。
 */
export const API_KEY_ADMIN_NAV_ITEM = {
  key: "apiKeys",
  href: API_KEY_PATHS.admin,
  labelKey: "nav.securityApiKeys",
  icon: KeySquare,
} as const;

/** セキュリティ設定の権限管理の下。3製品で1つの設定を共有する（platform/.env。#5061）。 */
export const GUARDRAIL_SETTINGS_PATH = "/settings/guardrail";
export const GUARDRAIL_SETTINGS_NAV_ITEM = {
  key: "guardrail", href: GUARDRAIL_SETTINGS_PATH, labelKey: "nav.settingsGuardrail", icon: ShieldAlert,
} as const;

/** 運用設定のシステムテーブル直下。3製品で1つの設定を共有する。 */
export const TRACE_RECORDING_SETTINGS_PATH = "/settings/trace-recording";
export const TRACE_RECORDING_SETTINGS_NAV_ITEM = {
  key: "traceRecording", href: TRACE_RECORDING_SETTINGS_PATH, labelKey: "nav.settingsTraceRecording", icon: Waypoints,
} as const;

/** 監査ログ（3 製品で 1 つの記録。運用設定のシステムテーブル直下。#7231）。 */
export const AUDIT_LOGS_PATH = "/settings/audit-logs";
export const AUDIT_LOGS_NAV_ITEM = {
  key: "auditLogs", href: AUDIT_LOGS_PATH, labelKey: "nav.settingsAuditLogs", icon: FileClock,
} as const;

/** 質問テンプレート（3 製品で共有。#7273）。 */
export const QUESTION_TEMPLATES_PATH = "/question-templates";

/**
 * サイドナビ「AI 活用」の並び（#7351）。3 製品に共通の項目（チャット・質問テンプレート・実行履歴）の名前の key・
 * アイコン・位置はここで決め、製品だけの項目はチャットの直後に置く。
 */
export function aiUseNavItems<Permission extends string, Item = never>(product: {
  /** 実行履歴の画面の path（製品で違う）。 */
  historyHref: string;
  permissions: { chat: Permission; questionTemplates: Permission; history: Permission };
  items?: readonly Item[];
}) {
  const { historyHref, permissions, items = [] } = product;
  return [
    { href: "/chat", labelKey: "nav.chat", icon: MessagesSquare as LucideIcon, permission: permissions.chat },
    ...items,
    { href: QUESTION_TEMPLATES_PATH, labelKey: "nav.questionTemplates", icon: TextQuote as LucideIcon, permission: permissions.questionTemplates },
    { href: historyHref, labelKey: "nav.history", icon: History as LucideIcon, permission: permissions.history },
  ] as const;
}
