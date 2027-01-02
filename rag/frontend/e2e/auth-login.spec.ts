import { expect, test, type Page, type Route } from "./fixtures/test";

import {
  ALL_PERMISSION_CODES,
  apiEnvelope,
  dbUser,
  expectNoPageOverflow,
  mockDatabaseReady,
  type CurrentUserPayload,
  expandSidebarSections,
  openSidebarNav,
} from "./_helpers";
import { expiredLoginState, loginAgain, ONLY_EXPIRED_LOGIN } from "../../../platform/packages/ui/e2e/session-expired-scenario";

// 共通認証のログイン・パスワード変更・セッション切れ（#214）。
// DB ユーザーでログインし、失敗・強制パスワード変更・401 で画面を残したままログインし直す流れ（#7944）を確かめる。

const unauthorized = { data: null, error_messages: ["ログインしてください。"], warning_messages: [], error_code: "SECURITY_AUTHENTICATION_REQUIRED" };

/** ログイン状態を持つ `/api/auth/*` の mock。null は未ログイン（me が 401）。 */
async function mockAuthApi(page: Page, initial: CurrentUserPayload | null) {
  const state = {
    current: initial,
    loginCalls: [] as Record<string, unknown>[],
    passwordCalls: [] as { body: Record<string, unknown>; csrf: string | null }[],
    logoutCalls: 0,
  };
  await page.route("**/api/auth/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/auth/me") {
      await (state.current
        ? route.fulfill({ json: apiEnvelope(state.current) })
        : route.fulfill({ status: 401, json: unauthorized }));
      return;
    }
    if (path === "/api/auth/login") {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.loginCalls.push(body);
      if (body.password === "TooMany!123") {
        // 試行の回数の上限（#1087）。backend は 429 と Retry-After を返す。
        await route.fulfill({
          status: 429,
          headers: { "Retry-After": "900", "X-Request-ID": "login-rate-limited" },
          json: {
            data: null,
            error_messages: ["ログインの試行が多すぎます。しばらく待ってから、もう一度お試しください。"],
            warning_messages: [],
            error_code: "SECURITY_RATE_LIMITED",
          },
        });
        return;
      }
      if (body.password === "WrongPass!123") {
        await route.fulfill({
          status: 401,
          json: {
            data: null,
            error_messages: ["ログインユーザー ID またはパスワードを確認してください。"],
            warning_messages: [],
            error_code: "SECURITY_LOGIN_FAILED",
          },
        });
        return;
      }
      state.current = loginTarget(String(body.login_user_id));
      await route.fulfill({ json: apiEnvelope(state.current) });
      return;
    }
    if (path === "/api/auth/password/change") {
      state.passwordCalls.push({
        body: request.postDataJSON() as Record<string, unknown>,
        csrf: request.headers()["x-csrf-token"] ?? null,
      });
      // 変更後はセッションを失効させ、新しいパスワードでのログインを求める。
      state.current = null;
      await route.fulfill({ json: apiEnvelope({ changed: true }) });
      return;
    }
    if (path === "/api/auth/logout") {
      state.logoutCalls += 1;
      state.current = null;
      await route.fulfill({ json: apiEnvelope({ logged_out: true }) });
      return;
    }
    await route.fulfill({ status: 404, json: unauthorized });
  });
  return state;
}

function loginTarget(loginUserId: string): CurrentUserPayload {
  if (loginUserId === "first.user") {
    return dbUser({
      login_user_id: "first.user",
      display_name: "初回 利用者",
      force_password_change: true,
      permissions: ["menu.search"],
    });
  }
  return dbUser({
    login_user_id: loginUserId,
    display_name: "管理 太郎",
    role_codes: ["RAG_ADMIN"],
    permissions: ALL_PERMISSION_CODES,
    allowed_search_answer_profile_ids: null,
    allowed_knowledge_base_ids: null,
  });
}

test.beforeEach(async ({ page }) => {
  // 未モックの API はログインを求めない 200 の空応答にし、画面の描画だけを確かめる。
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: { data: null, error_messages: [], warning_messages: [] } })
  );
  await mockDatabaseReady(page);
});

