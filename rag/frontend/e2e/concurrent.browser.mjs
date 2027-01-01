// 本物の backend・Oracle に対して、複数の利用者が同時に操作する（#7633）。応答は差し替えない。
import { Buffer } from "node:buffer";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CONFLICT = "ほかの操作で変更されています。最新の内容を読み込んでください。";

/** 画面と同じ Cookie と CSRF の値で API を呼ぶ。`expected` 以外の状態は失敗にする。 */
function client(expect) {
  return async (page, method, path, options = {}, expected = 200) => {
    const csrf = (await page.context().cookies()).find((cookie) => cookie.name === "pr_csrf");
    const response = await page.request.fetch("/api/" + path, {
      method,
      headers: { "X-CSRF-Token": csrf.value },
      ...options,
    });
    expect(response.status(), method + " " + path.split("?")[0]).toBe(expected);
    return (await response.json()).data;
  };
}

/** 全員の要求がそろうまで止めてから、同時にサーバーへ流す。利用者の順で応答を返す。 */
async function together(pages, method, pattern, act) {
  let arrived = 0;
  let open;
  const all = new Promise((resolve) => (open = resolve));
  const hold = async (route) => {
    if (route.request().method() !== method) return route.fallback();
    if (++arrived === pages.length) open();
    await all;
    await route.continue();
  };
  await Promise.all(pages.map((page) => page.route(pattern, hold)));
  const responses = await Promise.all(
    pages.map(async (page) => {
      const response = page.waitForResponse(
        (item) => item.request().method() === method && pattern.test(item.url()),
      );
      await act(page);
      const received = await response;
      return { page, status: received.status(), body: await received.json() };
    }),
  );
  await Promise.all(pages.map((page) => page.unroute(pattern, hold)));
  return responses;
}

const pdf = (name, buffer) => ({ name, mimeType: "application/pdf", buffer });

