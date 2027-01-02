import type { Page } from "@playwright/test";

import { dbUser } from "./fixtures/auth";
import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #2523: 個人の業務 Agent。自分の業務 Agent の作成の権限だけを持つ利用者が作って使い、Agent 管理の承認で
// 組織の業務 Agent として共有する。

const BUILDER = dbUser({
  user_uuid: "22222222-2222-2222-2222-222222222222",
  login_user_id: "builder01",
  display_name: "担当者 A",
  permissions: ["agent.agents.build"],
  allowed_agent_ids: ["default"],
});

function seedPersonalAgent(mockApi: MockApi, overrides: Record<string, unknown> = {}) {
  mockApi.state.agents.push({
    id: "personal-2523",
    name: "Agent P",
    description: "資料を調べて答える",
    instructions: "v1 の指示",
    skill_ids: [],
    model_id: "",
    enabled: true,
    source: "runtime",
    versioned: true,
    versions: [{ version: 1, name: "Agent P", description: "", instructions: "v1 の指示", skill_ids: [], model_id: "", data_scopes: {}, note: "", published_at: MOCK_NOW, published_by: "builder01" }],
    published_version: 1,
    unpublished_changes: false,
    owner_user_uuid: BUILDER.user_uuid,
    share_request: null,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
    ...overrides,
  });
  mockApi.state.creatorDisplayNames[BUILDER.user_uuid] = BUILDER.display_name;
}

async function openObjectAction(page: Page, name: string) {
  const actions = page.getByTestId("agent-object-actions");
  const button = actions.getByRole("button", { name });
  if (await button.count()) {
    await button.click();
  } else {
    await page.getByTestId("agent-object-actions-more").click();
    await page.getByRole("menuitem", { name }).click();
  }
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
]) {
  test(`作成の権限だけの利用者が自分の業務 Agent を作り、公開して共有を申請できる (${viewport.name})`, async ({
    page,
    mockApi,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    mockApi.setCurrentUser(BUILDER);
    await page.goto("/agents");
    await page.getByRole("button", { name: "業務 Agent を作成" }).first().click();

    await page.getByRole("textbox", { name: "名前", exact: true }).fill("Agent Q");
    await page.getByRole("button", { name: "作成", exact: true }).click();
    await expect(page.getByText("Agent を作成しました")).toBeVisible();
    const created = mockApi.state.agents.find((agent) => agent.name === "Agent Q");
    expect(created?.owner_user_uuid).toBe(BUILDER.user_uuid);

    // 持ち主は編集・試す・公開ができる。共有は公開してから申請する。
    await expect(page.getByText("個人", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("tab", { name: "試す" })).toBeVisible();
    const share = page.getByTestId("agent-share");
    await expect(share).toContainText("公開してから申請できます。");
    await expect(share.getByRole("button", { name: "共有を申請" })).toBeDisabled();

    await openObjectAction(page, "公開");
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await dialog.getByRole("button", { name: "公開", exact: true }).click();
    await expect(page.getByText("v1 として公開しました")).toBeVisible();

    await share.getByLabel("Agent 管理への一言").fill("部署で使いたい");
    await share.getByRole("button", { name: "共有を申請" }).click();
    await expect(page.getByText("共有を申請しました")).toBeVisible();
    await expect(share).toContainText("共有を申請しています");
    expect((created?.share_request as { note: string } | null)?.note).toBe("部署で使いたい");
    await expect(page.getByText("共有を申請中").first()).toBeVisible();
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`agent-personal-${viewport.name}.png`), fullPage: true });
  });
}

test("作成の権限だけの利用者は、組織の業務 Agent を変更できない", async ({ page, mockApi }) => {
  mockApi.setCurrentUser(BUILDER);
  await page.goto("/agents?id=default");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const summary = page.getByTestId("agent-summary");
  await expect(summary).toContainText("説明");
  await expect(summary).toContainText("モデル");
  // 下書き・版の履歴は読まない（編集できる人の画面だけ）。
  await expect(page.getByRole("tab", { name: "試す" })).toHaveCount(0);
  await expect(page.getByLabel("指示")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "保存", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("agent-share")).toHaveCount(0);
  expect(mockApi.requests.some((request) => request.path === "/api/agents/default")).toBe(false);
  await expect(page.getByRole("heading", { name: "この機能を利用する権限がありません" })).toHaveCount(0);
  await expectNoPageHorizontalOverflow(page);
  await page.getByTestId("editor-back").click();
  await expect(page.getByTestId("agent-row-default")).toBeVisible();
});

