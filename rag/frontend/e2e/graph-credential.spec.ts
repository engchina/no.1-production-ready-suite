import { expect, test, type Page } from "./fixtures/test";

import { apiEnvelope, expectNoPageOverflow, mockAuthUser, mockDatabaseReady, mockLocalAuth } from "./_helpers";

// Graph Credential（RAG_OCI_CRED）の状態と作成。カードは NL2SQL の Select AI Credential と共通（#7005）。

const PATH = "/settings/graph-credential";

async function mockCredential(page: Page, initial: { exists?: boolean; missing?: string[] } = {}) {
  const state = { exists: initial.exists ?? false, missing: initial.missing ?? [], fail: false };
  const writes: unknown[] = [];
  await page.route("**/api/settings/graph-credential", async (route) => {
    let operation: string | null = null;
    if (route.request().method() === "POST") {
      writes.push(route.request().postDataJSON());
      if (state.fail) {
        await route.fulfill({
          status: 502,
          json: { data: null, error_messages: ["Graph Credential を Oracle に作成できませんでした。"], warning_messages: [] },
        });
        return;
      }
      operation = state.exists ? "recreated" : "created";
      state.exists = true;
    }
    await route.fulfill({
      json: apiEnvelope({
        credential_name: "RAG_OCI_CRED",
        schema_name: "RAG_APP",
        exists: state.exists,
        oci_auth_ready: !state.missing.length,
        missing_fields: state.missing,
        operation,
      }),
    });
  });
  return { state, writes };
}

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
  await mockDatabaseReady(page);
});

test("確認語を入れて作成し、続けて再作成できる", { tag: "@responsive" }, async ({ page }) => {
  const { writes } = await mockCredential(page);
  await page.goto(PATH);
  await expect(page.getByRole("heading", { name: "Graph Credential", level: 1 })).toBeVisible();
  const card = page.getByTestId("graph-credential-card");
  await expect(card.getByText("RAG_OCI_CRED")).toBeVisible();
  await expect(card.getByText("未作成", { exact: true })).toBeVisible();
  // リージョンは Graph の作成に要らない（NL2SQL だけの欄）。
  await expect(card.getByRole("combobox")).toHaveCount(0);

  const create = card.getByRole("button", { name: "Credential を作成" });
  await expect(create).toBeDisabled();
  await card.getByRole("textbox").fill("ADMIN_EXECUTE");
  await create.click();
  await expect(card.getByTestId("graph-credential-success")).toContainText("Graph Credential を作成しました。");
  await expect(card.getByText("作成済み", { exact: true })).toBeVisible();

  const recreate = card.getByRole("button", { name: "Credential を再作成" });
  await expect(recreate).toBeDisabled();
  await expect(card.getByText(/実行中の Graph の構築と検索は失敗することがあります/)).toBeVisible();
  await card.getByRole("textbox").fill("ADMIN_EXECUTE");
  await recreate.click();
  await expect.poll(() => writes).toEqual([
    { confirmation: "ADMIN_EXECUTE", recreate: false },
    { confirmation: "ADMIN_EXECUTE", recreate: true },
  ]);
  await expectNoPageOverflow(page);
});

test("コンパートメントが未設定なら不足を示し、作成できない", { tag: "@responsive" }, async ({ page }) => {
  await mockCredential(page, { missing: ["compartment"] });
  await page.goto(PATH);
  const card = page.getByTestId("graph-credential-card");
  await expect(card.getByText(/PLATFORM_OCI_COMPARTMENT_ID/)).toBeVisible();
  await expect(card.getByRole("textbox")).toBeDisabled();
  await expect(card.getByRole("button", { name: "Credential を作成" })).toBeDisabled();
  await expectNoPageOverflow(page);
});

test("作成に失敗したら理由を示し、作成済みと表示しない", async ({ page }) => {
  const { state } = await mockCredential(page);
  state.fail = true;
  await page.goto(PATH);
  const card = page.getByTestId("graph-credential-card");
  await card.getByRole("textbox").fill("ADMIN_EXECUTE");
  await card.getByRole("button", { name: "Credential を作成" }).click();
  await expect(card.getByText("Graph Credential を Oracle に作成できませんでした。")).toBeVisible();
  await expect(card.getByText("未作成", { exact: true })).toBeVisible();
  await expect(card.getByTestId("graph-credential-success")).toHaveCount(0);
});

test("権限が無ければ画面を開けない", async ({ page }) => {
  await mockAuthUser(page, { permissions: ["menu.settings_answer_notice"] });
  const { writes } = await mockCredential(page);
  await page.goto(PATH);
  await expect(page.getByTestId("graph-credential-card")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("作成済みなら接続を確認でき、失敗は直し方と一緒に出す（D-7199）", { tag: "@responsive" }, async ({ page }) => {
  const { state } = await mockCredential(page, { exists: true });
  let status = "DENIED";
  let calls = 0;
  await page.route("**/api/settings/graph-credential/check", async (route) => {
    calls += 1;
    await route.fulfill({ json: apiEnvelope({ status, elapsed_ms: 812 }) });
  });
  await page.goto(PATH);
  const card = page.getByTestId("graph-credential-card");
  const check = card.getByRole("button", { name: "接続を確認" });
  const result = card.getByTestId("graph-credential-check-result");
  await expect(check).toBeVisible();
  // 押すまで呼ばない（OCI の利用料がかかる）。
  expect(calls).toBe(0);
  await expect(card.getByText("処理が完了しました")).toHaveCount(0);

  await check.click();
  await expect(result).toContainText("OCI に認証を拒否されました。");
  await expect(result).toContainText("Credential を再作成してください。");
  await expectNoPageOverflow(page);

  // 作り直したら、前の結果を残さない。
  await card.getByRole("textbox").fill("ADMIN_EXECUTE");
  await card.getByRole("button", { name: "Credential を再作成" }).click();
  await expect(card.getByTestId("graph-credential-success")).toBeVisible();
  await expect(result).toHaveCount(0);

  status = "OK";
  await check.click();
  await expect(result).toHaveAttribute("data-tone", "success");

  // 再作成に失敗したら、消えた認証情報の成功を残さない。
  state.fail = true;
  await card.getByRole("textbox").fill("ADMIN_EXECUTE");
  await card.getByRole("button", { name: "Credential を再作成" }).click();
  await expect(card.getByText("Graph Credential を Oracle に作成できませんでした。")).toBeVisible();
  await expect(result).toHaveCount(0);

  // 確認の間に消えていたら、状態も取り直す。
  state.exists = false;
  status = "MISSING";
  await check.click();
  await expect(result).toContainText("Graph Credential が作成されていません。");
  await expect(card.getByText("未作成", { exact: true })).toBeVisible();
  await expect(check).toHaveCount(0);
});