test("未ログインで開くとログイン画面へ移り、DB ユーザーでログインすると元の画面を開く", async ({ page }) => {
  const auth = await mockAuthApi(page, null);

  await page.goto("/file-list?status=ERROR");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "システムにログイン" })).toBeVisible();
  // wordmark は RAG。
  await expect(page.getByText("Production Ready", { exact: true })).toBeVisible();
  await expect(page.getByText("RAG", { exact: true })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "サイドナビゲーション" })).toHaveCount(0);
  await expectNoPageOverflow(page);

  await page.getByLabel("ログインユーザー ID").fill("admin.user");
  await page.getByLabel("パスワード").fill("CorrectPass!123");
  await page.getByRole("button", { name: "ログイン" }).click();

  await expect(page).toHaveURL(/\/file-list\?status=ERROR$/);
  expect(auth.loginCalls).toEqual([{ login_user_id: "admin.user", password: "CorrectPass!123" }]);
  await openSidebarNav(page);
});

test("ログイン失敗は入力ミスの文言だけを出し、ログイン画面に留まる", async ({ page }) => {
  const auth = await mockAuthApi(page, null);

  await page.goto("/login");
  // 未入力の送信は API を呼ばずに案内する。
  await page.getByRole("button", { name: "ログイン" }).click();
  await expect(page.getByText("ログインユーザー ID とパスワードを入力してください。")).toBeVisible();
  expect(auth.loginCalls).toHaveLength(0);

  await page.getByLabel("ログインユーザー ID").fill("admin.user");
  await page.getByLabel("パスワード").fill("WrongPass!123");
  await page.getByRole("button", { name: "ログイン" }).click();

  await expect(page.getByText("ログインユーザー ID またはパスワードを確認してください。")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("ログインユーザー ID")).toHaveValue("admin.user");
});

// desktop と mobile（375px）の project で実行する。
test("ログインの試行が多すぎるときは 429 の文をそのまま出し、再送しない", async ({ page }) => {
  const auth = await mockAuthApi(page, null);

  await page.goto("/login");
  await page.getByLabel("ログインユーザー ID").fill("system_admin");
  await page.getByLabel("パスワード").fill("TooMany!123");
  await page.getByRole("button", { name: "ログイン" }).click();

  const error = page.getByText("ログインの試行が多すぎます。しばらく待ってから、もう一度お試しください。", { exact: true });
  await expect(error).toBeVisible();
  await expect(error).not.toContainText("login-rate-limited");
  await expect(page).toHaveURL(/\/login$/);
  expect(auth.loginCalls).toHaveLength(1);
  await expectNoPageOverflow(page);
});

