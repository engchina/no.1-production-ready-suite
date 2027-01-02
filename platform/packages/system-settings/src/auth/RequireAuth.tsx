import { useState, type ReactNode } from "react";
import { Navigate, useHref, useLocation, useNavigate } from "react-router-dom";
import { ApiErrorState, PageLoadingState, useDocumentTitle, type SidebarAccountLink } from "@production-ready/ui";

import { ACCOUNT_PATH } from "../paths";

import { useAuth } from "./AuthProvider";
import { ExpiredSessionLogin } from "./ExpiredSessionLogin";
import { AUTH_MESSAGES, formatMessage, type AuthMessages } from "./messages";
import type { AuthRoutes, BaseCurrentUser } from "./types";

export interface RequireAuthProps {
  routes: AuthRoutes;
  /** 今の URL を開くのに必要な権限コード（無ければ認証だけを確認する）。 */
  requiredPermission?: string;
  /** 期限が切れたとき、残した画面の代わりに全面へ出すログインの画面（製品の `LoginPage`。#7944）。 */
  loginPage: ReactNode;
  messages?: Partial<Pick<AuthMessages, "loading" | "sessionCheckError" | "sessionCheckErrorFallback">>;
  children: ReactNode;
}

/** セッションの確認の失敗。document の `<title>` も見出しにする（WCAG 2.4.2。#6303）。 */
function SessionCheckError({
  title,
  error,
  fallback,
  onRetry,
}: {
  title: string;
  error: unknown;
  fallback: string;
  onRetry: () => void;
}) {
  useDocumentTitle(title);
  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas p-block">
      <div className="grid w-full max-w-lg gap-block" data-testid="auth-session-error">
        <h1 className="text-base font-semibold text-fg">{title}</h1>
        <ApiErrorState error={error} fallback={fallback} onRetry={onRetry} layout="page" />
      </div>
    </main>
  );
}

/**
 * 認証が必要な画面の入口（NL2SQL の App から移設。#220）。
 * 確認中は読み込み表示、確認の失敗（5xx・通信断）は失敗と再試行（#1061）、未認証はログインへ（最初に開いた URL を state.from に載せる）、
 * 強制パスワード変更中はパスワード変更へ、権限が無ければ権限なしの画面へ移す。
 * 期限が切れたら、URL も画面も変えずに隠し、ログインの画面を全面に出す。同じ利用者がログインし直すと、入力を残したまま
 * 元の画面に戻る。別の利用者には渡さず、その利用者の入口の画面を開く（#7944・#7708）。
 */
export function RequireAuth({ routes, requiredPermission, loginPage, messages, children }: RequireAuthProps) {
  const auth = useAuth();
  const location = useLocation();
  const m = { ...AUTH_MESSAGES, ...messages };
  const userUuid = auth.user?.user_uuid ?? null;
  /** 今の画面を見せている利用者。 */
  const [shownTo, setShownTo] = useState<string | null>(null);

  if (auth.status === "loading") {
    return (
      // 画面の中央に浮かせず、本文の先頭に本文と同じ幅で出す（ほかの読み込み中と同じ。#2510）。
      <main className="min-h-screen bg-canvas">
        <PageLoadingState label={m.loading} operationKey="auth-session" testId="auth-session-loading" />
      </main>
    );
  }
  if (auth.status === "error") {
    // ログイン済みかどうかが分からないため、ログイン画面へ移さず、失敗と再試行を出す（#1061）。
    // AppShell の外で画面にこの失敗しか無いので、領域の帯ではなく画面全体の形（中央寄せ）で出す（#5929）。
    return (
      <SessionCheckError
        title={m.sessionCheckError}
        error={auth.error}
        fallback={m.sessionCheckErrorFallback}
        onRetry={() => void auth.refresh()}
      />
    );
  }
  if (auth.status === "unauthenticated" || (auth.status === "expired" && shownTo === null)) {
    // 一度ログインした後は、次にログインする利用者が別の人でもよいよう、開いていた画面を渡さない（#7708）。
    const from = auth.status === "expired" || auth.signedOut ? undefined : location.pathname + location.search;
    return <Navigate to={routes.login} state={from ? { from } : null} replace />;
  }
  if (auth.user?.force_password_change) {
    return <Navigate to={routes.passwordChange} replace />;
  }
  // 別の利用者に代わった。ログインの画面を経て、その利用者の入口の画面へ移す（前の利用者の画面は外れて消える）。
  if (shownTo !== null && shownTo !== userUuid) return <Navigate to={routes.login} state={null} replace />;
  if (requiredPermission && !auth.hasPermission(requiredPermission)) {
    return <Navigate to={routes.forbidden} replace />;
  }
  if (shownTo !== userUuid) setShownTo(userUuid);
  return (
    <>
      {children}
      {auth.status === "expired" ? <ExpiredSessionLogin>{loginPage}</ExpiredSessionLogin> : null}
    </>
  );
}

