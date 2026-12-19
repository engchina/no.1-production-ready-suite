// 各製品自身の依存と Vite 設定を使用する。ブラウザーで API を差し替えない。
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const local = (file) => pathToFileURL(resolve(file));
const require = createRequire(local("package.json"));
const { chromium, expect: baseExpect } = require("@playwright/test");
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
await build(config);
const server = await preview(config);
let browser;
try {
  const baseURL = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch();
  async function login(user) {
    const context = await browser.newContext({
      baseURL,
      locale: "ja-JP",
      viewport: { width: 1440, height: 960 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    await page.goto("/");
    const id = page.getByLabel("ログインユーザー ID");
    await id.fill("test-" + user);
    await page.getByLabel("パスワード").fill(process.env.BOUNDARY_PASSWORD);
    await page.getByRole("button", { name: "ログイン" }).click();
    await page.waitForURL((url) => !url.pathname.endsWith("/login"));
    await expect(id).toHaveCount(0);
    expect((await page.request.get("/api/auth/me")).status()).toBe(200);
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

  const peer = await login("peer");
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