test("Agent 管理は共有の申請を承認し、組織の業務 Agent にする", async ({ page, mockApi }) => {
  seedPersonalAgent(mockApi, {
    share_request: { status: "requested", published_version: 1, note: "部署で使いたい", requested_at: MOCK_NOW, reason: "", decided_at: null },
  });
  await page.goto("/agents");
  const row = page.getByRole("row", { name: /Agent P/ });
  await expect(row).toContainText("個人");
  await expect(row).toContainText("共有を申請中");

  await page.goto("/agents?id=personal-2523");
  const review = page.getByTestId("agent-share-review");
  await expect(review).toContainText("担当者 A さんが共有を申請しています");
  await expect(review).toContainText("部署で使いたい");
  await review.getByRole("button", { name: "承認" }).click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog).toContainText("ロールに割り当てるまで、本人も使えません");
  await dialog.getByRole("button", { name: "承認", exact: true }).click();
  await expect(page.getByText("共有を承認しました。権限管理でロールに割り当ててください", { exact: true })).toBeVisible();

  const agent = mockApi.state.agents.find((item) => item.id === "personal-2523");
  expect(agent?.owner_user_uuid).toBeNull();
  await expect(page.getByTestId("agent-share-review")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "権限管理でロールに割り当てる" })).toBeVisible();
  await expect(page.getByText("個人", { exact: true })).toHaveCount(0);
});

test("Agent 管理は理由を添えて却下し、持ち主に理由が見える", async ({ page, mockApi }) => {
  seedPersonalAgent(mockApi, {
    share_request: { status: "requested", published_version: 1, note: "", requested_at: MOCK_NOW, reason: "", decided_at: null },
  });
  await page.goto("/agents?id=personal-2523");
  const review = page.getByTestId("agent-share-review");
  await review.getByRole("button", { name: "却下" }).click();
  await expect(review.getByText("却下の理由を入力してください。")).toBeVisible();
  await review.getByLabel("却下の理由").fill("評価の問いを足してください");
  await review.getByRole("button", { name: "却下" }).click();
  await expect(page.getByText("共有の申請を却下しました")).toBeVisible();

  mockApi.setCurrentUser(BUILDER);
  await page.goto("/agents?id=personal-2523");
  await expect(page.getByTestId("agent-share-rejected")).toContainText("評価の問いを足してください");
  await expect(page.getByTestId("agent-share").getByRole("button", { name: "共有を申請" })).toBeEnabled();
});

test("申請の後に公開し直した業務 Agent は、申請し直すまで承認できない", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const requested = { status: "requested", published_version: 1, note: "部署で使いたい", requested_at: MOCK_NOW, reason: "", decided_at: null };
  seedPersonalAgent(mockApi, { published_version: 2, share_request: requested });
  const agent = mockApi.state.agents.find((item) => item.id === "personal-2523")!;
  await page.goto("/agents");
  await expect(page.getByRole("row", { name: /Agent P/ })).toContainText("共有の再申請が必要");
  await page.goto("/agents?id=personal-2523");
  const review = page.getByTestId("agent-share-review");
  await expect(review.getByTestId("agent-share-outdated")).toHaveText("申請の後に変わりました。承認するには、申請し直してもらってください。");
  await expect(review.getByRole("button", { name: "承認", exact: true })).toBeDisabled();
  // 却下はできる（理由を持ち主に返せる）。
  await expect(review.getByRole("button", { name: "却下", exact: true })).toBeEnabled();
  await expectNoPageHorizontalOverflow(page);
  await review.screenshot({ path: testInfo.outputPath("agent-share-outdated.png") });

  // 版の記録が無い申請も、申請し直してもらう。
  agent.share_request = { ...requested, published_version: null };
  await page.reload();
  await expect(review.getByTestId("agent-share-outdated")).toContainText("版の記録が無い申請です。");
  await expect(review.getByRole("button", { name: "承認", exact: true })).toBeDisabled();

  // 持ち主は、今の公開の版で申請し直せる。
  mockApi.setCurrentUser(BUILDER);
  await page.reload();
  const share = page.getByTestId("agent-share");
  await expect(share.getByTestId("agent-share-request-outdated")).toContainText("もう一度申請してください。");
  await share.getByRole("button", { name: "共有を申請" }).click();
  await expect(share).toContainText("共有を申請しています");
  expect((agent.share_request as { published_version: number }).published_version).toBe(2);
  await expect(share.getByTestId("agent-share-request-outdated")).toHaveCount(0);
});

