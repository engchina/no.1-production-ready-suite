// 実際のブラウザーで作ったセッションとジョブを、その利用者の Cookie で照合する。
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// 初期ルートからの遷移でメニューが閉じないよう、質問欄の表示を待つ。
export async function peerReady(page) {
  await page.locator("#nl2sql-question-input").waitFor();
}

export async function check({ page, login, dir, expect, shot }) {
  const api = "/api/nl2sql";
  const get = async (path, actor = page) => {
    const response = await actor.request.get(api + path);
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
  const post = async (path, actor) => {
    const csrf = (await actor.context().cookies()).find((c) => c.name === "pr_csrf");
    return actor.request.post(api + path, { headers: { "X-CSRF-Token": csrf.value } });
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const clickPost = async (name, path) => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(api + path) && r.request().method() === "POST"),
      button(name).click(),
    ]);
    expect(response.ok()).toBe(true);
    return (await response.json()).data;
  };
  const profile = page.locator("#nl2sql-profile-select");
  const question = page.locator("#nl2sql-question-input");
  const apply = "この内容で SQL を生成して実行";
  const confirm = "回答前の確認";
  const run = "SQL を生成して実行";
  const count = () => readFileSync(join(dir, "executed"), "utf8").length;
  const jobs = () =>
    readdirSync(dir)
      .filter((file) => file.startsWith("started-"))
      .sort();
  const admin = await login("admin");
  const peer = await login("peer");
  const hidden = /非公開の(合成資料|定義|例)/;
  expect(await get("/profiles/restricted", admin)).toMatchObject({
    name: "非公開の合成資料",
    description: "非公開の定義",
    glossary: { 検査: "非公開の例" },
  });
  const denied = await page.request.get(api + "/profiles/restricted");
  expect([403, 404]).toContain(denied.status());
  expect(await denied.text()).not.toMatch(hidden);
  await page.goto("/query?profile_id=restricted");
  await profile.click();
  await expect(page.locator('[role=option][data-value="default"]')).toBeVisible();
  await expect(page.locator('[role=option][data-value="restricted"]')).toHaveCount(0);
  expect(await page.content()).not.toMatch(hidden);
  await page.locator('[role=option][data-value="browser"]').click();
  await expect(profile).toContainText("実行検査");
  globalThis.console.log("D1 OK");

  await question.fill("番号を昇順で表示");
  const session = await clickPost(confirm, "/query-sessions");
  await expect(button(apply)).toBeEnabled();
  expect(jobs()).toHaveLength(0);
  const job = await clickPost(apply, "/jobs");
  const path = "/jobs/" + job.job_id;
  await expect.poll(async () => (await get(path)).status).toBe("done");
  const done = await get(path);
  expect(done.profile_id).toBe("browser");
  expect(done.result.results).toMatchObject({
    columns: ["EMPLOYEE_ID"],
    rows: [{ EMPLOYEE_ID: 742001 }, { EMPLOYEE_ID: 742002 }],
    total: 2,
  });
  expect((await get("/history")).items).toMatchObject([{ profile_id: "browser" }]);
  await expect(page.getByText("742002", { exact: true }).first()).toBeVisible();
  expect(count()).toBe(1);
  globalThis.console.log("D2 OK");

  const sql = page.getByRole("region", { name: "生成 SQL コード" });
  await admin.goto("/direct-sql");
  await admin.locator("#direct-sql-input").fill(done.result.generated_sql);
  const direct = admin.getByTestId("nl2sql-direct-sql");
  const execute = direct.getByRole("button", { name: "SQL 実行" });
  const limit = direct.getByLabel("取得件数上限");
  const validation = direct.getByRole("alert").filter({ hasText: "取得件数の上限は" });
  await limit.fill("0");
  for (const width of [1440, 375]) {
    let layout;
    await page.setViewportSize({ width, height: 960 });
    await admin.setViewportSize({ width, height: 960 });
    for (const dark of [false, true]) {
      for (const target of [page, admin])
        await target.evaluate((dark) => {
          globalThis.document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
        }, dark);
      await sql.evaluate((el) => {
        el.scrollTop = 0;
        el.scrollIntoView({ block: "center" });
      });
      await page.getByTestId("generated-sql-content-actions").getByRole("button").last().press("Tab");
      await expect(sql).toBeFocused();
      await sql.press("ArrowDown");
      await expect.poll(() => sql.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      const size = await sql.evaluate((el) => [el.clientWidth, el.clientHeight]);
      layout ??= size;
      expect(size).toEqual(layout);
      await sql.evaluate((el) => el.scrollIntoView({ block: "center" }));
      expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth)).toBe(true);
      await shot(page, "D5-" + width + (dark ? "-dark" : "-light"));
      await expect(validation).toBeVisible();
      await expect(execute).toBeDisabled();
      await validation.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const error = await validation.boundingBox();
      const action = await execute.boundingBox();
      expect(error.y + error.height <= action.y || error.x + error.width <= action.x).toBe(true);
      await shot(admin, "D5-error-" + width + (dark ? "-dark" : "-light"));
    }
  }
  globalThis.console.log("D5 OK");
  await page.setViewportSize({ width: 1440, height: 960 });
  await question.fill("番号を表示");
  writeFileSync(join(dir, "pause"), "");
  const pending = await clickPost(run, "/jobs");
  const blocked = "/jobs/" + pending.job_id;
  await expect.poll(() => existsSync(join(dir, "paused"))).toBe(true);
  expect((await peer.request.get(api + blocked)).status()).toBe(404);
  expect((await post(blocked + "/cancel", peer)).status()).toBe(404);
  expect((await get(blocked, admin)).status).toBe("running");
  await clickPost("実行を中止", blocked + "/cancel");
  writeFileSync(join(dir, "release"), "");
  await expect(page.getByTestId("nl2sql-job-cancelled")).toBeVisible();
  await page.reload();
  await expect(question).toBeVisible();
  expect((await post(blocked + "/cancel", page)).ok()).toBe(true);
  expect(await get(blocked)).toMatchObject({ status: "error", error_code: "JOB_CANCELLED", result: null });
  expect(count()).toBe(1);
  globalThis.console.log("D3 OK");

  await question.fill("番号を確認");
  const open = await clickPost(confirm, "/query-sessions");
  const id = open.session.id;
  expect(id).not.toBe(session.session.id);
  await expect(button(apply)).toBeEnabled();
  await page.goto("/history");
  await expect.poll(async () => (await get("/query-sessions/" + id)).session.status).toBe("cancelled");
  expect(jobs()).toEqual([job, pending].map((j) => "started-" + j.job_id).sort());
  expect(count()).toBe(1);
  globalThis.console.log("D4 OK");
}