/** アカウント欄が開く画面。`account` はアカウントの画面（既定 `/account`。#1873）。 */
export type SidebarAccountRoutes = Pick<AuthRoutes, "login"> & { account?: string };

export interface SidebarAccount {
  name: string;
  /** ロールの表示名（複数は区切りでつなぐ）。アカウント欄の 2 行目に出す。 */
  roles: string;
  /** ロールの行の全文（「ロール: …」）。title と読み上げに使う。 */
  rolesLabel: string;
  /** 利用者のメニューの「アカウント」の項目（アカウントの画面。API キーとパスワード変更のタブ。#1873・#4724）。 */
  account: SidebarAccountLink;
  /** ローカル DEBUG（ログイン省略）では undefined。 */
  onLogout?: () => void;
  labels: { logout: string; switchToLight: string; switchToDark: string; accountMenu: string };
  /** ローカル DEBUG（ログイン省略）で入っているか。 */
  debugMode: boolean;
}

/**
 * アカウント欄に出すロール。code ではなく表示名を区切りでつなぐ。表示名の無いロールだけ code（#1644）。
 */
export function sidebarRoleNames(
  user: Pick<BaseCurrentUser, "role_codes" | "role_display_names">,
  separator: string
): string {
  return user.role_codes
    .map((code, index) => user.role_display_names?.[index]?.trim() || code)
    .join(separator);
}

/**
 * アカウント欄の 1 行目。ログイン ID（code）を出す。ほかの画面は表示名を出す（#1696）。
 * ログインの無い local（debug）はログイン ID が固定の記号なので、表示名（「ローカル利用者」など）を出す。
 */
export function sidebarAccountName(
  user: Pick<BaseCurrentUser, "login_user_id" | "display_name" | "debug_mode">
): string {
  if (user.debug_mode) return user.display_name;
  return user.login_user_id.trim() || user.display_name;
}

/**
 * `SidebarAccountFooter` に渡す値（ログイン ID・ロール名・メニューのアカウントの項目・ログアウト）を作る（#220・#1696・#1873・#4724）。
 * 未ログインなら null。ログアウト後はログイン画面へ移す。個人の操作（API キー・パスワード変更）は、欄のメニューから開く
 * アカウントの画面のタブにまとめる（サイドナビの行には出さない）。
 */
export function useSidebarAccount({
  routes,
  messages,
}: {
  routes: SidebarAccountRoutes;
  messages?: Partial<AuthMessages>;
}): SidebarAccount | null {
  const auth = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const accountPath = routes.account ?? ACCOUNT_PATH;
  const accountHref = useHref(accountPath);
  const m = { ...AUTH_MESSAGES, ...messages };
  const user = auth.user;
  if (!user) return null;
  const roles = sidebarRoleNames(user, m.sidebarRoleSeparator);
  const name = sidebarAccountName(user);
  return {
    name,
    roles,
    rolesLabel: formatMessage(m.sidebarRoles, { roles }),
    debugMode: user.debug_mode,
    labels: { logout: m.sidebarLogout, switchToLight: "", switchToDark: "", accountMenu: m.sidebarAccountMenu },
    account: {
      href: accountHref,
      label: m.accountTitle,
      active: pathname === accountPath || pathname.startsWith(`${accountPath}/`),
      onNavigate: () => navigate(accountPath),
    },
    onLogout: user.debug_mode
      ? undefined
      : () => void auth.logout().finally(() => navigate(routes.login, { replace: true })),
  };
}
