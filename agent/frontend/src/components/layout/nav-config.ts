import {
  Blocks,
  BookSearch,
  Bot,
  ChartColumn,
  CalendarClock,
  Cpu,
  FileCode2,
  FileLock2,
  FileSearch,
  FlaskConical,
  LockKeyhole,
  MessageSquareCode,
  Network,
  PlugZap,
  Sparkles,
  TableProperties,
  ThumbsUp,
  type LucideIcon,
} from "lucide-react";
import type { ProductId } from "@production-ready/ui";

import {
  ANSWER_NOTICE_NAV_ITEM,
  API_KEY_ADMIN_NAV_ITEM,
  GUARDRAIL_SETTINGS_NAV_ITEM,
  AUDIT_LOGS_NAV_ITEM,
  aiUseNavItems,
  TRACE_RECORDING_SETTINGS_NAV_ITEM,
  CHAT_ATTACHMENT_SETTINGS_NAV_ITEM,
  SYSTEM_SETTINGS_NAV_ITEMS,
  USER_ROLE_NAV_ITEMS,
  type HasPermission,
  type SystemSettingsKey,
  type UserRoleKey,
} from "@production-ready/system-settings";

import { APP_ROUTES } from "@/lib/routes";
import type { I18nKey } from "@/lib/i18n";
import { MENU_PERMISSIONS } from "@/lib/permissions";

export interface NavItem {
  href: string;
  labelKey: I18nKey;
  sidebarLabelKey?: I18nKey;
  icon: LucideIcon;
  /** 画面を開くのに必要なメニュー権限（ナビの表示とルートの保護に使う。#215）。 */
  permission: string;
  /** ほかの製品の画面（`href` はその製品の中の path。Agent の route には無い。#7351）。 */
  product?: ProductId;
}

export interface NavSection {
  titleKey: I18nKey;
  items: NavItem[];
  collapsible?: boolean;
  /**
   * 利用者の開閉の保存値が無いとき、このセクションを閉じて出すか（共有 Sidebar の NavSection.defaultCollapsed）。
   * 3 製品で業務の入口の「AI 活用」だけを展開し、ほかのセクションは true にする（#1563）。
   */
  defaultCollapsed?: boolean;
}

/** 共通5項目（共有パッケージ）に付ける Agent の menu 権限（NL2SQL / RAG と同じコード）。 */
const SYSTEM_SETTINGS_MENU_PERMISSIONS = {
  oci: MENU_PERMISSIONS.settingsOci,
  uploadStorage: MENU_PERMISSIONS.settingsUploadStorage,
  model: MENU_PERMISSIONS.settingsModel,
  database: MENU_PERMISSIONS.settingsDatabase,
  appearance: MENU_PERMISSIONS.settingsAppearance,
} satisfies Record<SystemSettingsKey, string>;

/** 共通2項目（ユーザー管理・ロール管理）に付ける Agent の menu 権限。 */
const USER_ROLE_MENU_PERMISSIONS = {
  users: MENU_PERMISSIONS.securityUsers,
  roles: MENU_PERMISSIONS.securityRoles,
} satisfies Record<UserRoleKey, string>;

/**
 * 「AI 活用」に出す RAG と NL2SQL の画面。Agent だけは 3 製品の項目を全部出す（#7351）。RAG の 4 画面は Agent の中で開く
 * （#7518。D-7516）。NL2SQL の 3 画面は、移すまでは NL2SQL の画面へ移る（#7519）。
 * 名前・アイコン・権限は、その製品の nav-config と同じにする。
 */
const AI_USE_ITEMS: NavItem[] = [
  { href: APP_ROUTES.search, labelKey: "nav.search", icon: FileSearch, permission: MENU_PERMISSIONS.search },
  { href: APP_ROUTES.wikiSearch, labelKey: "nav.wikiSearch", icon: BookSearch, permission: MENU_PERMISSIONS.wikiSearch },
  { href: APP_ROUTES.graphSearch, labelKey: "nav.graphSearch", icon: Network, permission: MENU_PERMISSIONS.graphSearch },
  { href: APP_ROUTES.personalDocuments, labelKey: "nav.personalDocuments", icon: FileLock2, permission: MENU_PERMISSIONS.personalDocuments },
  { product: "nl2sql", href: "/query", labelKey: "nav.query", icon: Sparkles, permission: MENU_PERMISSIONS.query },
  { product: "nl2sql", href: "/direct-sql", labelKey: "nav.directSql", icon: FileCode2, permission: MENU_PERMISSIONS.directSql },
  { product: "nl2sql", href: "/sql-to-question", labelKey: "nav.sqlToQuestion", icon: MessageSquareCode, permission: MENU_PERMISSIONS.sqlToQuestion },
];

