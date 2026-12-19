// 各製品自身の依存と Vite 設定を使用する。ブラウザーで API を差し替えない。
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const local = (file) => pathToFileURL(resolve(file));
const require = createRequire(local("package.json"));
const { AxeBuilder } = require("@axe-core/playwright");
const { chromium, firefox, expect: baseExpect } = require("@playwright/test");
const engine = process.env.BOUNDARY_ENGINE ?? "chromium";
if (engine !== "chromium" && engine !== "firefox") throw new Error("未対応のブラウザーです");
const desktop = { width: 1440, height: 960 };
const mobile = { width: 375, height: 812 };
const expect = baseExpect.configure({ timeout: 30000 });
const { build, preview } = await import(local("node_modules/vite/dist/node/index.js"));
const { check, peerReady } = await import(local("e2e/oracle.browser.mjs"));
// 開発サーバーによる依存の再最適化や再読込が操作に割り込まないようにする。
const config = {
  build: { outDir: resolve(process.env.BOUNDARY_DIR, "dist") },
  preview: {
    host: "127.0.0.1",
    port: 0,
    proxy: { "/api": { target: process.env.BACKEND_URL, changeOrigin: true } },
  },
  envFile: false,
  logLevel: "error",
};
// 既存の nightly と同じ WCAG 2.x A・AA の重大な違反を確認する。
// 失敗時も DOM や利用者情報を出さず、規則と件数だけを残す。
async function inspectMobile(page, stage) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  const blocking = result.violations
    .filter(({ impact }) => impact === "serious" || impact === "critical")
    .map(({ id, impact, nodes }) => ({ id, impact, count: nodes.length }));
  expect(result.passes.length).toBeGreaterThan(0);
  expect(blocking, engine + " " + stage).toEqual([]);
  console.log(engine, stage, "375px axe 完了");
}

await build(config);
const server = await preview(config);
let browser;
try {
  const baseURL = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await (engine === "firefox" ? firefox : chromium).launch();
  async function login(user, inspect = false) {
    const context = await browser.newContext({
      baseURL,
      locale: "ja-JP",
      viewport: inspect ? mobile : desktop,
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    await page.goto("/");
    const id = page.getByLabel("ログインユーザー ID");
    if (inspect) {
      await expect(id).toBeVisible();
      await inspectMobile(page, "ログイン");
    }
    await id.fill("test-" + user);
    await page.getByLabel("パスワード").fill(process.env.BOUNDARY_PASSWORD);
    await page.getByRole("button", { name: "ログイン" }).click();
    await page.waitForURL((url) => !url.pathname.endsWith("/login"));
    await expect(id).toHaveCount(0);
    expect((await page.request.get("/api/auth/me")).status()).toBe(200);
    if (inspect) {
      await peerReady?.(page);
      await expect(page.getByRole("main")).toBeVisible();
      await inspectMobile(page, "ログイン後");
      await page.setViewportSize(desktop);
    }
    await expect(page.getByTestId("sidebar-account")).toBeVisible();
    return page;
  }
  async function shot(page, name) {
    await expect(page.locator('input[type="password"]:visible')).toHaveCount(0);
    await page.screenshot({
      path: resolve(process.env.BROWSER_OUTPUT, name + ".png"),
      animations: "disabled",
    });
  }

  const peer = await login("peer", true);
  await peer.reload();
  await peerReady?.(peer);
  await expect(peer.getByTestId("sidebar-account")).toBeVisible();
  await peer.getByTestId("sidebar-account").press("Enter");
  const old = await peer.context().cookies();
  await peer.getByRole("menuitem", { name: "ログアウト" }).click();
  await expect(peer).toHaveURL(/\/login$/);
  await peer.context().addCookies(old);
  expect((await peer.request.get("/api/auth/me")).status()).toBe(401);
  await peer.goto("/");
  await expect(peer.getByLabel("ログインユーザー ID")).toBeVisible();
  await peer.context().close();
  const page = await login("reader");
  await check({ page, context: page.context(), login, baseURL, dir: process.env.BOUNDARY_DIR, expect, shot });
  // 別セッションから権限を失った後、表示済みの URL と API の両方を再検査する。
  const target = await login("peer");
  const admin = await login("admin");
  const users = "/api/security/users";
  expect((await target.request.get(users)).status()).toBe(403);
  const list = await admin.request.get(users);
  expect(list.status()).toBe(200);
  const account = (await list.json()).data.find((user) => user.login_user_id === "test-peer");
  const csrf = (await admin.context().cookies()).find((cookie) => cookie.name === "pr_csrf");
  const response = await admin.request.post(users + "/" + account.user_uuid + "/disable", {
    data: { version: account.version },
    headers: { "X-CSRF-Token": csrf.value },
  });
  expect(response.status()).toBe(200);
  expect((await target.request.get("/api/auth/me")).status()).toBe(401);
  await target.reload();
  await expect(target.getByLabel("ログインユーザー ID")).toBeVisible();
  expect((await admin.request.get(users)).status()).toBe(200);
  console.log("ブラウザーの検査が完了しました");
} finally {
  await browser?.close();
  await server.close();
}