test("初回ログインは強制パスワード変更へ移り、変更後は CSRF 付きで送ってログインへ戻る", async ({
  page,
  context,
  baseURL,
}) => {
  const auth = await mockAuthApi(page, null);
  await context.addCookies([{ name: "pr_csrf", value: "csrf-e2e-token", url: baseURL ?? "http://127.0.0.1:3100" }]);

  await page.goto("/login");
  await page.getByLabel("ログインユーザー ID").fill("first.user");
  await page.getByLabel("パスワード").fill("TemporaryPass!123");
  await page.getByRole("button", { name: "ログイン" }).click();

  await expect(page).toHaveURL(/\/password\/change$/);
  await expect(page.getByRole("heading", { name: "パスワードの変更" })).toBeVisible();
  await expect(page.getByRole("button", { name: "ログインへ戻る" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "サイドナビゲーション" })).toHaveCount(0);
  // 強制変更中は他の画面を開いてもパスワード変更へ戻す。
  await page.goto("/search");
  await expect(page).toHaveURL(/\/password\/change$/);
  await expectNoPageOverflow(page);

  await page.getByLabel("現在のパスワード").fill("TemporaryPass!123");
  await page.locator("#auth-password-new").fill("IndependentPass!456");
  await page.getByLabel("新しいパスワード（確認）").fill("IndependentPass!456");
  await page.getByRole("button", { name: "パスワードを変更" }).click();

  await expect(page.getByText("パスワードを変更しました。新しいパスワードでログインしてください。")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect(auth.passwordCalls).toEqual([
    {
      body: { current_password: "TemporaryPass!123", new_password: "IndependentPass!456" },
      csrf: "csrf-e2e-token",
    },
  ]);
});

test("ログインとパスワード変更の送信中はボタンの loading だけを出し、経過時間を出さない（#5495）", { tag: "@responsive" }, async ({
  page,
}, testInfo) => {
  await mockAuthApi(page, null);
  // 応答を遅らせ、送信中の画面を確かめる（後に登録した route が先に呼ばれる）。
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/auth\/(login|password\/change)$/, async (route) => {
    await held;
    await route.fallback();
  });

  await page.goto("/login");
  await page.getByLabel("ログインユーザー ID").fill("first.user");
  await page.getByLabel("パスワード").fill("TemporaryPass!123");
  const login = page.getByRole("button", { name: "ログイン" });
  await login.click();
  await expect(login).toBeDisabled();
  await page.waitForTimeout(1200);
  await expect(page.getByText("経過時間")).toHaveCount(0);
  await expect(page.locator('[data-testid="auth-login-processing"]')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("login-busy.png") });
  release();

  await expect(page).toHaveURL(/\/password\/change$/);
  let releaseChange = () => {};
  const heldChange = new Promise<void>((resolve) => (releaseChange = resolve));
  await page.unroute(/\/api\/auth\/(login|password\/change)$/);
  await page.route(/\/api\/auth\/password\/change$/, async (route) => {
    await heldChange;
    await route.fallback();
  });
  await page.getByLabel("現在のパスワード").fill("TemporaryPass!123");
  await page.locator("#auth-password-new").fill("IndependentPass!456");
  await page.getByLabel("新しいパスワード（確認）").fill("IndependentPass!456");
  const change = page.getByRole("button", { name: "パスワードを変更" });
  await change.click();
  await expect(change).toBeDisabled();
  await page.waitForTimeout(1200);
  await expect(page.getByText("経過時間")).toHaveCount(0);
  await expect(page.locator('[data-testid="auth-password-processing"]')).toHaveCount(0);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("password-busy.png") });
  releaseChange();
  await expect(page).toHaveURL(/\/login$/);
});

test("ログイン中に API が 401 を返したら、URL を変えずにログイン画面を出し、ログインし直すと続きを開く（#7944）", async ({ page }) => {
  await mockAuthApi(page, loginTarget("admin.user"));
  let expired = false;
  await page.route("**/api/documents**", (route) =>
    expired
      ? route.fulfill({ status: 401, json: unauthorized })
      : route.fulfill({
          json: apiEnvelope({ items: [], total: 0, limit: 50, offset: 0, has_next: false }),
        })
  );

  await page.goto("/settings/appearance");
  const sidebar = await openSidebarNav(page);
  // 文書インデックスは既定で閉じている「ナレッジ構築」にある（#1563）。
  await expandSidebarSections(sidebar, "ナレッジ構築");

  expired = true;
  await sidebar.getByRole("link", { name: "文書インデックス" }).click();

  expect(await expiredLoginState(page)).toEqual(ONLY_EXPIRED_LOGIN);
  await expect(page).toHaveURL(/\/file-list$/);
  expired = false;
  await loginAgain(page, "admin.user", "CorrectPass!123");
  // 401 で取得できなかった一覧を取り直す。
  await expect(page.getByRole("heading", { name: "文書インデックス", level: 1 })).toBeVisible();
  await expect(page.getByText("ログインの期限が切れたため、完了できませんでした。もう一度お試しください。")).toHaveCount(0);
});

