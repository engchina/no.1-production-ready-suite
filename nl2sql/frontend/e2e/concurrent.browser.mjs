// 複数人の同時操作（#7633）。2 人の場面は画面で、10 人の負荷は画面と同じ API で確かめる。
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const api = "/api/nl2sql";

async function send(page, method, path, { headers, ...options } = {}) {
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === "pr_csrf");
  return page.request.fetch(api + path, { method, headers: { "X-CSRF-Token": csrf.value, ...headers }, ...options });
}

export async function concurrent({ login, dir, expect, shot }) {
  const signal = (name) => writeFileSync(join(dir, name), "");
  const reached = (name) => expect.poll(() => existsSync(join(dir, name))).toBe(true);
  const [first, second] = await Promise.all([login("worker-1"), login("worker-2")]);
  const both = [first, second];

  const category = (page) => page.getByRole("textbox", { name: "カテゴリ" });
  const open = async (page, id) => {
    await page.goto("/profiles?profile=" + id);
    await expect(category(page)).toHaveValue("共有");
  };
  const save = async (page, value) => {
    await category(page).fill(value);
    await page.getByRole("textbox", { name: "実行確認語" }).fill("ADMIN_EXECUTE");
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "PATCH"),
      page.getByRole("button", { name: "保存", exact: true }).click(),
    ]);
    return response.status();
  };
  const saveError = (page) => page.getByTestId("profile-save-error");

  // 同じ業務プロファイルの編集: 後の人の保存は断られ、入力が残り、最新を読み込める。
  await Promise.all(both.map((page) => open(page, "edit")));
  expect(await save(first, "先の人")).toBe(200);
  expect(await save(second, "後の人")).toBe(409);
  await expect(saveError(second)).toContainText("他の操作で更新されたため保存できません");
  await expect(category(second)).toHaveValue("後の人");
  await shot(second, "C1-conflict");
  await saveError(second).getByRole("button", { name: "最新の内容を読み込む" }).click();
  await second.getByRole("alertdialog").getByRole("button", { name: "破棄して読み込む" }).click();
  await expect(category(second)).toHaveValue("先の人");
  // 同じ版から同時に保存しても、通るのは 1 人だけ。
  await first.reload();
  await expect(category(first)).toHaveValue("先の人");
  const statuses = await Promise.all([save(first, "同時 1"), save(second, "同時 2")]);
  expect([...statuses].sort()).toEqual([200, 409]);
  const saved = statuses.indexOf(200);
  const edited = await first.request.get(api + "/profiles/edit");
  expect((await edited.json()).data.category).toBe("同時 " + (saved + 1));
  await expect(category(both[1 - saved])).toHaveValue("同時 " + (2 - saved));
  globalThis.console.log("C1 OK");

  // 削除が資産を消し始めた後は、ほかの人の保存を断る。
  await Promise.all(both.map((page) => open(page, "delete")));
  signal("pause-delete");
  await first.getByTestId("profile-editor-actions").getByRole("button", { name: "その他の操作" }).click();
  await first.getByRole("menuitem", { name: "削除", exact: true }).click();
  await first.getByRole("alertdialog").getByRole("button", { name: "削除", exact: true }).click();
  await reached("paused-delete");
  expect(await save(second, "削除中の保存")).toBe(409);
  await expect(saveError(second)).toContainText("削除中です");
  await expect(category(second)).toHaveValue("削除中の保存");
  await shot(second, "C2-deleting");
  signal("release-delete");
  await expect(first).toHaveURL(/\/profiles$/);
  await expect(first.getByRole("link", { name: "SHARED_EDIT を編集" })).toBeVisible();
  await expect(first.getByRole("link", { name: "SHARED_DELETE を編集" })).toHaveCount(0);
  expect((await second.request.get(api + "/profiles/delete")).status()).toBe(404);
  // 保存と削除を同時に送る。どちらが先でもよいが、成立するのは片方だけ。
  for (const id of [0, 1, 2, 3, 4].map((number) => "race-" + number)) {
    const before = await first.request.get(api + "/profiles/" + id);
    const headers = { "If-Match": before.headers().etag };
    const [saved, deleted] = await Promise.all([
      send(first, "PATCH", "/profiles/" + id, { headers, data: { category: "保存" } }),
      send(second, "DELETE", "/profiles/" + id, { headers }),
    ]);
    expect(saved.ok()).toBe(!deleted.ok());
    expect([404, 409]).toContain((saved.ok() ? deleted : saved).status());
    const after = await first.request.get(api + "/profiles/" + id);
    expect(after.status()).toBe(deleted.ok() ? 404 : 200);
    if (saved.ok()) expect((await after.json()).data.category).toBe("保存");
    const page = await first.request.get(api + "/profiles/search?limit=100");
    expect((await page.json()).data.items.some((item) => item.id === id)).toBe(saved.ok());
  }
  globalThis.console.log("C2 OK");

  // 同じ人が 2 つの端末で、同じ回答の更新の SQL を同時に実行する。会話を実行できるのは持ち主だけ。
  const other = await login("worker-1");
  await first.goto("/db-admin-chat");
  await first.locator("#db-admin-chat-composer").fill("回数を 1 増やす");
  await first.locator("#db-admin-chat-composer").press("Enter");
  const statement = (page, index) => page.getByTestId("db-admin-chat-statement").nth(index);
  const execute = (page, index) => statement(page, index).getByTestId("db-admin-chat-execute");
  const executedOn = (page) => page.waitForResponse((r) => r.url().endsWith("/db-admin-chat/execute"));
  await expect(execute(first, 1)).toBeVisible();
  await other.goto("/db-admin-chat");
  await other.getByRole("button", { name: "会話の履歴", exact: true }).click();
  await other.getByTestId("db-admin-chat-history").getByText("回数を 1 増やす", { exact: true }).click();
  const devices = [first, other];
  for (const page of devices)
    await statement(page, 0).getByRole("textbox", { name: "実行確認語" }).fill("ADMIN_EXECUTE");
  signal("pause-admin");
  const sent = devices.map(executedOn);
  await Promise.all(devices.map((page) => execute(page, 0).click()));
  // 先の実行は止めてあるので、先に返るのは断られた方だけ。
  const refused = await Promise.race(sent.map(async (response, index) => [(await response).status(), index]));
  expect(refused[0]).toBe(409);
  const [loser, winner] = [devices[refused[1]], devices[1 - refused[1]]];
  await expect(loser.getByText("この回答の SQL は実行中です。").first()).toBeVisible();
  await shot(loser, "C3-running");
  signal("release-admin");
  expect((await sent[1 - refused[1]]).status()).toBe(200);
  for (const page of devices) await expect(execute(page, 0)).toHaveText("もう一度実行");
  // 2 文目で、1 文目が増やした回数を実 Oracle から読む。
  const [read] = await Promise.all([executedOn(winner), execute(winner, 1).click()]);
  expect((await read.json()).data.statements[0].result.select_result.rows).toEqual([{ RUNS: 1 }]);
  globalThis.console.log("C3 OK");
  await Promise.all([...both, other].map((page) => page.context().close()));
}

