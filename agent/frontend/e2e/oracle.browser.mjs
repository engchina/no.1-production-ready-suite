// 合成の利用者で実際のチャット、参照、停止、承認を通る。API は状態の照合と再送に使う。
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export async function check({ page, context, login, baseURL, dir, expect, shot }) {
  const file = (name) => join(dir, name);
  const send = page.getByTestId("chat-send");
  const text = page.getByRole("textbox", { name: "質問" });
  const runURL = (id) => baseURL + "/api/runs/" + id;
  const wait = { timeout: 25000 };
  const state = async (id) => {
    const result = await page.request.get(runURL(id));
    expect(result.status()).toBe(200);
    return (await result.json()).data;
  };
  const submit = async (goal) => {
    await text.fill(goal);
    const created = page.waitForResponse(
      (r) => r.url().endsWith("/api/runs") && r.request().method() === "POST",
    );
    await send.click();
    const response = await created;
    expect(response.ok()).toBe(true);
    const { id, thread_id } = (await response.json()).data;
    const turn = page.getByTestId("chat-turn-" + id);
    await expect(turn).toBeVisible(wait);
    return { id, thread_id, turn };
  };
  const layouts = async (name, button) => {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      for (const theme of ["dark", "light"]) {
        await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
        await button.focus();
        await expect(button).toBeFocused();
        await expect(button).toBeInViewport();
        await button.click({ trial: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await shot(page, name + "-" + width + "-" + theme);
      }
    }
  };

  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(baseURL + "/chat");
  await expect(page.locator("#chat-agent")).toContainText("合成の業務", wait);
  const goal = "合成項目を確認 " + randomUUID().slice(0, 8);
  const first = await submit(goal);
  await expect(first.turn).toContainText("確認しました", wait);
  const sources = first.turn.getByTestId("answer-citations");
  await sources.locator("summary").click();
  for (const [label, location] of [
    ["A", "p.1"],
    ["B", "p.2"],
  ]) {
    const open = sources.getByRole("button", { name: label + ".pdf の根拠を表示" });
    await open.click();
    const panel = page.getByRole("dialog", { name: "回答の根拠" });
    const summary = panel.getByTestId("evidence-source-summary");
    await expect(summary.getByTestId("evidence-file-name")).toHaveText(label + ".pdf");
    if (!(await summary.getByTestId("citation-text").isVisible())) {
      await summary.getByTestId("evidence-excerpt-toggle").click();
    }
    await expect(summary.getByTestId("citation-text")).toContainText("合成項目 " + label);
    await expect(summary.getByTestId("evidence-chips")).toContainText(location);
    await shot(page, "source-" + label);
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
  }
  const fresh = page.getByRole("button", { name: "新しい会話", exact: true });
  await fresh.click();
  await page.getByTestId("chat-history-toggle").click();
  await page.getByTestId("chat-history").getByText(goal).click();
  await expect(first.turn).toContainText("確認しました");
  const peer = await login("peer");
  for (const url of [runURL(first.id), baseURL + "/api/threads/" + first.thread_id]) {
    expect((await peer.request.get(url)).status()).toBe(404);
  }
  await peer.context().close();

  // 読み取り 2 件と照会が実行中になった時点で止める。
  await fresh.click();
  writeFileSync(file("hold_reads"), "");
  let second;
  try {
    second = await submit("一覧と資料を確認。" + "合成の長い質問。".repeat(40));
    for (const name of ["blocked-job", "reading-d1", "reading-d2"]) {
      await expect.poll(() => existsSync(file(name)), wait).toBe(true);
    }
    await expect(send).toHaveAccessibleName("停止");
    await layouts("stop", send);
    for (const name of ["reading-d1", "reading-d2"]) {
      expect(existsSync(file(name))).toBe(true);
    }
    await send.press("Enter");
    await expect(second.turn.getByTestId("chat-cancelled")).toBeVisible(wait);
  } finally {
    unlinkSync(file("hold_reads"));
  }
  await expect.poll(() => existsSync(file("finished-" + second.id)), wait).toBe(true);
  const job = await fetch(JSON.parse(process.env.BOUNDARY_URLS).nl2sql + "/api/mcp", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + JSON.parse(process.env.BOUNDARY_KEYS).reader,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "nl2sql_get_job",
        arguments: { job_id: readFileSync(file("blocked-job"), "utf8").trim(), wait_seconds: 10 },
      },
    }),
  });
  expect((await job.json()).result.structuredContent).toMatchObject({
    status: "error",
    error_code: "JOB_CANCELLED",
  });
  await page.reload();
  await expect(second.turn.getByTestId("chat-cancelled")).toBeVisible(wait);
  expect((await state(second.id)).status).toBe("cancelled");
  expect(existsSync(file("writes"))).toBe(false);

  const admin = await login("admin");
  writeFileSync(file("approval"), "");
  for (const approved of [true, false]) {
    await fresh.click();
    const { id, turn } = await submit("記録を追加。" + "合成の長い質問。".repeat(40));
    const button = turn.getByRole("button", { name: approved ? "承認して実行" : "却下", exact: true });
    await expect(button).toBeVisible(wait);
    await page.reload();
    await expect(button).toBeVisible(wait);
    if (approved) await layouts("approve", button);
    const [approval] = (await state(id)).approvals;
    const path = "/api/approvals/" + approval.id + "/decision";
    const requests = [];
    const track = (request) => {
      if (request.url().endsWith(path)) requests.push(request);
    };
    page.on("request", track);
    await button.press("Enter");
    await expect.poll(async () => (await state(id)).status, wait).toBe("completed");
    await expect(button).toBeHidden(wait);
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    // 再接続で判断が再送されず、再読込後も同じ実行結果が見える。
    await expect(turn.getByTestId("chat-answer-" + id)).toBeVisible(wait);
    await page.reload();
    await expect(turn.getByTestId("chat-answer-" + id)).toBeVisible(wait);
    page.off("request", track);
    expect(requests.length).toBe(1);
    const replay = await page.request.fetch(requests[0]);
    expect(replay.status()).toBe(200);
    const status = approved ? "approved" : "rejected";
    expect((await replay.json()).data.approvals[0]).toMatchObject({ status, decided_by: "test-reader" });
    const audit = await admin.request.get(runURL(id) + "/audit");
    expect((await audit.json()).data.records).toEqual([
      expect.objectContaining({
        tool_name: "boundary_write",
        approval_id: approval.id,
        approval_status: status,
        status: approved ? "completed" : "cancelled",
      }),
    ]);
    expect(readFileSync(file("writes"), "utf8")).toBe("1\n");
  }
  await admin.context().close();
}