export async function concurrent({ login, dir, expect, shot }) {
  const api = client(expect);
  const { run, profile, upload_kb: kb } = JSON.parse(readFileSync(join(dir, "rag.json"), "utf8"));
  const pages = await Promise.all([login("worker-1"), login("worker-2")]);
  const [first, second] = pages;
  const source = (name) => readFileSync(join(dir, name + ".pdf"));
  const upload = (name) =>
    api(first, "POST", "documents/upload", {
      multipart: { file: pdf(`${run}-${name}.pdf`, source(name)), knowledge_base_ids: kb },
    });
  const exists = (name) => existsSync(join(dir, name));
  const holdParse = (text) => writeFileSync(join(dir, "hold-parse"), text);
  const resumeParse = () => rmSync(join(dir, "held-parse"));
  const document = (id, path = "") => api(first, "GET", "documents/" + id + path);
  /** 索引まで終わり、3 段の記録と各工程の job がそろっていること。 */
  const expectIndexed = async (id) => {
    await expect.poll(async () => (await document(id, "/recipes"))[0].status, { timeout: 60000 }).toBe("INDEXED");
    expect((await document(id, "/ingestion-segments")).map((segment) => segment.status)).toEqual(Array(3).fill("SUCCEEDED"));
    const jobs = async () => (await document(id, "/ingestion-jobs")).filter((job) => job.status !== "CANCELLED");
    await expect.poll(async () => (await jobs()).every((job) => job.status === "SUCCEEDED")).toBe(true);
    const phases = (await jobs()).map((job) => job.phase);
    expect(phases).toEqual([...new Set(phases)]);
  };

  globalThis.console.log("同じファイルのアップロード");
  await Promise.all(
    pages.map(async (page, index) => {
      await page.goto("/upload");
      await page.getByTestId("upload-knowledge-base-picker").locator("button[aria-haspopup=dialog]").click();
      const choices = page.locator("[data-searchable-select-popover]");
      await choices.getByRole("option", { name: run + "-upload" }).click();
      await choices.getByRole("button", { name: "完了" }).click();
      await page.locator("input[type=file]").setInputFiles(pdf(`${run}-same-${index + 1}.pdf`, source("same")));
    }),
  );
  const uploads = await together(pages, "POST", /\/api\/documents\/upload$/, (page) =>
    page.getByRole("button", { name: /^アップロードを開始/ }).click(),
  );
  expect(uploads.map(({ status }) => status)).toEqual([200, 200]);
  const canonical = uploads.filter(({ body }) => body.data.duplicate_of_document_id === null);
  expect(canonical.length, "正本の数").toBe(1);
  for (const { page, body } of uploads) {
    const duplicate = body.data.id !== canonical[0].body.data.id;
    const expected = duplicate ? canonical[0].body.data.id : null;
    expect((await document(body.data.id)).duplicate_of_document_id).toBe(expected);
    await expect(page.getByText("重複の可能性", { exact: true }).locator("..")).toHaveText(
      "重複の可能性" + Number(duplicate),
    );
    if (duplicate) await shot(page, "concurrent-upload");
  }

  globalThis.console.log("同じ文書の取り込みの開始");
  const target = await upload("enqueue");
  await Promise.all(
    pages.map(async (page) => {
      await page.goto("/file-list");
      await page.locator("#file-list-search").fill(target.file_name);
      await page.getByRole("button", { name: target.file_name + " の操作" }).click();
    }),
  );
  // 2 段目の解析で止め、途中の段の記録も 1 つの実行の分だけであることを見る。
  holdParse("enqueue " + run + " page 2");
  const starts = await together(pages, "POST", /\/api\/documents\/[^/]+\/ingestion-jobs\?/, (page) =>
    page.getByRole("menuitem", { name: "ファイル準備を実行" }).click(),
  );
  expect(starts.map(({ status }) => status).sort()).toEqual([200, 409]);
  const refused = starts.find(({ status }) => status === 409);
  await expect(refused.page.getByText(`「${target.file_name}」のファイル準備を開始できませんでした。`).first()).toBeVisible();
  await expect(refused.page.getByText(refused.body.error_messages[0]).first()).toBeVisible();
  await shot(refused.page, "concurrent-ingestion");
  await expect.poll(() => exists("held-parse")).toBe(true);
  expect((await document(target.id, "/ingestion-segments")).map((segment) => segment.status)).toEqual([
    "SUCCEEDED",
    "RUNNING",
    "QUEUED",
  ]);
  resumeParse();
  await expectIndexed(target.id);

  globalThis.console.log("取り込みの取り消しと投入し直し");
  const restarted = await upload("cancel");
  const enqueue = () => api(first, "POST", "documents/" + restarted.id + "/ingestion-jobs?force=true");
  holdParse("cancel " + run + " page 1");
  const old = await enqueue();
  await expect.poll(() => exists("held-parse")).toBe(true);
  await api(first, "POST", "documents/ingestion-jobs/" + old.id + "/cancel");
  await enqueue();
  await expectIndexed(restarted.id);
  const [{ active_chunk_set_id: result }] = await document(restarted.id, "/recipes");
  // 新しい実行が終わった後に、取り消した実行を続けさせる。
  resumeParse();
  await expect.poll(() => exists("finished-" + old.id)).toBe(true);
  await expectIndexed(restarted.id);
  expect((await document(restarted.id, "/recipes"))[0].active_chunk_set_id).toBe(result);

  globalThis.console.log("同じ設定の編集");
  const description = (page) => page.getByRole("textbox", { name: "説明", exact: true });
  const save = (page) =>
    page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  const stored = async () => (await api(first, "GET", "search-answer-profiles/" + profile)).description;
  const expectRefused = async (page, mine) => {
    const banner = page.getByTestId("search-answer-profile-save-error");
    await expect(banner.getByRole("alert")).toContainText(CONFLICT);
    await expect(description(page)).toHaveValue(mine);
    return banner;
  };
  await Promise.all(
    pages.map(async (page) => {
      await page.goto("/search-answer-profiles?id=" + profile);
      await expect(description(page)).toBeVisible();
    }),
  );
  await description(first).fill("先の人の説明");
  await description(second).fill("後の人の説明");
  await save(first);
  await expect.poll(stored).toBe("先の人の説明");
  await save(second);
  const banner = await expectRefused(second, "後の人の説明");
  expect(await stored()).toBe("先の人の説明");
  await shot(second, "concurrent-edit");
  await banner.getByRole("button", { name: "最新の内容を読み込む" }).click();
  await second.getByRole("alertdialog").getByRole("button", { name: "破棄して読み込む" }).click();
  await expect(description(second)).toHaveValue("先の人の説明");
  // 同じ版から同時に保存しても、通るのは 1 人だけ。
  const mine = new Map(pages.map((page, index) => [page, `同時の説明 ${index + 1}`]));
  for (const [page, text] of mine) await description(page).fill(text);
  const saves = await together(pages, "PATCH", /\/api\/search-answer-profiles\/[^/]+$/, save);
  expect(saves.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(await stored()).toBe(mine.get(saves.find(({ status }) => status === 200).page));
  const late = saves.find(({ status }) => status === 409).page;
  await expectRefused(late, mine.get(late));
  await Promise.all(pages.map((page) => page.context().close()));
}

export async function operations({ people, dir, expect }) {
  const api = client(expect);
  const { run, profile, upload_kb: kb } = JSON.parse(readFileSync(join(dir, "rag.json"), "utf8"));
  const word = (number) => "Private" + String(number).padStart(2, "0");
  // 本文は出さず、混ざった語だけを失敗に残す。
  const words = (data) => [...new Set(JSON.stringify(data).match(/Private\d\d/g))];
  const files = new Map(people.map(({ number }) => [number, readFileSync(join(dir, word(number) + ".pdf"))]));
  // 利用者は毎回同じなので、今回の分だけを数える（同じ DB で続けて流せるようにする）。
  const personal = (page) => api(page, "GET", "personal-documents?q=" + run);
  await Promise.all(
    people.map(async ({ number, page }) => {
      await api(page, "POST", "personal-documents", {
        multipart: { files: pdf(`${run}-${word(number)}.pdf`, files.get(number)) },
      });
      await expect
        .poll(async () => (await personal(page)).items.map((item) => item.status), { timeout: 120000 })
        .toEqual(["INDEXED"]);
    }),
  );
  const searches = new Map(people.map(({ number }) => [number, []]));
  const uploads = [];
  const history = (page, query = "") => api(page, "GET", "run-history" + query);
  return {
    steps: {
      検索: async ({ number, page }) => {
        const data = await api(page, "POST", "search", {
          data: { query: `Synthetic ${word(number)} ${run}`, search_answer_profile_id: profile, generate_answer: false },
        });
        expect(words(data.citations)).toEqual([word(number)]);
        searches.get(number).push(data.trace_id);
      },
      自分の実行履歴: async ({ number, page }) => {
        const data = await history(page);
        expect(words(data)).toEqual([word(number)]);
        expect(data.items.map((item) => item.run_id)).toContain(searches.get(number).at(-1));
      },
      自分の個人用の資料: async ({ number, page }) => {
        expect(words((await personal(page)).items)).toEqual([word(number)]);
      },
      文書の一覧: async ({ page }) => {
        const data = await api(page, "GET", "documents?q=" + run);
        expect(data.items.length).toBeGreaterThan(0);
        expect(words(data)).toEqual([]);
      },
      // 同じ回は全員が同じ内容を送るので、正本は回ごとに 1 件になる。
      アップロード: async ({ number, page }, round) => {
        const name = `${run}-load-${round}-${number}.pdf`;
        const file = Buffer.concat([readFileSync(join(dir, "same.pdf")), Buffer.from(`\n% ${round}\n`)]);
        const data = await api(page, "POST", "documents/upload", {
          multipart: { file: pdf(name, file), knowledge_base_ids: kb },
        });
        expect(data.file_name).toBe(name);
        uploads.push({ round, id: data.id, canonical: data.duplicate_of_document_id ?? data.id });
      },
    },
    verify: async () => {
      for (const round of new Set(uploads.map((item) => item.round))) {
        const canonical = new Set(uploads.filter((item) => item.round === round).map((item) => item.canonical));
        expect(canonical.size, `${round} 回目の正本の数`).toBe(1);
      }
      expect((await api(people[0].page, "GET", `documents?q=${run}-load-`)).total).toBe(uploads.length);
      for (const { number, page } of people) {
        expect((await history(page, "?keyword=" + run)).total, word(number) + " の履歴の件数").toBe(searches.get(number).length);
        expect((await personal(page)).total).toBe(1);
      }
    },
  };
}
