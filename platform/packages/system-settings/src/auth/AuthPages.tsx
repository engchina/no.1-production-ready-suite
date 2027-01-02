import { useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, KeyRound, LogIn, LogOut, ShieldCheck } from "lucide-react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import {
  Banner,
  CombinedBanner,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Disclosure,
  TextField,
  toast,
  useDocumentTitle,
  type FieldWidth,
} from "@production-ready/ui";

import { mapFieldErrors, useFocusAfterCommit, withoutFieldError, type FieldErrorMap } from "../users-roles/shared";
import type { ApiErrorDetails } from "../users-roles/types";
import { useAuth } from "./AuthProvider";
import { AUTH_MESSAGES, type AuthMessages } from "./messages";
import type { AuthRoutes, BaseCurrentUser, HasPermission } from "./types";

/** 認証画面の上に出す製品の wordmark（サイドバーの 2 行表記と同じもの）。 */
export interface AuthBrand {
  line1: string;
  line2: string;
}

export interface AuthPageProps {
  brand: AuthBrand;
  routes: Pick<AuthRoutes, "login" | "passwordChange">;
  /** ログイン後・戻る操作の既定の移動先。権限の判定を受け取って URL を返す。 */
  entryRoute: (hasPermission: HasPermission) => string;
  /** 既定の文言（日本語）の一部を上書きする。 */
  messages?: Partial<AuthMessages>;
}

/**
 * 認証の画面の面。`title` はカードの見出しと同じ文字で、document の `<title>` を「`title` - 製品の名前」にする
 * （WCAG 2.4.2。認証の画面は `PageHeader` を持たないので、ここで付ける。#6303）。
 */
