import { FileKey } from "lucide-react";
import { useMemo, type ComponentProps } from "react";
import { Link, useLocation } from "react-router-dom";
import { SidebarAccountSection } from "@production-ready/system-settings";

import {
  Sidebar as UiSidebar,
  type NavSection as UiNavSection,
  type SidebarLabels,
} from "@production-ready/ui";

import { useAuth } from "@/components/security/AuthProvider";
import { t } from "@/lib/i18n";
import { confirmPendingLeave } from "@/lib/leave-guard";
import { APP_ROUTES } from "@/lib/routes";
import { useUiStore } from "@/lib/ui-store";
import { visibleNavSections } from "./nav-config";

// 別製品の画面なので RAG のルートに登録せず、認証と権限の確認は移動先に任せる。
const credentialPath = "/nl2sql/settings/select-ai-credential";

function SidebarLink({ to, ...props }: ComponentProps<typeof Link>) {
  if (to !== credentialPath) return <Link to={to} {...props} />;
  const url = new URL(credentialPath, window.location.origin);
  if (import.meta.env.DEV && url.port === "3000") {
    url.port = "3001";
    url.pathname = "/settings/select-ai-credential";
  }
  return <a {...props} href={url.href} target="_blank" rel="noopener noreferrer" />;
}

/**
 * RAG コンソールのサイドナビ。
 * 構造・挙動は共有 UI パッケージの <Sidebar> に集約し、ここでは RAG 固有の
 * i18n / router(Link, useLocation) / 権限 / 状態ストア / nav 構成を注入する。
 * 権限のない項目と、項目が 0 件になったセクションは出さない（#214）。
 */
export function Sidebar() {
  const { pathname } = useLocation();
  const { hasPermission, user } = useAuth();
  const collapsed = useUiStore((state) => state.sidebarCollapsed);
  const toggleSidebarCollapsed = useUiStore((state) => state.toggleSidebarCollapsed);
  const collapsedSections = useUiStore((state) => state.collapsedSections);
  const setSectionCollapsed = useUiStore((state) => state.setSectionCollapsed);

  // NAV_SECTIONS（i18n キー保持）→ 解決済みラベルの NavSection へ変換。
  // セクションキーは従来どおり titleKey を使い、永続化済みの折りたたみ状態と整合させる。
  const sections = useMemo<UiNavSection[]>(
    () =>
      visibleNavSections(hasPermission).map((section) => ({
        key: section.titleKey,
        title: t(section.titleKey),
        collapsible: section.collapsible,
        defaultCollapsed: section.defaultCollapsed,
        items: section.items.flatMap((item) => {
          const link = {
            href: item.href,
            label: t(item.labelKey),
            sidebarLabel: item.sidebarLabelKey ? t(item.sidebarLabelKey) : undefined,
            icon: item.icon,
          };
          if (item.href !== APP_ROUTES.settingsAnswerNotice || !user?.is_system_admin) return [link];
          return [
            link,
            {
              href: credentialPath,
              label: t("nav.settingsSelectAiCredential"),
              sidebarLabel: t("nav.settingsSelectAiCredential.sidebar"),
              icon: FileKey,
            },
          ];
        }),
      })),
    [hasPermission, user?.is_system_admin]
  );

  const labels: SidebarLabels = {
    aria: t("nav.sidebar.aria"),
    expand: t("nav.sidebar.expand"),
    collapse: t("nav.sidebar.collapse"),
    sectionContainsActive: t("nav.section.containsActive"),
    sectionToggleExpand: (section) => t("nav.section.toggle.expand", { section }),
    sectionToggleCollapse: (section) => t("nav.section.toggle.collapse", { section }),
  };

  // 表示名・ロールと「アカウント」「ログアウト」のメニュー（ログイン省略時は「アカウント」のみ）は共通の部品が出す（#307・#4724）。
  // ログアウトは画面を離れる操作なので、未保存の編集があれば先に確認する。
  const footer = (
    <SidebarAccountSection
      // 欄のメニューからアカウントの画面（API キー / パスワード変更のタブ。#1873）を開く。
      routes={{ login: APP_ROUTES.login, account: APP_ROUTES.account }}
      collapsed={collapsed}
      confirmLeave={confirmPendingLeave}
    />
  );

  return (
    <UiSidebar
      sections={sections}
      currentPath={pathname}
      title={{
        line1: t("app.sidebarTitle.line1"),
        line2: t("app.sidebarTitle.line2"),
        full: t("app.title"),
      }}
      collapsed={collapsed}
      onToggleCollapsed={toggleSidebarCollapsed}
      collapsedSections={collapsedSections}
      onSetSectionCollapsed={setSectionCollapsed}
      linkComponent={SidebarLink}
      labels={labels}
      footer={footer}
    />
  );
}
