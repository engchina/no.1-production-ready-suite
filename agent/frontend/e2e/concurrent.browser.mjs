// 2 人の同時操作と 10 人の負荷（#7633）。サーバーの応答は差し替えず、要求をそろえるか応答を落とすだけにする。
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const wait = { timeout: 30000 };
// 質問ごとに違う語。合成のモデルは届いた語をすべて回答に書く（`browser_boundary.py` と同じ形）。
const newMark = () => "同時-" + randomUUID().slice(0, 8);
const marksIn = (text) => [...new Set(text.match(/同時-[0-9a-f]{8}/g))];
const isCreate = (request) => request.method() === "POST" && request.url().endsWith("/api/runs");

function helpers({ baseURL, dir, expect }) {
  const file = (name) => join(dir, name);
  const get = async (page, path) => {
    const response = await page.request.get(baseURL + path);
    expect(response.status(), path.split("/")[2]).toBe(200);
    return (await response.json()).data;
  };
  const fill = async (page, mark) => {
    await page.getByRole("button", { name: "新しい会話", exact: true }).click();
    await page.getByRole("textbox", { name: "質問" }).fill(mark + " 合成項目を確認");
  };
  const send = async (page) => {
    const created = page.waitForResponse((response) => isCreate(response.request()));
    await page.getByTestId("chat-send").click();
    const response = await created;
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
  const answered = async (page, run, mark) => {
    const answer = page.getByTestId("chat-answer-" + run.id);
    await expect(answer).toContainText("確認しました。" + mark, wait);
    expect(marksIn(await answer.innerText())).toEqual([mark]);
  };
  const hidden = async (page, run) => {
    for (const path of ["/api/runs/" + run.id, "/api/threads/" + run.thread_id]) {
      expect((await page.request.get(baseURL + path)).status(), "ほかの人の会話・実行").toBe(404);
    }
  };
  // 実行を始めた回数は、画面と API に出ない二重も数える。
  const executed = (mark) => readFileSync(file("runs-" + mark), "utf8").trim().split("\n");
  return { file, get, fill, send, answered, hidden, executed };
}

export async function concurrent({ login, baseURL, dir, expect, shot }) {
  const { file, get, fill, send, answered, hidden, executed } = helpers({ baseURL, dir, expect });

  // 1. 同じ自動実行の「今すぐ実行」を 2 つの画面から同時に押す（#7602）。
  const screens = await Promise.all([login("admin"), login("admin")]);
  const mark = newMark();
  const headers = {
    "X-CSRF-Token": (await screens[0].context().cookies()).find((cookie) => cookie.name === "pr_csrf").value,
  };
  const made = await screens[0].request.post(baseURL + "/api/automations", {
    headers,
    // 合成の RAG は管理者の検索に対応していないので、資料を使わない指示にする。
    data: { agent_id: "boundary", name: mark, goal: mark + " 定期の確認", enabled: false },
  });
  expect(made.status()).toBe(200);
  const path = "/api/automations/" + (await made.json()).data.id;
  // 1 回目がすぐ終わると、2 回目も正しく実行できてしまう。両方の応答が出るまで終わらせない。
  writeFileSync(file("hold-" + mark), "");
  let arrived = 0;
  let open;
  const both = new Promise((resolve) => (open = resolve));
  for (const screen of screens) {
    await screen.route("**" + path + "/run", async (route) => {
      arrived += 1;
      if (arrived === screens.length) open();
      await both;
      await route.continue();
    });
    await screen.goto(baseURL + "/automations");
    await screen.getByTestId("automation-row-actions-" + path.split("/").at(-1)).click();
  }
  const fired = await Promise.all(
    screens.map(async (screen) => {
      const done = screen.waitForResponse((response) => response.url().endsWith(path + "/run"));
      await screen.getByRole("menuitem", { name: "今すぐ実行" }).click();
      const response = await done;
      expect(response.status()).toBe(200);
      const { result } = (await response.json()).data;
      const notice =
        result === "created" ? "実行を開始しました" : "前回の実行が終わっていないため、実行しませんでした";
      await expect(screen.getByText(notice)).toBeVisible();
      return result;
    }),
  );
  expect(fired.sort()).toEqual(["created", "skipped"]);
  await shot(screens[0], "concurrent-automation");
  unlinkSync(file("hold-" + mark));
  await expect.poll(async () => (await get(screens[0], path)).runs.map((run) => run.status), wait).toEqual(["completed"]);
  expect((await get(screens[0], path)).runs_total).toBe(1);
  expect(executed(mark)).toHaveLength(1);
  expect((await screens[0].request.delete(baseURL + path, { headers })).status()).toBe(200);
  await Promise.all(screens.map((screen) => screen.context().close()));

  // 2. 別々の会話で同時に質問し、片方だけを停止する。
  const pages = await Promise.all([login("reader"), login("peer")]);
  await Promise.all(pages.map((page) => page.goto(baseURL + "/chat")));
  const [stopper, other] = pages;
  const marks = pages.map(newMark);
  for (const item of marks) writeFileSync(file("hold-" + item), "");
  await Promise.all(pages.map((page, index) => fill(page, marks[index])));
  const runs = await Promise.all(pages.map(send));
  for (const item of marks) await expect.poll(() => existsSync(file("answering-" + item)), wait).toBe(true);
  // 停止が終わるまで、もう一方も実行中のままにする。先に終わると、停止に巻き込まれても分からない。
  await stopper.getByRole("button", { name: "停止", exact: true }).click();
  await expect(stopper.getByTestId("chat-turn-" + runs[0].id).getByTestId("chat-cancelled")).toBeVisible(wait);
  unlinkSync(file("hold-" + marks[1]));
  await answered(other, runs[1], marks[1]);
  await expect(other.getByTestId("chat-cancelled")).toHaveCount(0);
  unlinkSync(file("hold-" + marks[0]));
  await expect.poll(() => existsSync(file("finished-" + runs[0].id)), wait).toBe(true);
  expect((await get(stopper, "/api/runs/" + runs[0].id)).status).toBe("cancelled");
  expect((await get(other, "/api/runs/" + runs[1].id)).status).toBe("completed");
  await Promise.all([hidden(stopper, runs[1]), hidden(other, runs[0])]);
  await shot(stopper, "concurrent-stopped");
  await shot(other, "concurrent-answered");

  // 3. 応答だけが届かなかった質問を、2 人が同時に再送信する（#7603）。
  await Promise.all(
    pages.map(async (page) => {
      const item = newMark();
      let first;
      await page.route(
        "**/api/runs",
        async (route) => {
          first = (await (await route.fetch()).json()).data;
          await route.abort("connectionreset");
        },
        { times: 1 },
      );
      await fill(page, item);
      await page.getByTestId("chat-send").click();
      const resend = page.getByTestId("chat-send-failure").getByRole("button", { name: "再送信" });
      await expect(resend).toBeVisible(wait);
      const second = page.waitForResponse((response) => isCreate(response.request()));
      await resend.click();
      expect((await (await second).json()).data.id).toBe(first.id);
      await answered(page, first, item);
      await expect(page.locator('[data-testid^="chat-turn-"]')).toHaveCount(1);
      await expect(page.getByTestId("chat-pending-turn")).toHaveCount(0);
      const same = (await get(page, "/api/threads")).items.filter((thread) => thread.title.includes(item));
      expect(same.map((thread) => [thread.thread_id, thread.run_count])).toEqual([[first.thread_id, 1]]);
      expect(executed(item)).toEqual([first.id]);
    }),
  );
  await shot(stopper, "concurrent-resent");
  await Promise.all(pages.map((page) => page.context().close()));
}

export async function operations({ people, baseURL, dir, expect }) {
  const { get, fill, send, answered, hidden, executed } = helpers({ baseURL, dir, expect });
  const total = async (page) => (await get(page, "/api/threads?limit=1")).total;
  // 送った質問（新しい順）。手元の DB は使い回すことがあるので、始める前の件数を除いて比べる。
  const sent = new Map();
  const before = new Map();
  const next = (number) => sent.get((number % people.length) + 1);
  await Promise.all(
    people.map(async ({ number, page }) => {
      sent.set(number, []);
      before.set(number, await total(page));
      await page.goto(baseURL + "/chat");
    }),
  );
  return {
    steps: {
      "質問して回答の完了まで": async ({ number, page }) => {
        const mark = newMark();
        await fill(page, mark);
        const run = await send(page);
        sent.get(number).unshift({ run, mark });
        await answered(page, run, mark);
      },
      "会話の履歴の一覧": async ({ number, page }) => {
        const own = sent.get(number);
        const data = await get(page, "/api/threads?limit=100");
        expect(data.total).toBe(before.get(number) + own.length);
        expect(data.items.slice(0, own.length).map((thread) => thread.thread_id)).toEqual(
          own.slice(0, 100).map(({ run }) => run.thread_id),
        );
      },
      "自分の会話を開く": async ({ number, page }) => {
        const [{ run, mark }] = sent.get(number).slice(-1);
        await page.goto(baseURL + "/chat?thread_id=" + run.thread_id);
        await answered(page, run, mark);
      },
      "ほかの人の会話を開けない": async ({ number, page }) => {
        const [other] = next(number);
        if (other) await hidden(page, other.run);
      },
    },
    verify: async () => {
      for (const { number, page } of people) {
        const own = sent.get(number);
        expect(await total(page)).toBe(before.get(number) + own.length);
        await hidden(page, next(number)[0].run);
        for (const { run, mark } of own) {
          const thread = await get(page, "/api/threads/" + run.thread_id);
          expect(thread.runs.map(({ id, status }) => [id, status])).toEqual([[run.id, "completed"]]);
          expect(executed(mark)).toEqual([run.id]);
        }
      }
    },
  };
}