function AuthSurface({ brand, title, children }: { brand: AuthBrand; title: string; children: ReactNode }) {
  useDocumentTitle(title);
  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-block py-section">
      <div className="w-full max-w-md space-y-section">
        <div className="flex items-center justify-center gap-action text-center">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-accent-emphasis text-fg-on-accent">
            <ShieldCheck size={24} aria-hidden />
          </span>
          <div className="text-left">
            <p className="text-sm font-semibold text-fg">{brand.line1}</p>
            <p className="text-xs text-fg-muted">{brand.line2}</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

export interface LoginPageProps extends AuthPageProps {
  routes: Pick<AuthRoutes, "login" | "passwordChange" | "forbidden">;
  /** その path の画面を開けるか（製品の `RequireAuth` と同じ判定）。ログインの前の画面へ戻すかを決める。 */
  canOpenRoute: (pathname: string, hasPermission: HasPermission) => boolean;
  /**
   * ログイン失敗の表示文言。request ID などを含まない利用者向けの文だけを返す。
   * undefined を返すと Error.message、それも無ければ既定の文言を使う。
   */
  describeLoginError?: (cause: unknown) => string | undefined;
}

/** 戻り先が同じ origin の中かを、ブラウザと同じ解釈（`//`・`\`・制御文字）で確かめるための仮の origin。 */
const PATH_BASE = "http://app.invalid";

/**
 * ログイン前に開こうとしていた URL（`RequireAuth` が `state.from` に入れる）。
 * 別オリジンへ飛ばされないよう、`/` で始まるアプリ内のパスだけを使う。
 */
export function requestedPathFrom(state: unknown): string | null {
  const from = (state as { from?: unknown } | null)?.from;
  if (typeof from !== "string" || !from.startsWith("/") || !URL.canParse(from, PATH_BASE)) return null;
  return new URL(from, PATH_BASE).origin === PATH_BASE ? from : null;
}

/**
 * ログイン（NL2SQL から移設。#220）。ログインの前に開こうとした画面を開ければそこへ、開けなければ既定の画面へ移す
 * （#7708）。ログイン済みのときも同じ。
 */
export function LoginPage({ brand, routes, entryRoute, canOpenRoute, messages, describeLoginError }: LoginPageProps) {
  const m = { ...AUTH_MESSAGES, ...messages };
  const auth = useAuth();
  const location = useLocation();
  const [loginUserId, setLoginUserId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const destination = (user: BaseCurrentUser | null, hasPermission: HasPermission): string => {
    if (user?.force_password_change) return routes.passwordChange;
    const requested = requestedPathFrom(location.state);
    const pathname = requested?.split("?")[0];
    const authPaths: string[] = [routes.login, routes.passwordChange, routes.forbidden];
    return requested && pathname && !authPaths.includes(pathname) && canOpenRoute(pathname, hasPermission)
      ? requested
      : entryRoute(hasPermission);
  };
  // ログインに成功すると、この再描画で移る。期限切れのときは `RequireAuth` がこの画面を外し、残した画面に戻る（#7944）。
  if (auth.status === "authenticated") {
    return <Navigate to={destination(auth.user, auth.hasPermission)} replace />;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!loginUserId.trim() || !password) {
      setError(m.loginRequired);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await auth.login(loginUserId, password);
    } catch (cause) {
      // 認証失敗は利用者の入力ミスなので、調査用のリクエスト ID は表示しない
      setError(describeLoginError?.(cause) || errorText(cause, m.loginError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthSurface brand={brand} title={m.loginTitle}>
      <Card>
        <CardHeader>
          <CardTitle>{m.loginTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <form className="space-y-block" onSubmit={handleSubmit} noValidate>
            <CombinedBanner
              items={[
                { id: "error", severity: "danger", children: error },
                { id: "expired", severity: "info", children: auth.status === "expired" ? m.loginExpired : null },
              ]}
            />
            {/* ログインは画面の唯一の作業なので、入力欄と送信を lg（40px、タッチ端末は 44px）にそろえる（#613）。
                未入力は送信時に検証する（noValidate）。 */}
            <TextField
              id="auth-login-user-id"
              label={m.loginUserId}
              required
              requiredLabel={m.required}
              autoComplete="username"
              autoFocus
              size="lg"
              value={loginUserId}
              onValueChange={setLoginUserId}
            />
            <TextField
              id="auth-login-password"
              label={m.loginPassword}
              required
              requiredLabel={m.required}
              type="password"
              autoComplete="current-password"
              size="lg"
              value={password}
              onValueChange={setPassword}
            />
            <Button size="lg" className="w-full" loading={busy} type="submit" icon={LogIn}>
              {m.loginSubmit}
            </Button>
          </form>
          {/* パスワードを忘れた場合（#1873）。メールの送信は無いので、管理者に一時パスワードの発行を依頼する案内を
              同じ画面に開く。一時パスワードでログインすると、今どおり強制の変更の画面へ移る。 */}
          <Disclosure
            variant="plain"
            size="sm"
            summary={m.loginForgotPassword}
            summaryProps={{ "data-testid": "auth-login-forgot-password" }}
          >
            <p className="text-sm leading-6 text-fg-muted" data-testid="auth-login-forgot-password-help">
              {m.loginForgotPasswordHelp}
            </p>
          </Disclosure>
        </CardContent>
      </Card>
    </AuthSurface>
  );
}

export interface PasswordChangePageProps extends AuthPageProps {
  /** 変更失敗の表示文言。undefined を返すと Error.message、それも無ければ既定の文言を使う。 */
  describeError?: (cause: unknown) => string | undefined;
}

const PASSWORD_FIELDS = [
  { id: "auth-password-current", label: "passwordCurrent", autoComplete: "current-password" },
  { id: "auth-password-new", label: "passwordNew", autoComplete: "new-password" },
  { id: "auth-password-confirm", label: "passwordConfirm", autoComplete: "new-password" },
] as const;

type PasswordFieldId = (typeof PASSWORD_FIELDS)[number]["id"];

/** backend の `field_errors` の欄。現在と同じパスワードは「新しいパスワード」の下に出す（#7946）。 */
const PASSWORD_POINTERS: Readonly<Record<string, PasswordFieldId>> = { "/new_password": "auth-password-new" };

/**
 * パスワードの変更の入力と送信（単独の画面とアカウントの画面のタブで共有。#1873）。
 * 変更後はセッションを確認し直してログイン画面へ移す（変更でセッションは失効する）。
 */
export function usePasswordChangeForm({
  loginRoute,
  messages,
  describeError,
}: {
  loginRoute: string;
  messages?: Partial<AuthMessages>;
  describeError?: (cause: unknown) => string | undefined;
}) {
  const m = { ...AUTH_MESSAGES, ...messages };
  const auth = useAuth();
  const navigate = useNavigate();
  const [values, setValues] = useState<Record<PasswordFieldId, string>>({
    "auth-password-current": "",
    "auth-password-new": "",
    "auth-password-confirm": "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrorMap<PasswordFieldId>>({});
  const focusAfterCommit = useFocusAfterCommit(!busy);
  const submit = async () => {
    setFieldErrors({});
    const currentPassword = values["auth-password-current"];
    const newPassword = values["auth-password-new"];
    if (!currentPassword || !newPassword || !values["auth-password-confirm"]) {
      setError(m.passwordRequired);
      return;
    }
    if (newPassword !== values["auth-password-confirm"]) {
      setError(m.passwordMismatch);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await auth.changePassword(currentPassword, newPassword);
      toast.success(m.passwordChanged);
      window.setTimeout(() => {
        void auth.refresh().finally(() => navigate(loginRoute, { replace: true }));
      }, 900);
    } catch (cause) {
      // 製品の ApiError は `fieldErrors` を持つ（`isUnauthorizedError` と同じく、型ではなく形で読む）。
      const problems = mapFieldErrors(cause as ApiErrorDetails | undefined, PASSWORD_POINTERS);
      const invalid = PASSWORD_FIELDS.find((field) => problems[field.id]);
      if (!invalid) {
        setError(describeError?.(cause) || errorText(cause, m.passwordSaveError));
        return;
      }
      setFieldErrors(problems);
      focusAfterCommit(() => document.getElementById(invalid.id)?.focus());
    } finally {
      setBusy(false);
    }
  };
  return {
    values,
    setValue: (id: PasswordFieldId, value: string) => {
      setValues((current) => ({ ...current, [id]: value }));
      setFieldErrors((current) => withoutFieldError(current, id));
    },
    busy,
    error,
    fieldErrors,
    submit,
  };
}

/** パスワードの 3 つの入力欄（現在・新しい・確認）。 */
export function PasswordChangeFields({
  form,
  messages,
  size,
  width,
}: {
  form: Pick<ReturnType<typeof usePasswordChangeForm>, "values" | "setValue" | "fieldErrors">;
  messages?: Partial<AuthMessages>;
  size: "md" | "lg";
  /** 欄の幅（アカウントの画面は md。パスワード変更の画面はカードの幅いっぱい。#1891）。 */
  width?: FieldWidth;
}) {
  const m = { ...AUTH_MESSAGES, ...messages };
  return (
    <>
      {PASSWORD_FIELDS.map((field) => (
        <TextField
          key={field.id}
          id={field.id}
          label={m[field.label]}
          required
          requiredLabel={m.required}
          type="password"
          autoComplete={field.autoComplete}
          size={size}
          width={width}
          error={form.fieldErrors[field.id]}
          value={form.values[field.id]}
          onValueChange={(value) => form.setValue(field.id, value)}
        />
      ))}
    </>
  );
}

/**
 * パスワード変更（NL2SQL から移設。#220）。変更後はセッションを確認し直してログイン画面へ移す。
 * 強制変更中の「戻る」はログアウトしてログイン画面へ戻す。ログインしている利用者の任意の変更は、
 * アカウントの画面の「パスワード変更」のタブ（#1873）。この単独の画面は初回・リセット後の強制の変更に使う。
 */
export function PasswordChangePage({ brand, routes, entryRoute, messages, describeError }: PasswordChangePageProps) {
  const m = { ...AUTH_MESSAGES, ...messages };
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const form = usePasswordChangeForm({ loginRoute: routes.login, messages, describeError });

  if (auth.status === "unauthenticated" || auth.status === "expired") return <Navigate to={routes.login} replace />;
  if (auth.user?.debug_mode) {
    return <Navigate to={entryRoute(auth.hasPermission)} replace />;
  }

  const fallbackRoute = entryRoute(auth.hasPermission);
  const canChangePassword = auth.user?.password_change_allowed !== false;
  const toLogin = () => navigate(routes.login, { replace: true });
  const handleBack = () => {
    if (window.history.length > 1 && location.key !== "default") {
      navigate(-1);
      return;
    }
    navigate(fallbackRoute, { replace: true });
  };
  const handleLeavePasswordChange = () => {
    if (auth.user?.force_password_change) {
      void auth.logout().finally(toLogin);
      return;
    }
    handleBack();
  };
  const handleLogout = () => {
    void auth.logout().finally(toLogin);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void form.submit();
  };

  if (!canChangePassword) {
    return (
      <AuthSurface brand={brand} title={m.passwordTitle}>
        <Card>
          <CardHeader>
            <CardTitle>{m.passwordTitle}</CardTitle>
            <p className="text-sm leading-6 text-fg-muted">{m.passwordNotAllowedSubtitle}</p>
          </CardHeader>
          <CardContent>
            <Banner severity="warning">{m.passwordNotAllowed}</Banner>
            <div className="grid gap-action sm:grid-cols-2">
              <Button type="button" size="lg" className="w-full whitespace-nowrap" variant="secondary" onClick={handleBack} icon={ArrowLeft}>
                {m.passwordBack}
              </Button>
              <Button type="button" size="lg" className="w-full whitespace-nowrap" onClick={handleLogout} icon={LogOut}>
                {m.sidebarLogout}
              </Button>
            </div>
          </CardContent>
        </Card>
      </AuthSurface>
    );
  }

  return (
    <AuthSurface brand={brand} title={m.passwordTitle}>
      <Card>
        <CardHeader>
          <CardTitle>{m.passwordTitle}</CardTitle>
          <p className="text-sm leading-6 text-fg-muted">{m.passwordSubtitle}</p>
        </CardHeader>
        <CardContent>
          <form className="space-y-block" onSubmit={handleSubmit} noValidate>
            <CombinedBanner
              items={[
                { id: "error", severity: "danger", children: form.error },
                { id: "rule", severity: "info", children: m.passwordRule },
              ]}
            />
            {/* パスワードの変更も画面の唯一の作業なので lg（#613）。未入力は送信時に検証する（noValidate）。 */}
            <PasswordChangeFields form={form} messages={messages} size="lg" />
            <div className="border-t border-border pt-block">
              <div className="grid gap-action sm:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
                <Button
                  size="lg"
                  className="w-full whitespace-nowrap"
                  disabled={form.busy}
                  type="button"
                  variant="secondary"
                  onClick={handleLeavePasswordChange}
                  icon={ArrowLeft}
                >
                  {auth.user?.force_password_change ? m.passwordBackToLogin : m.passwordBack}
                </Button>
                <Button size="lg" className="w-full whitespace-nowrap" loading={form.busy} type="submit" icon={KeyRound}>
                  {m.passwordSubmit}
                </Button>
              </div>
            </div>
          </form>
        </CardContent>
      </Card>
    </AuthSurface>
  );
}

export type ForbiddenPageProps = Pick<AuthPageProps, "brand" | "entryRoute" | "messages">;

/** 権限なし（NL2SQL から移設。#220）。403 の request ID を location.state から表示する。 */
export function ForbiddenPage({ brand, entryRoute, messages }: ForbiddenPageProps) {
  const m = { ...AUTH_MESSAGES, ...messages };
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const requestId = (location.state as { requestId?: unknown } | null)?.requestId;
  return (
    <AuthSurface brand={brand} title={m.forbiddenTitle}>
      <Card>
        <CardHeader>
          <CardTitle>{m.forbiddenTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <Banner severity="warning">
            <div className="space-y-text"><p>{m.forbiddenDescription}</p>
            {typeof requestId === "string" && requestId ? (
              <p className="break-all text-xs text-fg-muted">
                {m.requestId}: <code>{requestId}</code>
              </p>
            ) : null}</div>
          </Banner>
          <Button icon={ArrowRight} type="button" className="w-full" onClick={() => navigate(entryRoute(auth.hasPermission), { replace: true })}>
            {m.forbiddenBack}
          </Button>
        </CardContent>
      </Card>
    </AuthSurface>
  );
}