/**
 * Agent コンソールのサイドナビ構成（共有 Sidebar が消費する）。並び方は NL2SQL / RAG と同じで、上に一般の
 * 利用者が使う画面、下に管理者の画面を置く（AI 活用 → Agent 構築 → 改善・運用 → セキュリティ設定 →
 * 共通のユーザーとロール → 運用設定 → 共通のシステム設定。#658 / #774 / #776 / #791）。
 */
export const NAV_SECTIONS: NavSection[] = [
  {
    // 一般の利用者が毎日使う画面（#791）。NL2SQL の「AI 活用」と同じ名前・位置。先頭のチャットが既定の入口
    // （RAG と同じ。route-permissions の defaultEntryRoute）。
    titleKey: "nav.section.use",
    // 承認（`/approvals`）はナビに出さない（#5834）。画面と route は残し、URL で開く（権限は route-permissions の
    // HIDDEN_ROUTE_PERMISSIONS）。承認 / 却下はチャットと実行の詳細でできる。
    items: [...aiUseNavItems({ historyHref: APP_ROUTES.runs, permissions: { ...MENU_PERMISSIONS, history: MENU_PERMISSIONS.runs }, items: AI_USE_ITEMS })],
  },
  {
    // 管理者が業務 Agent を作る画面（#791）。RAG の「ナレッジ構築」・NL2SQL の「データ準備」に当たる。
    titleKey: "nav.section.build",
    defaultCollapsed: true,

    items: [
      { href: APP_ROUTES.agents, labelKey: "nav.agents", icon: Bot, permission: MENU_PERMISSIONS.agents },
      { href: APP_ROUTES.skills, labelKey: "nav.skills", icon: Blocks, permission: MENU_PERMISSIONS.skills },
      // 業務 Agent の自動実行（スケジュール。#784）。
      {
        href: APP_ROUTES.automations,
        labelKey: "nav.automations",
        icon: CalendarClock,
        permission: MENU_PERMISSIONS.automations,
      },
    ],
  },
  {
    // 業務 Agent の回答と品質を確かめて直す画面。RAG / NL2SQL の「改善・運用」（nav.section.improve）と
    // 同じ名前・同じ位置・同じ並び・同じアイコン（品質評価は FlaskConical、フィードバックは ThumbsUp）にする
    // （#658 / #772 / #774 / #776）。
    titleKey: "nav.section.improve",
    defaultCollapsed: true,

    items: [
      {
        href: APP_ROUTES.evaluation,
        labelKey: "nav.evaluation",
        icon: FlaskConical,
        permission: MENU_PERMISSIONS.evaluation,
      },
      { href: APP_ROUTES.feedback, labelKey: "nav.feedback", icon: ThumbsUp, permission: MENU_PERMISSIONS.feedback },
      // 利用状況（#772）。RAG / NL2SQL に無い項目なので、共通の 2 項目の後ろに置く。
      { href: APP_ROUTES.usage, labelKey: "nav.usage", icon: ChartColumn, permission: MENU_PERMISSIONS.usage },
    ],
  },
  {
    // Agent 固有のセキュリティ（ロールへの機能権限とエージェント / 検索・回答プロファイルの対象範囲の付与。#215）。
    titleKey: "nav.section.security",
    defaultCollapsed: true,

    items: [
      {
        href: APP_ROUTES.securityPermissions,
        labelKey: "nav.securityPermissions",
        icon: LockKeyhole,
        permission: MENU_PERMISSIONS.securityPermissions,
      },
      // 安全チェック（3製品で共通の設定。権限管理の下。#5062）
      {
        href: APP_ROUTES.settingsGuardrail,
        labelKey: "nav.settingsGuardrail",
        icon: GUARDRAIL_SETTINGS_NAV_ITEM.icon as LucideIcon,
        permission: MENU_PERMISSIONS.settingsGuardrail,
      },
    ],
  },
  {
    // 3製品で共通のユーザー管理・ロール管理（画面は platform の共有パッケージ。#206）。
    titleKey: "nav.section.userRoles",
    defaultCollapsed: true,

    // 共有パッケージの型は platform 側の @types/react で解決されるため、icon だけ Agent の型へそろえる
    // （実体は同じ lucide-react のコンポーネント）。
    items: [
      ...USER_ROLE_NAV_ITEMS.map((item) => ({
        ...item,
        icon: item.icon as LucideIcon,
        permission: USER_ROLE_MENU_PERMISSIONS[item.key],
      })),
      {
        href: API_KEY_ADMIN_NAV_ITEM.href,
        labelKey: "nav.securityApiKeys",
        icon: API_KEY_ADMIN_NAV_ITEM.icon as LucideIcon,
        permission: MENU_PERMISSIONS.securityApiKeys,
      },
    ],
  },
  {
    // Agent 固有の運用設定（実行環境・接続先。#87 / #791）。先頭はシステムテーブル
    // （RAG / NL2SQL と同じ並びとアイコン。#658 / #751）。
    titleKey: "nav.section.operations",
    defaultCollapsed: true,

    items: [
      {
        href: APP_ROUTES.settingsSystemTables,
        labelKey: "nav.settingsSystemTables",
        sidebarLabelKey: "nav.settingsSystemTables.sidebar",
        icon: TableProperties,
        permission: MENU_PERMISSIONS.settingsSystemTables,
      },
      // 監査ログ（3 製品で 1 つの記録。どの製品でも同じ位置。#7231）。
      {
        href: AUDIT_LOGS_NAV_ITEM.href,
        labelKey: "nav.settingsAuditLogs",
        icon: AUDIT_LOGS_NAV_ITEM.icon as LucideIcon,
        permission: MENU_PERMISSIONS.settingsAuditLogs,
      },
      // チャットの添付（設定は製品ごと。3 製品で同じ位置。回答の注意書きの上。#2517・#2546）。
      {
        href: TRACE_RECORDING_SETTINGS_NAV_ITEM.href,
        labelKey: "nav.settingsTraceRecording",
        icon: TRACE_RECORDING_SETTINGS_NAV_ITEM.icon as LucideIcon,
        permission: MENU_PERMISSIONS.settingsTraceRecording,
      },
      {
        href: CHAT_ATTACHMENT_SETTINGS_NAV_ITEM.href,
        labelKey: "nav.settingsChatAttachments",
        icon: CHAT_ATTACHMENT_SETTINGS_NAV_ITEM.icon as LucideIcon,
        permission: MENU_PERMISSIONS.settingsChatAttachments,
      },
      // 回答の注意書き（設定は製品ごと。3 製品で同じ位置。#2449）。
      {
        href: ANSWER_NOTICE_NAV_ITEM.href,
        labelKey: "nav.settingsAnswerNotice",
        icon: ANSWER_NOTICE_NAV_ITEM.icon as LucideIcon,
        permission: MENU_PERMISSIONS.settingsAnswerNotice,
      },
      // 組み込み Runtime の状態とモデルの確認（RAG の「サービス」と同じく運用の画面。#791）。
      { href: APP_ROUTES.runtimes, labelKey: "nav.runtimes", icon: Cpu, permission: MENU_PERMISSIONS.runtimes },
      {
        href: APP_ROUTES.settingsMcpConnections,
        labelKey: "nav.settingsMcpConnections",
        icon: PlugZap,
        permission: MENU_PERMISSIONS.settingsExternalMcp,
      },
    ],
  },
  {
    // 3製品で共通のシステム設定（画面は platform の共有パッケージ。#70）。
    titleKey: "nav.section.settings",
    defaultCollapsed: true,

    items: SYSTEM_SETTINGS_NAV_ITEMS.map((item) => ({
      ...item,
      icon: item.icon as LucideIcon,
      permission: SYSTEM_SETTINGS_MENU_PERMISSIONS[item.key],
    })),
  },
];

/** Agent の画面のナビの全項目（並び順どおり）。ルートの権限と既定の入口の判定に使う（ほかの製品の画面は除く）。 */
export const NAV_ITEMS: readonly NavItem[] = NAV_SECTIONS.flatMap((section) => section.items).filter((item) => !item.product);

/** 利用者に権限のある項目だけを残したナビ構成。項目が 0 件になったセクションは除く（#215）。 */
export function visibleNavSections(
  hasPermission: HasPermission,
  sections: readonly NavSection[] = NAV_SECTIONS,
): NavSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => hasPermission(item.permission)),
    }))
    .filter((section) => section.items.length > 0);
}