test("下書きが公開中の版と違うときは、承認する版の内容を違う項目だけ出す", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedPersonalAgent(mockApi, {
    description: "",
    instructions: "下書きの指示",
    data_scopes: {},
    draft_changed: true,
    unpublished_changes: true,
    share_request: { status: "requested", published_version: 1, note: "", requested_at: MOCK_NOW, reason: "", decided_at: null },
  });
  const agent = mockApi.state.agents.find((item) => item.id === "personal-2523")!;
  Object.assign((agent.versions as Record<string, unknown>[])[0], {
    instructions: "1 行目の指示\n2 行目の指示",
    data_scopes: { rag: { profile_ids: ["profile-a"], default_profile_id: "" } },
  });
  await page.goto("/agents?id=personal-2523");
  const review = page.getByTestId("agent-share-review");
  const differences = review.getByTestId("agent-share-version-differences");
  await expect(differences).toContainText("承認するのは公開中の v1 です。");
  await expect(differences.locator("dt")).toHaveText(["指示", "データの範囲: ナレッジ検索（RAG）"]);
  await expect(differences.locator("dd")).toHaveText(["1 行目の指示\n2 行目の指示", "profile-a"]);
  await expect(review.getByRole("button", { name: "承認", exact: true })).toBeEnabled();
  await expectNoPageHorizontalOverflow(page);
  await review.screenshot({ path: testInfo.outputPath("agent-share-differences.png") });

  // 下書きが公開中の版と同じなら出さない。
  Object.assign(agent, { draft_changed: false, unpublished_changes: false });
  await page.reload();
  await expect(review).toBeVisible();
  await expect(differences).toHaveCount(0);
});

test("持ち主が Agent 管理でもあるときは、今の版で申請し直してから承認できる", async ({ page, mockApi }) => {
  seedPersonalAgent(mockApi, {
    published_version: 2,
    share_request: { status: "requested", published_version: 1, note: "", requested_at: MOCK_NOW, reason: "", decided_at: null },
  });
  mockApi.setCurrentUser(dbUser({ ...BUILDER, permissions: ["agent.admin"] }));
  await page.goto("/agents?id=personal-2523");
  await page.getByTestId("agent-share").getByRole("button", { name: "共有を申請" }).click();
  await expect(page.getByTestId("agent-share-review").getByRole("button", { name: "承認", exact: true })).toBeEnabled();
});

for (const action of ["承認", "却下"] as const) {
  test(`画面を開いた後に公開し直されていたら、${action}せずに最新を読み直す`, async ({ page, mockApi }) => {
    seedPersonalAgent(mockApi, {
      share_request: { status: "requested", published_version: 1, note: "", requested_at: MOCK_NOW, reason: "", decided_at: null },
    });
    const agent = mockApi.state.agents.find((item) => item.id === "personal-2523")!;
    await page.goto("/agents?id=personal-2523");
    const review = page.getByTestId("agent-share-review");
    await review.getByLabel("却下の理由").fill("評価の問いを足してください");
    if (action === "承認") {
      await review.getByRole("button", { name: action, exact: true }).click();
      agent.published_version = 2;
      await page.getByRole("alertdialog").getByRole("button", { name: action, exact: true }).click();
    } else {
      agent.published_version = 2;
      await review.getByRole("button", { name: action, exact: true }).click();
    }
    await expect(page.getByText("ほかの操作で変更されたため、判断を保存しませんでした。最新の内容を確認してください。")).toBeVisible();
    await expect(review.getByTestId("agent-share-outdated")).toBeVisible();
    await expect(review.getByLabel("却下の理由")).toHaveValue("評価の問いを足してください");
    await expect(review.getByRole("alert").filter({ hasText: "できませんでした" })).toHaveCount(0);
    expect((agent.share_request as { status: string }).status).toBe("requested");
    expect(agent.owner_user_uuid).toBe(BUILDER.user_uuid);
  });
}

