// 使い捨ての DB で生成した ID を使い、画面の検索と管理者の別セッションを往復する。
import { readFileSync } from "node:fs";
import { join } from "node:path";

export async function check({ page, dir, expect, login, shot }) {
  const read = (name) => readFileSync(join(dir, name), "utf8");
  const { docs, profile, kbs, run, permissions } = JSON.parse(read("rag.json"));
  const email = "taro@example.com";
  const api = async (p, path, data, method = "PUT", status = 200, version = undefined) => {
    const csrf = (await p.context().cookies()).find((c) => c.name === "pr_csrf");
    const response = await p.request.fetch("/api/" + path, {
      method: data ? method : "GET",
      data,
      headers: { "X-CSRF-Token": csrf.value, ...(version ? { "If-Match": `"${version}"` } : {}) },
    });
    expect(response.status(), path).toBe(status);
    const body = await response.text();
    expect(body.includes(email)).toBe(false);
    if (path === "search/stream") {
      const events = Object.fromEntries(
        [...body.matchAll(/^event: (\w+)\ndata: (.*)$/gm)].map(([, key, data]) => [key, JSON.parse(data)]),
      );
      expect(events.done.trace_id).toBe(events.metadata.trace_id);
      return { ...events.metadata, citations: events.citations };
    }
    return status === 200 ? JSON.parse(body).data : body;
  };
  const ask = (query, stream = false) =>
    api(
      page,
      stream ? "search/stream" : "search",
      { query, search_answer_profile_id: profile, generate_answer: false },
      "POST",
    );
  const ids = (hits) => [...new Set(hits.map((c) => c.document_id))].sort();
  const link = (c) => "documents/" + c.document_id + "/chunks/" + encodeURIComponent(c.chunk_id);
  const history = (trace) => api(page, "history/runs/" + trace);
  const safe = (value) => {
    const text = JSON.stringify(value);
    expect(text).not.toContain(run + "-B");
    expect(text).not.toContain("Synthetic B");
  };

  globalThis.console.log("C1");
  await page.goto("/search?question=Synthetic&search_answer_profile_id=" + profile);
  const query = page.getByRole("textbox", { name: "RAG 検索" });
  await expect(query).toHaveValue("Synthetic", { timeout: 60000 });
  const response = page.waitForResponse("**/api/search/stream");
  await page.getByRole("button", { name: "送信", exact: true }).press("Enter");
  expect((await response).status()).toBe(200);
  const cards = page.getByTestId("evidence-card");
  await expect(cards.filter({ hasText: run + "-A.pdf" }).first()).toBeVisible();
  const card = cards.filter({ hasText: run + "-B.pdf" });
  await expect(card).toContainText("Synthetic B page 2");
  await expect(card).toContainText("p.1-2");
  const source = card.getByRole("button", { name: /根拠を表示/ });
  await source.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const viewport = dialog.getByTestId("preview-viewport");
  await expect(viewport).toHaveAttribute("data-page", "1");
  await viewport.press("PageDown");
  await expect(viewport).toHaveAttribute("data-page", "2");
  await expect(viewport.getByRole("img")).toBeVisible();
  await shot(page, "C1");
  await page.keyboard.press("Escape");
  await expect(source).toBeFocused();
  const initial = await ask("Synthetic");
  expect(ids(initial.citations)).toEqual([docs.A, docs.B].sort());
  const old = initial.citations.find((c) => c.document_id === docs.B);
  const first = initial.citations.find((c) => c.document_id === docs.A);
  const chunk = await api(page, link(old));
  expect(chunk.metadata).toMatchObject({ page_start: 1, page_end: 2 });
  expect(chunk.text).toBe("Synthetic B page 1\nSynthetic B page 2");
  const before = read("models");
  await page.goto("/documents/" + docs.A);
  for (const tab of ["derived", "text", "derived"]) {
    await page.locator("#inspector-tab-" + tab).click();
    if (tab === "derived")
      await expect(page.getByTestId("document-summary-text")).toHaveText("合成文書 A の要約です。");
    else await expect(page.locator("#inspector-panel-text")).toContainText("Synthetic A page 1");
  }
  expect(read("models")).toBe(before);

  globalThis.console.log("C4");
  const admin = await login("admin");
  const membership = "documents/" + docs.B2 + "/knowledge-bases";
  const { etag } = await api(admin, membership);
  await api(admin, membership, { knowledge_base_ids: [kbs[1]] }, "PUT", 200, etag);
  await api(admin, "documents/" + docs.B + "/superseded-by", { superseded_by_document_id: docs.B2 });
  const current = await ask("Synthetic");
  expect(ids(current.citations)).toEqual([docs.A, docs.B2].sort());
  const latest = current.citations.find((c) => c.document_id === docs.B2);
  const retained = await api(page, link(old));
  expect(retained.text).toBe(chunk.text);
  expect(retained.metadata.document_superseded).toBeTruthy();
  await page.goto("/documents/" + docs.B);
  await expect(page.getByTestId("document-version")).toContainText(run + "-B2.pdf");
  await shot(page, "C4");

  globalThis.console.log("C2");
  await api(admin, "security/roles/role-reader/access", {
    version: 1,
    permissions,
    knowledge_base_ids: [kbs[0]],
    search_answer_profile_ids: [profile],
  });
  await admin.context().close();
  for (const hit of [old, latest]) safe(await api(page, link(hit), null, "GET", 404));
  expect((await api(page, link(first))).text).toBe(first.text);
  for (const result of [initial, current]) {
    const detail = await history(result.trace_id);
    safe(detail);
    expect(ids(detail.citations)).toEqual([docs.A]);
    // #3252 で履歴は非表示の根拠の件数だけを残す。
    expect(detail.withheld_evidence_count).toBe(1);
  }
  const restricted = await ask("Synthetic");
  safe(restricted);
  expect(ids(restricted.citations)).toEqual([docs.A]);
  await page.goto("/history/" + initial.trace_id);
  await expect(cards.first()).toBeVisible();
  safe(await page.locator("body").innerText());

  globalThis.console.log("C3");
  for (const stream of [false, true]) {
    for (const blocked of [true, false]) {
      const result = await ask(blocked ? email + "。" : "Synthetic " + email, stream);
      if (blocked) {
        expect(result.guardrail_warnings.join("")).toContain("質問し直してください");
        expect(result.citations).toEqual([]);
      } else {
        expect(result.guardrail_warnings.length).toBeGreaterThan(0);
        expect(ids(result.citations)).toEqual([docs.A]);
      }
      const detail = await history(result.trace_id);
      // 一覧は 3 製品で共通の API（#7353）。状態の呼び名は詳細と違う。
      const saved = (await api(page, "run-history")).items.find((row) => row.run_id === result.trace_id);
      for (const item of [saved, detail]) expect(item.question).toBe(blocked ? null : "Synthetic [機微情報]");
      expect(saved.status).toBe(blocked ? "blocked" : "succeeded");
      expect(detail.status).toBe(blocked ? "blocked" : "success");
      const audit = read("audit")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .find((row) => row.trace === result.trace_id);
      expect(audit.safe).toBe(true);
      if (!blocked) expect(audit.masked).toBe(true);
    }
  }
  // 幅の変更に伴う前画面の保存が終わった後、新しい画面の初期化前に配色を設定する。
  await page.addInitScript(() => {
    const theme = globalThis.sessionStorage.getItem("test-next-theme");
    if (theme) {
      globalThis.sessionStorage.removeItem("test-next-theme");
      globalThis.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme }, version: 0 }));
    }
  });
  for (const width of [1440, 375])
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 960 });
      await page.evaluate((value) => globalThis.sessionStorage.setItem("test-next-theme", value), theme);
      await page.goto("/history/" + initial.trace_id);
      await expect(cards.first()).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => globalThis.document.documentElement.classList.contains("dark")))
        .toBe(theme === "dark");
      const button = cards.first().getByRole("button", { name: /根拠を表示/ });
      await button.scrollIntoViewIfNeeded();
      await button.focus();
      await expect(button).toBeFocused();
      expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth)).toBe(true);
      safe(await page.locator("body").innerText());
      await shot(page, "C2-" + width + "-" + theme);
    }

  // 入力欄のある画面は撮影せず、修正の案内が表示されることを確かめる。
  await page.goto("/search?question=Synthetic&search_answer_profile_id=" + profile);
  await expect(query).toHaveValue("Synthetic");
  await query.fill(email + "。");
  await page.getByRole("button", { name: "送信", exact: true }).press("Enter");
  await expect(page.getByTestId("search-guardrail-warning")).toContainText("質問し直してください");
}