for (const next of ["同じ利用者", "別の利用者"] as const) {
  test(`ナレッジベースの作成中に期限が切れた後の${next}のログイン（#7944）`, { tag: "@responsive" }, async ({ page }) => {
    await mockAuthApi(page, loginTarget("admin.user"));
    let expired = false;
    const created: unknown[] = [];
    await page.route("**/api/knowledge-bases", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      if (expired) return route.fulfill({ status: 401, json: unauthorized });
      created.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, json: apiEnvelope({ id: "kb-new", name: "合成の名前" }) });
    });
    await page.goto("/knowledge-bases?id=new");
    const name = page.getByTestId("knowledge-base-form").locator("input").first();
    const description = page.getByTestId("knowledge-base-form").locator("textarea").first();
    await name.fill("合成の名前");
    await description.fill("合成の説明");
    const create = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "作成", exact: true });

    expired = true;
    await create.click();
    expect(await expiredLoginState(page)).toEqual(ONLY_EXPIRED_LOGIN);
    await expect(name).toBeHidden();
    await expectNoPageOverflow(page);
    await expect(page).toHaveURL(/\/knowledge-bases\?id=new$/);

    expired = false;
    if (next === "別の利用者") {
      await page.route("**/api/auth/login", (route) =>
        route.fulfill({ json: apiEnvelope({ ...loginTarget("other.user"), user_uuid: "other-user" }) })
      );
      await loginAgain(page, "other.user", "CorrectPass!123");
      // 前の利用者の画面・URL・下書きを渡さない（#7708）。
      await expect(page).not.toHaveURL(/knowledge-bases/);
      await page.goto("/knowledge-bases?id=new");
      await expect(name).toHaveValue("");
      expect(created).toEqual([]);
      return;
    }
    await loginAgain(page, "admin.user", "CorrectPass!123");
    await expect(name).toBeVisible();
    await expect(name).toHaveValue("合成の名前");
    await expect(description).toHaveValue("合成の説明");
    // 保存できなかった理由が、ログインし直した後の画面に残っても通じる文で出る。
    await expect(page.getByText("ログインの期限が切れたため、完了できませんでした。もう一度お試しください。").first()).toBeVisible();
    await expect(page.getByText(unauthorized.error_messages[0])).toHaveCount(0);
    // 自動では送り直さない。押すと 1 回だけ保存する。
    expect(created).toEqual([]);
    await create.click();
    await expect(page).toHaveURL(/\/knowledge-bases\/kb-new$/);
    expect(created).toEqual([expect.objectContaining({ name: "合成の名前", description: "合成の説明" })]);
  });
}