// #6214: 共有の申請・承認・却下の失敗は、操作ごとの文で、押したボタンの直下の固定の面（FormStatus）に出す。
// 入力を直して押し直す操作なので、通知（Toast）には出さない（messaging.md §3.3・§4.2）。
function shareFailure(message: string) {
  return {
    status: 409,
    contentType: "application/json",
    body: JSON.stringify({ data: null, error_messages: [message], warning_messages: [] }),
  };
}

/** 失敗の面が、押したボタンの直下・同じ区画の中にあり、通知には出ていない。 */
async function expectFailureBelow(page: Page, region: ReturnType<Page["getByTestId"]>, buttonName: string, text: string) {
  const failure = region.getByRole("alert").filter({ hasText: text });
  await expect(failure).toHaveText(text);
  const buttonBox = (await region.getByRole("button", { name: buttonName, exact: true }).boundingBox())!;
  const failureBox = (await failure.boundingBox())!;
  const regionBox = (await region.boundingBox())!;
  expect(failureBox.y).toBeGreaterThanOrEqual(buttonBox.y + buttonBox.height);
  expect(failureBox.y - (buttonBox.y + buttonBox.height)).toBeLessThanOrEqual(16);
  expect(failureBox.y + failureBox.height).toBeLessThanOrEqual(regionBox.y + regionBox.height);
  await expect(page.getByRole("region", { name: "通知", exact: true }).getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("操作を完了できませんでした", { exact: false })).toHaveCount(0);
}

test("共有の申請の失敗は、申請のボタンの直下に申請の文で出し、入力した一言を残す（#6214）", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedPersonalAgent(mockApi);
  mockApi.setCurrentUser(BUILDER);
  let fail = true;
  await page.route("**/api/agents/personal-2523/share-request", (route) =>
    fail ? route.fulfill(shareFailure("公開した版が無いため、共有を申請できません。")) : route.fallback(),
  );
  await page.goto("/agents?id=personal-2523");
  const share = page.getByTestId("agent-share");
  await share.getByLabel("Agent 管理への一言").fill("部署で使いたい");
  await share.getByRole("button", { name: "共有を申請" }).click();
  await expectFailureBelow(page, share, "共有を申請", "共有を申請できませんでした。公開した版が無いため、共有を申請できません。");
  await expect(share.getByLabel("Agent 管理への一言")).toHaveValue("部署で使いたい");
  await expectNoPageHorizontalOverflow(page);
  await share.screenshot({ path: testInfo.outputPath("agent-share-request-failed.png") });

  // 押し直して通れば、失敗を消して成功を知らせる。
  fail = false;
  await share.getByRole("button", { name: "共有を申請" }).click();
  await expect(page.getByText("共有を申請しました")).toBeVisible();
  await expect(share.getByRole("alert")).toHaveCount(0);
});

