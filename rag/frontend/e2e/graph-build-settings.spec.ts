import { expect, test, type Page } from "./fixtures/test";
import { expectNoPageOverflow, mockAuthUser, mockLocalAuth, openSidebarNav } from "./_helpers";

const blocked = "保存済みの設定では Graph を実行できません。";

async function graphModel(page: Page, region = "ap-osaka-1") {
  await mockLocalAuth(page);
  const policy = {
    generation_model: "generation-a", generation_region: region, reasoning_effort: "low", max_concurrent: 2, max_documents: 1000, timeout_seconds: 3600,
  };
  const writes: { revision: number; policy: typeof policy }[] = [];
  const state = { conflict: false, revision: 3, embedding: "embedding-a", reasons: [] as string[] };
  await page.route("**/api/settings/graph-policy", async (route) => {
    const req = route.request();
    if (req.method() === "PATCH") {
      writes.push(req.postDataJSON());
      if (state.conflict) return route.fulfill({ status: 409, json: { data: null, error_messages: ["合成"], warning_messages: [] } });
      Object.assign(policy, req.postDataJSON().policy);
      state.revision += 1;
    }
    const reasons = [...state.reasons, ...(policy.generation_model && state.embedding ? [] : ["MISSING_MODEL"])];
    return route.fulfill({ json: { data: {
      policy, revision: state.revision, generation_regions: ["ap-osaka-1", "us-chicago-1"],
      embedding_region: "ap-osaka-1", embedding_model: state.embedding, database_ready: true,
      credential_configured: true, reasons, can_start: !reasons.length,
    }, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/settings/graph-build");
  const card = page.getByTestId("graph-policy");
  await expect(page.getByRole("heading", { name: "Graph の構築", exact: true, level: 1 })).toBeVisible();
  // 実行できるときは案内の枠を出さない（messaging.md §10.2。#7068）。
  await expect(card.getByLabel("抽出モデル ID")).toBeVisible();
  await expect(card.getByRole("status")).toHaveCount(0);
  return { writes, state, card, save: card.getByRole("button", { name: "Graph の設定を保存" }) };
}

test("Graph の共通設定は実行の上限を検証し、抽出モデル ID を空にすると構築を止める", { tag: "@responsive" }, async ({ page }) => {
  const { card, save, writes } = await graphModel(page);
  await expect(save).toBeDisabled();
  const concurrent = card.getByLabel(/同時実行数/);
  // 1 日の回数と、1 回・1 日の文字数の上限は無い（#7043）。
  await expect(card.getByText(/1 日の|文字数/)).toHaveCount(0);
  await concurrent.fill("65");
  await expect(card.getByText("1～64 の整数を入力してください。")).toBeVisible();
  await expect(save).toBeDisabled();
  await concurrent.fill("3");
  await card.getByLabel("抽出モデル ID").fill("");
  await save.click();
  await expect(page.getByRole("region", { name: "通知", exact: true }).getByText("Graph の設定を保存しました。").first()).toBeVisible();
  expect(writes[0]).toEqual({ revision: 3, policy: {
    generation_model: "", generation_region: "ap-osaka-1", reasoning_effort: "low", max_concurrent: 3, max_documents: 1000, timeout_seconds: 3600,
  } });
  await expect(card.getByText(blocked)).toBeVisible();
  await expect(card.getByText("抽出モデル ID を入力して保存してください。")).toBeVisible();
  // この画面で直せる原因なので、ほかの画面への導線は出さない。
  await expect(card.getByRole("link")).toHaveCount(0);
  expect(writes[0].policy).not.toHaveProperty("embedding_model");
  await card.getByLabel("抽出モデル ID").fill("generation-b");
  await save.click();
  await expect(card.getByText(blocked)).toHaveCount(0);
  expect(writes[1]).toMatchObject({ revision: 4, policy: { generation_model: "generation-b" } });
  await expectNoPageOverflow(page);
});

test("Graph の構築の推論の量を、登録モデルと同じ選択肢から選んで保存できる（#7024）", { tag: "@responsive" }, async ({ page }) => {
  const { card, save, writes } = await graphModel(page);
  const effort = card.getByRole("combobox", { name: "推論の量" });
  await expect(effort).toHaveText("low");
  await expect(effort).toHaveAccessibleDescription("none は指定を送らず、モデルの既定を使います。");
  // 並びは登録モデルの一覧と同じ（モデル → 接続先 → 推論の量）。
  const order = await card.locator("#graph-model, #graph-region, #graph-reasoning-effort").evaluateAll((items) => items.map((item) => item.id));
  expect(order).toEqual(["graph-model", "graph-region", "graph-reasoning-effort"]);
  await effort.click();
  await expect(page.getByRole("option")).toHaveText(["none（送らない）", "low", "medium", "high"]);
  await page.getByRole("option", { name: "none（送らない）" }).click();
  await save.click();
  await expect(page.getByRole("region", { name: "通知", exact: true }).getByText("Graph の設定を保存しました。").first()).toBeVisible();
  expect(writes[0]).toMatchObject({ revision: 3, policy: { reasoning_effort: "none", generation_model: "generation-a" } });
  await page.reload();
  await expect(effort).toHaveText("none（送らない）");
  await expectNoPageOverflow(page);
});

test("Graph の抽出先は埋め込みと同じリージョンから選び、保存済みの東京は選び直しを案内する（#7041）", { tag: "@responsive" }, async ({ page }) => {
  const { card, save, writes } = await graphModel(page, "ap-tokyo-1");
  const region = card.getByRole("combobox", { name: "抽出先のリージョン" });
  const guide = /保存済みの ap-tokyo-1 は選べなくなりました。/;
  await expect(region).toHaveText("ap-tokyo-1");
  await expect(region).toHaveAccessibleDescription(guide);
  await expect(card.getByText(guide)).toBeVisible();
  await expect(region).toHaveAttribute("aria-invalid", "true");
  await card.getByLabel(/同時実行数/).fill("3");
  await save.click();
  await expect(page.getByRole("region", { name: "通知", exact: true }).getByText("Graph の設定を保存しました。").first()).toBeVisible();
  expect(writes[0].policy).toMatchObject({ generation_region: "ap-tokyo-1", max_concurrent: 3 });
  await region.click();
  await expect(page.getByRole("option")).toHaveText(["ap-osaka-1", "us-chicago-1"]);
  await page.getByRole("option", { name: "us-chicago-1" }).click();
  await expect(region).toHaveText("us-chicago-1");
  await expect(card.getByText(guide)).toHaveCount(0);
  await expect(region).not.toHaveAttribute("aria-invalid", "true");
  await save.click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].policy.generation_region).toBe("us-chicago-1");
  await expectNoPageOverflow(page);
});

test("Graph の共通設定は競合時に変更を残し、再読み込みまで保存しない", { tag: "@responsive" }, async ({ page }) => {
  const { state, card, save, writes } = await graphModel(page);
  state.conflict = true;
  const model = card.getByLabel("抽出モデル ID");
  await model.fill("generation-b");
  await save.click();
  await expect(card.getByText(/別の管理者が設定を変更/)).toBeVisible();
  await expect(model).toHaveValue("generation-b");
  await expect(save).toBeDisabled();
  await card.getByRole("button", { name: "変更を破棄して再読み込み" }).click();
  await expect(model).toHaveValue("generation-a");
  expect(writes).toHaveLength(1);
});

test("Graph の構築は実体・別名索引の直後に出て、専用の権限だけで開ける（#7045）", { tag: "@responsive" }, async ({ page }) => {
  await graphModel(page);
  await mockAuthUser(page, { permissions: ["menu.settings_pipeline", "menu.settings_entity_index", "menu.settings_graph_build"] });
  await page.goto("/settings/pipeline");
  await expect(page.getByRole("link", { name: "Graph の構築 の設定を開く" })).toHaveAttribute("href", "/settings/graph-build");
  const sidebar = await openSidebarNav(page);
  const hrefs = await sidebar.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(hrefs.indexOf("/settings/graph-build")).toBe(hrefs.indexOf("/settings/entity-index") + 1);
  // モデルの権限だけでは開けない。
  await mockAuthUser(page, { permissions: ["menu.settings_model"] });
  await page.goto("/settings/graph-build");
  await expect(page).not.toHaveURL(/graph-build$/);
});

test("Graph を実行できないときは原因を出し、開ける画面への導線だけを出す（#7068）", { tag: "@responsive" }, async ({ page }) => {
  const { state, card } = await graphModel(page);
  Object.assign(state, { reasons: ["MISSING_CREDENTIAL"], embedding: "" });
  await page.reload();
  await expect(card.getByText(blocked)).toBeVisible();
  await expect(card.getByRole("link", { name: "Graph Credential を開く" })).toHaveAttribute("href", "/settings/graph-credential");
  await expect(card.getByRole("link", { name: "モデル設定を開く" })).toHaveAttribute("href", "/settings/model");
  await expect(card.getByText(/システム管理者に連絡/)).toHaveCount(0);
  await expectNoPageOverflow(page);
  // 移動先の権限が無ければ導線を出さず、依頼を案内する。
  await mockAuthUser(page, { permissions: ["menu.settings_graph_build"] });
  await page.goto("/settings/graph-build");
  await expect(card.getByText(blocked)).toBeVisible();
  await expect(card.getByText(/システム管理者に連絡して、/)).toHaveCount(2);
  await expect(card.getByRole("link")).toHaveCount(0);
  // 直す画面の無い原因は、文だけを出す。
  Object.assign(state, { reasons: ["DATABASE_UNAVAILABLE"], embedding: "embedding-a" });
  await page.reload();
  await expect(card.getByText(/データベースで Graph の機能を利用できません。/)).toBeVisible();
  await expect(card.getByRole("link")).toHaveCount(0);
  // DB の権限の不足は、権限の名前を出す（#7199）。
  Object.assign(state, { reasons: ["MISSING_PROPERTY_GRAPH_PRIVILEGE"] });
  await page.reload();
  await expect(card.getByText(/システム権限 CREATE PROPERTY GRAPH がありません。/)).toBeVisible();
  await expect(card.getByText(/データベースで Graph の機能を利用できません。/)).toHaveCount(0);
  await expect(card.getByRole("link")).toHaveCount(0);
  // 差分の反映に使う常駐のジョブの権限も、構築の前に出す（D-7325）。
  Object.assign(state, { reasons: ["MISSING_DML_MAINTENANCE_PRIVILEGE"] });
  await page.reload();
  await expect(card.getByText(/CREATE JOB・CREATE TRIGGER、DBMS_AQ・DBMS_AQADM の実行/)).toBeVisible();
  await expectNoPageOverflow(page);
});
