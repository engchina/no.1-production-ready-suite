import { SidebarAccountFooter, useSidebarCollapsed } from "@production-ready/ui";

import { useSidebarAccount, type SidebarAccountRoutes } from "./RequireAuth";
import type { AuthMessages } from "./messages";

export interface SidebarAccountSectionProps {
  /** アカウント欄のメニューから開く画面（`account` は既定 `/account`）。 */
  routes: SidebarAccountRoutes;
  collapsed: boolean;
  /** ログアウトの前に呼ぶ確認（未保存の編集の確認など）。false で中止する。 */
  confirmLeave?: () => Promise<boolean>;
  messages?: Partial<AuthMessages>;
}

/**
 * サイドバー下部のアカウント欄（3 製品共通。#307）。Sidebar の `footer` に渡す。
 * 利用者名・ロールを出し、押すと「アカウント」「ログアウト」のメニューを開く（#4724）。ログイン省略（ローカル DEBUG）では
 * メニューは「アカウント」だけを表示する。未ログインなら何も出さない。
 */
export function SidebarAccountSection({ routes, collapsed: collapsedPreference, confirmLeave, messages }: SidebarAccountSectionProps) {
  const account = useSidebarAccount({ routes, messages });
  // md 未満のドロワーの中では展開して描く（#367）。
  const collapsed = useSidebarCollapsed(collapsedPreference);
  if (!account) return null;
  const logout = account.onLogout;
  return (
    <SidebarAccountFooter
      name={account.name}
      roles={account.roles}
      rolesLabel={account.rolesLabel}
      collapsed={collapsed}
      labels={account.labels}
      account={account.account}
      onLogout={
        logout
          ? () => {
              if (!confirmLeave) return logout();
              void confirmLeave().then((confirmed) => {
                if (confirmed) logout();
              });
            }
          : undefined
      }
    />
  );
}
