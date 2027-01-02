// 各製品自身の依存と Vite 設定を使用する。ブラウザーで API を差し替えない。
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { basename, resolve } from "node:path";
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
const { concurrent, operations } = await import(local("e2e/concurrent.browser.mjs"));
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
  // 色の transition の途中で color-contrast を測らない（#7996。nightly の a11y と同じ待ち方。無限の animation は待たない）。
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== "running" || animation.effect?.getComputedTiming().iterations === Infinity),
  );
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

// 10 人が同時に操作し続ける（#7633）。エラー・二重・ほかの人のデータの混入で失敗し、時間は記録だけにする。
async function load(login, shared) {
  const seconds = Number(process.env.BOUNDARY_LOAD_SECONDS ?? 30);
  const numbers = Array.from({ length: 10 }, (_, index) => index + 1);
  const people = await Promise.all(numbers.map(async (number) => ({ number, page: await login("worker-" + number) })));
  const { steps, verify } = await operations({ people, ...shared });
  const times = new Map(Object.keys(steps).map((name) => [name, []]));
  const end = performance.now() + seconds * 1000;
  await Promise.all(
    people.map(async (person) => {
      for (let round = 1; round === 1 || performance.now() < end; round += 1) {
        for (const [name, step] of Object.entries(steps)) {
          const started = performance.now();
          await step(person, round);
          times.get(name).push(performance.now() - started);
        }
      }
    }),
  );
  await verify();
  const rows = [...times].map(([name, values]) => {
    values.sort((a, b) => a - b);
    const at = (ratio) => Math.round(values[Math.ceil(values.length * ratio) - 1]);
    return `| ${name} | ${values.length} | ${at(0.5)} | ${at(0.95)} | ${at(1)} |`;
  });
  const report = [
    `### ${basename(resolve(".."))}: 10 人の同時操作（${seconds} 秒。時間は記録だけ）`,
    "",
    "| 操作 | 回数 | 中央値 ms | p95 ms | 最大 ms |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
  await Promise.all(people.map(({ page }) => page.context().close()));
}

// 発行直後だけ画面に出るキーを使い、Cookie を渡さずに MCP を呼ぶ。
// キーと応答本文は出力・撮影せず、失敗時も今回のキーだけを回収する。
async function checkAccountKey(page) {
  const product = basename(resolve(".."));
  const products = ["agent", "rag", "nl2sql"];
  expect(products).toContain(product);
  const name = "合成検査-" + randomUUID().slice(0, 8);
  const endpoint = "/api/account/api-keys";
  async function list() {
    const response = await page.request.get(endpoint);
    expect(response.status()).toBe(200);
    return (await response.json()).data.keys;
  }
  async function discover(token) {
    const response = await fetch(new URL("/api/mcp", process.env.BACKEND_URL), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    if (response.ok) {
      const data = await response.json();
      expect(data.id).toBe(1);
      expect(data.result?.tools?.length).toBeGreaterThan(0);
    }
    return response.status;
  }

  async function waitForAccount() {
    // DB 接続不可の案内が出た場合に限り、画面から 1 回だけ再確認する。発行・削除は再送しない。
    const tab = page.getByRole("tab", { name: "API キー" });
    const retry = page.getByRole("region", { name: "データベースに接続できません" }).getByTestId("database-gate-retry");
    await expect(tab.or(retry)).toBeVisible();
    if (await retry.isVisible()) {
      console.log(engine, product, "アカウント画面の DB 接続を再確認します");
      await retry.click();
    }
    await expect(tab).toHaveAttribute("aria-selected", "true");
  }
  await page.getByTestId("sidebar-account").click();
  await page.getByRole("menuitem", { name: "アカウント" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await waitForAccount();
  await page.getByLabel("名前（用途）").fill(name);
  for (const item of products) {
    const choice = page.getByTestId("api-key-product-" + item);
    await expect(choice).toBeChecked();
    if (item !== product) await choice.uncheck();
  }
  const before = (await list()).map((key) => key.id).sort();
  try {
    await page.getByTestId("api-key-create").click();
    const secret = page.getByTestId("api-key-token");
    const token = await secret.inputValue();
    expect(token.length).toBeGreaterThan(0);
    await page.getByRole("button", { name: "保管しました" }).click();
    await expect(secret).toHaveCount(0);
    await page.reload();
    await waitForAccount();
    const row = page.getByRole("table", { name: "API キーの一覧" }).getByText(name);
    await expect(row).toBeVisible();
    await expect(secret).toHaveCount(0);
    const keys = await list();
    expect(JSON.stringify(keys).includes(token)).toBe(false);
    const issued = keys.find((key) => key.name === name);
    expect(issued?.products).toEqual([product]);
    expect(await discover(token)).toBe(200);
    await page.getByTestId("api-key-row-actions-" + issued.id + "-trigger").click();
    await page.getByRole("menuitem", { name: "削除" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(name);
    await dialog.getByRole("button", { name: "削除" }).click();
    await expect(row).toHaveCount(0);
    await expect.poll(async () => (await list()).map((key) => key.id).sort()).toEqual(before);
    expect([401, 403]).toContain(await discover(token));
  } finally {
    const remaining = (await list()).find((key) => key.name === name && !before.includes(key.id));
    if (remaining) {
      const csrf = (await page.context().cookies()).find((cookie) => cookie.name === "pr_csrf");
      const result = await page.request.delete(endpoint + "/" + remaining.id, {
        headers: { "X-CSRF-Token": csrf.value },
      });
      expect(result.ok()).toBe(true);
    }
  }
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
  await checkAccountKey(peer);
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
  const shared = { baseURL, dir: process.env.BOUNDARY_DIR, expect, shot };
  await check({ page, context: page.context(), login, ...shared });
  await concurrent({ login, ...shared });
  console.log(engine, "2 人の同時操作 完了");
  // 負荷はサーバーを測るので、ブラウザーの種類ごとには繰り返さない。
  if (engine === "chromium") await load(login, shared);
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