test("共有の承認・却下の失敗は、それぞれのボタンの直下に操作ごとの文で出す（#6214）", async ({ page, mockApi }) => {
  seedPersonalAgent(mockApi, {
    share_request: { status: "requested", published_version: 1, note: "部署で使いたい", requested_at: MOCK_NOW, reason: "", decided_at: null },
  });
  await page.route("**/api/agents/personal-2523/share-request/reject", (route) =>
    route.fulfill(shareFailure("この申請はすでに判断されています。")),
  );
  // JSON でない応答（組み込みの SyntaxError）。英語の例外の文は出さず、予備の文にする。
  await page.route("**/api/agents/personal-2523/share-request/approve", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<html></html>" }),
  );
  await page.goto("/agents?id=personal-2523");
  const review = page.getByTestId("agent-share-review");

  await review.getByLabel("却下の理由").fill("評価の問いを足してください");
  await review.getByRole("button", { name: "却下", exact: true }).click();
  await expectFailureBelow(page, review, "却下", "共有の申請を却下できませんでした。この申請はすでに判断されています。");
  await expect(review.getByLabel("却下の理由")).toHaveValue("評価の問いを足してください");

  await review.getByRole("button", { name: "承認", exact: true }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "承認", exact: true }).click();
  const approveFailure = "共有を承認できませんでした。時間をおいてもう一度実行してください。";
  await expect(review.getByRole("alert").filter({ hasText: approveFailure })).toHaveText(approveFailure);
  await expect(review).not.toContainText("JSON");
  // 承認の失敗は承認のボタンの直下（却下の理由の欄より上）。却下の失敗は却下のボタンの下に残る。
  const approveBox = (await review.getByRole("button", { name: "承認", exact: true }).boundingBox())!;
  const approveFailureBox = (await review.getByRole("alert").filter({ hasText: approveFailure }).boundingBox())!;
  const reasonBox = (await review.getByLabel("却下の理由").boundingBox())!;
  expect(approveFailureBox.y).toBeGreaterThanOrEqual(approveBox.y + approveBox.height);
  expect(approveFailureBox.y + approveFailureBox.height).toBeLessThanOrEqual(reasonBox.y);
  await expect(review.getByRole("alert")).toHaveCount(2);
  await expect(page.getByRole("region", { name: "通知", exact: true }).getByRole("alert")).toHaveCount(0);
});

test("共有の承認後は申請した本人に割り当て待ちを案内する", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedPersonalAgent(mockApi, { owner_user_uuid: null, share_request: {
    status: "approved", requested_by_user_uuid: BUILDER.user_uuid, approved_name: "Agent P",
    note: "", reason: "", requested_at: MOCK_NOW, decided_at: MOCK_NOW,
  } });
  mockApi.setCurrentUser(BUILDER);
  await page.goto("/agents");
  await expect(page.getByTestId("agent-share-approved-notice")).toContainText("使うには管理者によるロールへの割り当てが必要です");
  await page.goto("/agents?id=personal-2523");
  await expect(page.getByTestId("agent-share-approved-notice")).toContainText("Agent P");
  await expect(page.getByText("削除されたか、存在しません", { exact: false })).toHaveCount(0);
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("share-approved-notice.png") });
  await page.getByRole("button", { name: "一覧へ戻る" }).click();
  await expect(page.getByRole("heading", { name: "業務 Agent", exact: true }).first()).toBeVisible();
  mockApi.setCurrentUser({ ...BUILDER, allowed_agent_ids: ["personal-2523"] });
  await page.reload();
  await expect(page.getByTestId("agent-share-approved-notice")).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Agent P/ })).toBeVisible();
});

test("共有の申請の一言・却下の理由は普通の欄なので、広い画面でもフォームの最大幅（60rem）で止める（#5851）", async ({ page, mockApi }) => {
  const fieldMetrics = (selector: string) =>
    page.locator(selector).evaluate((node) => ({
      width: node.getBoundingClientRect().width,
      formMax: Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 60,
      grid: node.closest("[data-form-grid]")?.getAttribute("data-form-grid-width") ?? null,
    }));
  seedPersonalAgent(mockApi, { share_request: { status: "requested", published_version: 1, note: "", requested_at: MOCK_NOW, reason: "", decided_at: null } });
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    // Agent 管理（既定の利用者）の却下の理由。
    await page.goto("/agents?id=personal-2523");
    await expect(page.getByTestId("agent-share-review").getByLabel("却下の理由")).toBeVisible();
    const reason = await fieldMetrics("[id$='-share-reject-reason']");
    expect(reason.grid, `${width}px`).toBe("form");
    expect(reason.width, `${width}px`).toBeLessThanOrEqual(reason.formMax + 1);
  }
  const agent = mockApi.state.agents.find((item) => item.id === "personal-2523")!;
  agent.share_request = null;
  mockApi.setCurrentUser(BUILDER);
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    // 持ち主の申請の一言。
    await page.goto("/agents?id=personal-2523");
    await expect(page.getByTestId("agent-share").getByLabel("Agent 管理への一言")).toBeVisible();
    const note = await fieldMetrics("[id$='-share-note']");
    expect(note.grid, `${width}px`).toBe("form");
    expect(note.width, `${width}px`).toBeLessThanOrEqual(note.formMax + 1);
  }
});