test("起動時のログインの確認が 503 ならログイン画面へ移さず、再試行で元の画面を開く（#1061）", { tag: "@responsive" }, async ({ page }) => {
  await mockAuthApi(page, loginTarget("admin.user"));
  let unavailable = true;
  // mockAuthApi の後に登録した route が優先される。
  await page.route("**/api/auth/me", (route) =>
    unavailable
      ? route.fulfill({
          status: 503,
          json: { data: null, error_messages: ["一時的に利用できません。"], warning_messages: [] },
        })
      : route.fallback()
  );

  await page.goto("/settings/appearance");
  const error = page.getByTestId("auth-session-error");
  await expect(error).toContainText("ログインの状態を確認できませんでした。");
  await expect(error).toContainText("一時的に利用できません。");
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await expectNoPageOverflow(page);
  // AppShell の外で画面にこの失敗しか無いので、領域の帯ではなく画面全体の形（中央寄せ・24px のアイコン）で出す。
  // 「詳細」は閉じていて、開くと枠の中に左揃えで並ぶ（messaging.md §3.6。#5929）。
  const alert = error.getByRole("alert");
  await expect(alert).toHaveAttribute("data-failure-layout", "page");
  await expect(alert).toHaveCSS("text-align", "center");
  await expect(alert.locator("svg").first()).toHaveAttribute("width", "24");
  const details = alert.locator("details");
  await expect(details).not.toHaveAttribute("open", "");
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  await expect(details).toContainText("503");
  await expect(details.locator("dl")).toHaveCSS("text-align", "left");
  await expectNoPageOverflow(page);

  unavailable = false;
  await error.getByRole("button", { name: "再試行" }).click();
  await expect(page.getByRole("heading", { name: "外観と証明書", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/appearance$/);
});

test("アカウントの欄からアカウントの画面を開き、タブを切り替えてパスワードを変える（#1873）", { tag: "@responsive" }, async ({
  page,
  context,
  baseURL,
}) => {
  const auth = await mockAuthApi(page, loginTarget("admin.user"));
  await context.addCookies([{ name: "pr_csrf", value: "csrf-e2e-token", url: baseURL ?? "http://127.0.0.1:3100" }]);

  await page.goto("/settings/appearance");
  // 375px ではナビがドロワー（#367）。開いて文言付きの操作を使う。
  const sidebar = await openSidebarNav(page);
  // アカウント欄の 1 行目はログイン ID。表示名はほかの画面で使い、アカウント欄には出さない（#1696）。
  await expect(sidebar.getByText("admin.user", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("管理 太郎")).toHaveCount(0);
  // 個人の操作（API キー・パスワード変更）はサイドナビの行に出さず、欄のメニューからアカウントの画面へ移る（#4724）。
  await expect(sidebar.getByRole("button", { name: "パスワード変更" })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: "API キー" })).toHaveCount(0);
  const accountMenuButton = sidebar.getByRole("button", { name: /^アカウントのメニュー admin\.user/ });
  expect((await accountMenuButton.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await accountMenuButton.click();
  await page.getByRole("menuitem", { name: "アカウント" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "アカウント", level: 1 })).toBeVisible();
  await expect(page.getByText("admin.user（ロール: ")).toBeVisible();
  // 375px のドロワーは押すと閉じて移る。開き直すと欄が現在地。
  const reopened = await openSidebarNav(page);
  await expect(reopened.getByTestId("sidebar-account")).toHaveAttribute("aria-current", "page");
  if (await page.getByTestId("nav-drawer-trigger").isVisible()) await page.keyboard.press("Escape");

  // タブ（API キー / パスワード変更 / 回答の書き方）は ← → / Home / End で移り、URL に残す。最後のタブは RAG だけ（#7304）。
  await page.route("**/api/account/answer-style", (route) =>
    route.fulfill({
      json: apiEnvelope({ enabled: false, text: "", edited: false, updated_at: null, version: 1, max_chars: 500, questions_per_update: 10 }),
    })
  );
  const apiKeysTab = page.getByRole("tab", { name: "API キー" });
  const passwordTab = page.getByRole("tab", { name: "パスワード変更" });
  await expect(apiKeysTab).toHaveAttribute("aria-selected", "true");
  await apiKeysTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(passwordTab).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\/account\?tab=password$/);
  await page.keyboard.press("Home");
  await expect(apiKeysTab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(page.getByRole("tab", { name: "回答の書き方" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(passwordTab).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(page.getByRole("tab", { name: "パスワード変更" })).toHaveAttribute("aria-selected", "true");
  await expectNoPageOverflow(page);

  // パスワードの変更は CSRF 付きで送り、新しいパスワードでのログインへ移る。
  await page.getByLabel("現在のパスワード").fill("Current!Pass123");
  await page.locator("#auth-password-new").fill("NewPass!Word456");
  await page.getByLabel("新しいパスワード（確認）").fill("NewPass!Word456");
  await page.getByTestId("account-password-submit").click();
  await expect(page).toHaveURL(/\/login$/);
  expect(auth.passwordCalls).toHaveLength(1);
  expect(auth.passwordCalls[0].body).toEqual({ current_password: "Current!Pass123", new_password: "NewPass!Word456" });
  expect(auth.passwordCalls[0].csrf).toBe("csrf-e2e-token");
});

test("アカウント欄のログアウト。次の利用者のログインでは前の画面を開かない（#7708）", async ({ page }) => {
  const auth = await mockAuthApi(page, loginTarget("admin.user"));

  await page.goto("/settings/appearance");
  const sidebar = await openSidebarNav(page);
  // ログアウトの行は常時は出さず、欄のメニューの中にある（#4724）。
  await expect(sidebar.getByRole("button", { name: "ログアウト" })).toHaveCount(0);
  await sidebar.getByTestId("sidebar-account").click();
  await page.getByRole("menuitem", { name: "ログアウト" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(auth.logoutCalls).toBe(1);

  await page.getByLabel("ログインユーザー ID").fill("admin.user");
  await page.getByLabel("パスワード").fill("CorrectPass!123");
  await page.getByRole("button", { name: "ログイン" }).click();
  await expect(page).toHaveURL(/\/chat$/);
});

test("利用者のメニューは欄の上に開き、外のクリックと Esc で閉じ、キーボードで操作できる（#4724）", { tag: "@responsive" }, async ({ page }) => {
  await mockAuthApi(page, loginTarget("admin.user"));

  await page.goto("/settings/appearance");
  const sidebar = await openSidebarNav(page);
  const trigger = sidebar.getByTestId("sidebar-account");
  const menu = page.getByRole("menu", { name: "アカウントのメニュー admin.user" });
  await expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(menu).toHaveAttribute("data-floating-menu-placement", "top");
  await expect(menu.getByRole("menuitem")).toHaveText(["アカウント", "ログアウト"]);
  const [menuBox, triggerBox] = await Promise.all([menu.boundingBox(), trigger.boundingBox()]);
  expect((menuBox?.y ?? 0) + (menuBox?.height ?? 0)).toBeLessThanOrEqual((triggerBox?.y ?? 0) + 0.5);
  await expect(menu.getByRole("menuitem", { name: "アカウント" })).toBeFocused();
  await expectNoPageOverflow(page);

  // ↓ で次へ、Esc で閉じてボタンへ戻す（375px のドロワーは開いたまま）。
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "ログアウト" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  // Enter で開き直す。外を押すと閉じる。
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await sidebar.getByRole("navigation").first().click({ position: { x: 4, y: 4 } });
  await expect(menu).toHaveCount(0);
});

test("ログイン画面の「パスワードを忘れた場合」は管理者への依頼を案内する（#1873。メールの送信は無い）", { tag: "@responsive" }, async ({ page }) => {
  await mockAuthApi(page, null);

  await page.goto("/login");
  const help = page.getByTestId("auth-login-forgot-password-help");
  await expect(help).toBeHidden();
  await page.getByText("パスワードを忘れた場合").click();
  await expect(help).toBeVisible();
  await expect(help).toContainText("管理者にパスワードのリセット（一時パスワードの発行）を依頼してください。");
  await expectNoPageOverflow(page);
});

/** 修正前（#1644）のアカウント欄の名前・ロールの行の高さ（px）。欄を今より高くしない。 */
const ACCOUNT_ROW_HEIGHT_BEFORE = 50;

/** アカウント欄（名前とロールの 2 行）の各行の行数・省略・サイドナビの内側に収まるかを測る。 */
async function measureAccountFooter(page: Page) {
  return page.getByTestId("sidebar-account").evaluate((row) => {
    const sidebar = row.closest("aside")!.getBoundingClientRect();
    const footer = row.closest("aside > div")!.getBoundingClientRect();
    const lines = Array.from(row.querySelectorAll<HTMLElement>("[title]")).map((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      // 見える文字（読み上げだけの sr-only を除く）。
      const visible = Array.from(element.childNodes)
        .filter((node) => !(node instanceof HTMLElement && node.classList.contains("sr-only")))
        .map((node) => node.textContent)
        .join("");
      return {
        text: visible,
        title: element.getAttribute("title"),
        lines: Math.round(rect.height / Number.parseFloat(style.lineHeight)),
        truncated: element.scrollWidth > element.clientWidth + 1,
        ellipsis: style.textOverflow === "ellipsis",
        insideSidebar: rect.left >= sidebar.left && rect.right <= sidebar.right + 0.5,
      };
    });
    return { height: row.getBoundingClientRect().height, footerHeight: footer.height, lines };
  });
}

/** アカウント欄の操作（ログアウトなど）と名前の行が、サイドナビの右端からはみ出していないか。 */
async function expectAccountFooterInsideSidebar(page: Page) {
  const overflow = await page.getByRole("complementary", { name: "サイドナビゲーション" }).evaluate((sidebar) => {
    const right = sidebar.getBoundingClientRect().right;
    const footer = sidebar.querySelector(":scope > div:last-child")!;
    return Array.from(footer.querySelectorAll("button, [data-testid='sidebar-account']")).map(
      (element) => element.getBoundingClientRect().right - right
    );
  });
  for (const value of overflow) expect(value).toBeLessThanOrEqual(0.5);
}

for (const theme of ["light", "dark"] as const) {
  test(`アカウント欄はログイン ID とロールの表示名を 1 行ずつ出し、長い行だけ省略記号で切って title に全文を出す（${theme}。#1644・#1696）`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    // 外観の選好（共有 UI の ui-store が保存する値）を読み込みの前に入れておく。
    await page.addInitScript((value) => {
      window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
    }, theme);
    const user = (loginUserId: string, displayName: string, roles: [code: string, name: string][]) =>
      dbUser({
        login_user_id: loginUserId,
        display_name: displayName,
        role_codes: roles.map(([code]) => code),
        role_display_names: roles.map(([, name]) => name),
        is_system_admin: true,
        permissions: ALL_PERMISSION_CODES,
        allowed_search_answer_profile_ids: null,
        allowed_knowledge_base_ids: null,
      });
    // 構成のシステム管理者: 1 行目はログイン ID（表示名「システム管理者」ではない。#1696）、2 行目はロールの表示名（code ではない）。
    const auth = await mockAuthApi(page, user("system_admin", "システム管理者", [["SYSTEM_ADMIN", "システム管理者"]]));

    await page.goto("/settings/appearance");
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(theme === "dark");
    const sidebar = await openSidebarNav(page);
    await expect(sidebar.getByText("system_admin", { exact: true })).toBeVisible();
    await expect(sidebar.getByText("システム管理者", { exact: true })).toBeVisible();
    await expect(sidebar.getByRole("status", { name: "ログイン省略" })).toHaveCount(0);
    // ロールの code（SYSTEM_ADMIN）は出さない。
    await expect(sidebar.getByText(/SYSTEM_ADMIN/)).toHaveCount(0);
    const short = await measureAccountFooter(page);
    await page.getByTestId("sidebar-account").screenshot({ path: testInfo.outputPath(`sidebar-account-login-id-${theme}.png`) });
    expect(short.lines).toEqual([
      expect.objectContaining({ text: "system_admin", title: "system_admin", lines: 1, truncated: false, insideSidebar: true }),
      expect.objectContaining({ text: "システム管理者", title: "ロール: システム管理者", lines: 1, truncated: false, insideSidebar: true }),
    ]);
    // 読み上げはロールの行も「ロール: …」の全文。
    await expect(page.getByTestId("sidebar-account")).toContainText("ロール: システム管理者");
    // 欄は修正前より高くしない。
    expect(short.height).toBeLessThanOrEqual(ACCOUNT_ROW_HEIGHT_BEFORE);
    await expectAccountFooterInsideSidebar(page);

    // 1 行に入らない名前・ロールは折り返さず、各行の末尾を省略記号で切る。全文は title と DOM の文字（読み上げ）に残り、
    // 欄の高さは変わらず、右へはみ出さない。複数のロールは表示名を「、」でつなぐ。
    // 1 行目はログイン ID。表示名（長い日本語の名前）はアカウント欄に出さない（#1696）。
    const longDisplayName = "山田 太郎 ナレッジベース運用責任者 品質評価と監査の担当 第二事業部";
    const longName = "yamada.taro.knowledge-base-operations-lead.quality-audit.div2";
    const longRoles: [string, string][] = [
      ["SYSTEM_ADMIN", "システム管理者"],
      ["RAG_KNOWLEDGE_ADMIN", "ナレッジベース管理者"],
      ["RAG_EVALUATION_REVIEWER", "品質評価の確認者"],
    ];
    auth.current = user(longName, longDisplayName, longRoles);
    await page.reload();
    const reloaded = await openSidebarNav(page);
    await expect(reloaded.getByText(longName, { exact: true })).toBeVisible();
    await expect(reloaded.getByText(longDisplayName)).toHaveCount(0);
    const long = await measureAccountFooter(page);
    const longRoleNames = "システム管理者、ナレッジベース管理者、品質評価の確認者";
    expect(long.lines).toEqual([
      { text: longName, title: longName, lines: 1, truncated: true, ellipsis: true, insideSidebar: true },
      { text: longRoleNames, title: `ロール: ${longRoleNames}`, lines: 1, truncated: true, ellipsis: true, insideSidebar: true },
    ]);
    expect(Math.abs(long.height - short.height)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(long.footerHeight - short.footerHeight)).toBeLessThanOrEqual(0.5);
    await expectAccountFooterInsideSidebar(page);
    await expectNoPageOverflow(page);

    if (!(await page.getByTestId("nav-drawer-trigger").isVisible())) {
      // 折りたたみ（アイコンだけ）のサイドナビは名前を出さず（アイコンのボタンだけ。#4724）、操作はアイコンの列に収まる。
      await reloaded.getByRole("button", { name: "サイドバーを折りたたむ" }).click();
      await expect(reloaded).toHaveAttribute("data-state", "collapsed");
      await expect(reloaded.getByTestId("sidebar-account")).toHaveAttribute("aria-label", `アカウントのメニュー ${longName}`);
      await expect(reloaded.getByText(longRoleNames)).toHaveCount(0);
      await expectAccountFooterInsideSidebar(page);
      // 折りたたみ時もアイコンを押すと同じメニューが開き、ログアウトのアイコンの行は無い。
      await expect(reloaded.getByRole("button", { name: "ログアウト" })).toHaveCount(0);
      await reloaded.getByTestId("sidebar-account").click();
      await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["アカウント", "ログアウト"]);
      await page.keyboard.press("Escape");
    }
  });
}

test("ローカル DEBUG はログインせずに全画面を使え、アカウント欄には利用者名とロールを表示する（#6901）", { tag: "@responsive" }, async ({ page }) => {
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: apiEnvelope({
        ...dbUser({
          user_uuid: "00000000-0000-0000-0000-000000000000",
          login_user_id: "local",
          display_name: "ローカル利用者",
          role_codes: ["SYSTEM_ADMIN"],
          role_display_names: ["システム管理者"],
          is_system_admin: true,
          permissions: ALL_PERMISSION_CODES,
          allowed_search_answer_profile_ids: null,
          allowed_knowledge_base_ids: null,
          password_change_allowed: false,
        }),
        debug_mode: true,
      }),
    })
  );

  // `/` はナビの並びで最初に開ける画面（チャット。#399 でナビの先頭をチャットにした）へ。
  await page.goto("/");
  await expect(page).toHaveURL(/\/chat$/);
  const sidebar = await openSidebarNav(page);
  await expect(sidebar.getByText("ローカル利用者")).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-account").getByText("システム管理者", { exact: true })).toBeVisible();
  await expect(sidebar.getByRole("status", { name: "ログイン省略" })).toHaveCount(0);
  await expect(sidebar.getByText("ログイン省略")).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: "ログアウト" })).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: "パスワード変更" })).toHaveCount(0);
  // メニューは「アカウント」だけ（#4724）。
  await sidebar.getByTestId("sidebar-account").click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["アカウント"]);
  await expect(page.getByRole("menu")).toHaveAttribute("data-floating-menu-placement", "top");
  await page.keyboard.press("Escape");
  // アカウントの画面のパスワード変更のタブは、ローカルの認証ではパスワードを使わない説明だけ（#1873）。
  await page.goto("/account?tab=password");
  await expect(page.getByText("ローカルの認証（ログインの省略）ではパスワードを使いません。")).toBeVisible();
  await expect(page.getByLabel("現在のパスワード")).toHaveCount(0);

  // ログイン画面を開いても既定の入口（チャット）へ戻す。
  await page.goto("/login");
  await expect(page).toHaveURL(/\/chat$/);
});