export async function operations({ people, dir, expect }) {
  const get = async (page, path) => {
    const response = await page.request.get(api + path);
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
  const executed = () => readFileSync(join(dir, "executed"), "utf8").length;
  const started = () => readdirSync(dir).filter((file) => file.startsWith("started-")).length;
  const before = { executed: executed(), started: started() };
  const jobs = new Map(people.map(({ number }) => [number, []]));
  const question = (number, count) => `利用者${number}の${count}回目。番号を昇順で表示`;

  async function run({ number, page }) {
    const mine = jobs.get(number);
    const text = question(number, mine.length + 1);
    const response = await send(page, "POST", "/jobs", { data: { question: text, profile_id: "browser" } });
    expect(response.ok()).toBe(true);
    const path = "/jobs/" + (await response.json()).data.job_id;
    mine.push(path);
    await expect.poll(async () => (await get(page, path)).status, { intervals: [100] }).toBe("done");
    const job = await get(page, path);
    expect(job.question).toBe(text);
    expect(job.result.results.rows).toEqual([{ EMPLOYEE_ID: 742001 }, { EMPLOYEE_ID: 742002 }]);
  }
  async function history({ number, page }) {
    const { items, total } = await get(page, "/history?limit=100");
    const count = jobs.get(number).length;
    expect(total).toBe(count);
    expect(items.map((item) => item.question)).toEqual(
      Array.from({ length: Math.min(count, 100) }, (_, index) => question(number, count - index)),
    );
  }

  // ほかの人のジョブを必ず開けるよう、負荷の前に 1 件ずつ作る。
  await Promise.all(people.map(run));
  const profiles = (await get(people[0].page, "/profiles/search?limit=100")).items;
  return {
    steps: {
      "SQL の生成と実行": run,
      実行履歴の読み込み: history,
      "ほかの人のジョブ（404）": async ({ number, page }) => {
        const path = jobs.get((number % people.length) + 1).at(-1);
        expect((await page.request.get(api + path)).status()).toBe(404);
      },
      業務プロファイルの一覧: async ({ page }) => {
        expect((await get(page, "/profiles/search?limit=100")).items).toEqual(profiles);
      },
    },
    verify: async () => {
      const paths = [...jobs.values()].flat();
      expect(new Set(paths).size).toBe(paths.length);
      expect(started() - before.started).toBe(paths.length);
      expect(executed() - before.executed).toBe(paths.length);
      await Promise.all(people.map(history));
    },
  };
}
