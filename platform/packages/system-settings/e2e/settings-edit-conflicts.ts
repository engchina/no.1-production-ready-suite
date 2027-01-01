import { createHash } from "node:crypto";

/**
 * 共通の設定の画面で、開いている間にほかの人が保存した内容を黙って上書きしないこと（D-7584・#7588）。
 * 画面は 3 製品で同じなので、確かめ方をここに置き、製品ごとの spec から呼ぶ（製品の API 関数・エラーの形も通す）。
 * platform に Playwright の依存を持たせず、製品から受け取る操作の形だけを宣言する。
 */

interface Route {
  request(): { method(): string; url(): string; headers(): Record<string, string>; postDataJSON(): unknown };
  fulfill(options: { status?: number; json: unknown }): Promise<void>;
  fallback(): Promise<void>;
}
interface Element<L> {
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  setChecked(checked: boolean): Promise<void>;
  getByRole(role: "button" | "alert", options?: { name?: string }): L;
}
interface SettingsPage<L> {
  route(url: string, handler: (route: Route) => Promise<void>): Promise<unknown>;
  goto(url: string): Promise<unknown>;
  evaluate(callback: () => void): Promise<void>;
  locator(selector: string): L;
  getByTestId(id: string): L;
  getByRole(role: "button" | "option" | "alertdialog", options?: { name?: string | RegExp; exact?: boolean }): L;
}
type Expect<L> = ((value: L) => {
  toBeChecked(options: { checked: boolean }): Promise<void>;
  toHaveText(text: string): Promise<void>;
  toHaveValue(value: string): Promise<void>;
  toContainText(text: string): Promise<void>;
  toHaveCount(count: number): Promise<void>;
}) & { poll(callback: () => unknown): { toBe(value: unknown): Promise<void> } };

type Values = Record<string, unknown>;
type Value = string | boolean;

interface SettingsConflictCase {
  name: string;
  path: string;
  /** 読む API と、保存する API（省略は読む API と同じ）。 */
  get: string;
  save?: string;
  initial: Values;
  /** 応答の版の key（既定は `etag`）と、版に入れる項目。 */
  versionKey?: "etag" | "adb_etag" | "object_storage_etag";
  fields: string[];
  /** 先の人の保存。 */
  theirs: Values;
  /** 変える欄の selector。 */
  input: string;
  /** 欄の種類（既定は文字の入力）。 */
  kind?: "select" | "checkbox";
  first: Value;
  theirsShown: Value;
  mine: Value;
  savedKey: string;
  errorTestId: string;
  /** 1 つの画面に保存が複数あるときの、区画の保存の名前。 */
  saveName?: RegExp;
}

const CONFLICT_MESSAGE = "ほかの操作で変更されています。最新の内容を読み込んでください。";

const UPLOAD_STORAGE: Values = {
  backend: "local",
  local_storage_dir: "/u01/data/first",
  object_storage_region: "ap-tokyo-1",
  object_storage_namespace: "namespace-a",
  object_storage_bucket: "",
  readiness: "ok",
  max_upload_bytes: 104857600,
  config_source: "runtime",
};

const DATABASE: Values = {
  user: "app_first",
  dsn: "synthetic_tp",
  driver_mode: "thin",
  connection_security: "wallet_mtls",
  client_lib_dir: "",
  wallet_dir: "/u01/wallet",
  wallet_uploaded: true,
  available_services: ["synthetic_tp"],
  has_password: true,
  has_wallet_password: false,
  readiness: "ok",
  embedding_dimension: 1536,
  vector_column: "VECTOR(1536, FLOAT32)",
  adb_ocid: "ocid1.autonomousdatabase.oc1..synthetic",
  region: "ap-osaka-1",
  config_source: "runtime",
};

const OCI: Values = {
  config_file: "~/.oci/config",
  profile: "DEFAULT",
  user: "ocid1.user.oc1..first",
  fingerprint: "12:34:56:78:90:ab:cd:ef:12:34:56:78:90:ab:cd:ef",
  tenancy: "ocid1.tenancy.oc1..synthetic",
  region: "ap-tokyo-1",
  key_file: "~/.oci/oci_api_key.pem",
  key_file_exists: true,
  config_file_exists: true,
  config_source: "runtime",
};

const ADB_INFO: Values = {
  status: "success",
  message: "データベース情報を取得しました。",
  lifecycle_state: "AVAILABLE",
  display_name: "ADB A",
  region: "ap-osaka-1",
};

export const SETTINGS_CONFLICT_CASES: SettingsConflictCase[] = [
  {
    name: "回答の注意書き",
    path: "/settings/answer-notice",
    get: "/api/settings/answer-notice",
    initial: {
      enabled: true,
      text: "最初の文",
      default_text: "既定の文",
      contact: null,
      default_contact: "既定の窓口",
      effective_text: "最初の文",
      max_chars: 500,
      contact_max_chars: 200,
    },
    fields: ["enabled", "text", "contact"],
    theirs: { text: "先の人の文" },
    input: "#answer-notice-text",
    first: "最初の文",
    theirsShown: "先の人の文",
    mine: "後の人の文",
    savedKey: "text",
    errorTestId: "answer-notice-save-error",
  },
  {
    name: "アップロード保存先",
    path: "/settings/upload-storage",
    get: "/api/settings/upload-storage",
    initial: UPLOAD_STORAGE,
    fields: ["backend", "local_storage_dir", "object_storage_region", "object_storage_namespace", "object_storage_bucket"],
    theirs: { local_storage_dir: "/u01/data/theirs" },
    input: "#upload-storage-local-dir",
    first: "/u01/data/first",
    theirsShown: "/u01/data/theirs",
    mine: "/u01/data/mine",
    savedKey: "local_storage_dir",
    errorTestId: "upload-storage-save-error",
  },
  {
    name: "データベース",
    path: "/settings/database",
    get: "/api/settings/database",
    initial: DATABASE,
    fields: ["user", "dsn", "connection_security"],
    theirs: { user: "app_theirs" },
    input: "#oracle-user",
    first: "app_first",
    theirsShown: "app_theirs",
    mine: "app_mine",
    savedKey: "user",
    errorTestId: "database-save-error",
    saveName: /^データベース設定: 保存$/,
  },
  {
    name: "OCI 認証",
    path: "/settings/oci",
    get: "/api/settings/oci",
    initial: OCI,
    fields: ["user", "fingerprint", "tenancy", "region"],
    theirs: { user: "ocid1.user.oc1..theirs" },
    input: "#oci-user-ocid",
    first: "ocid1.user.oc1..first",
    theirsShown: "ocid1.user.oc1..theirs",
    mine: "ocid1.user.oc1..mine",
    savedKey: "user",
    errorTestId: "settings-oci-save-error",
    saveName: /^OCI 認証.*: 保存$/,
  },
  {
    name: "Object Storage（OCI 認証の画面）",
    path: "/settings/oci",
    get: "/api/settings/upload-storage",
    save: "/api/settings/oci/object-storage",
    initial: UPLOAD_STORAGE,
    versionKey: "object_storage_etag",
    fields: ["object_storage_region", "object_storage_namespace"],
    theirs: { object_storage_region: "us-chicago-1" },
    input: "#oci-object-storage-region",
    kind: "select",
    first: "ap-tokyo-1",
    theirsShown: "us-chicago-1",
    mine: "ap-osaka-1",
    savedKey: "object_storage_region",
    errorTestId: "settings-oci-save-error",
    saveName: /^Object Storage.*: 保存$/,
  },
  {
    name: "ADB のリージョン",
    path: "/settings/database",
    get: "/api/settings/database",
    save: "/api/settings/database/adb/settings",
    initial: DATABASE,
    versionKey: "adb_etag",
    fields: ["adb_ocid", "region"],
    theirs: { region: "us-chicago-1" },
    input: "#adb-region",
    kind: "select",
    first: "ap-osaka-1",
    theirsShown: "us-chicago-1",
    mine: "ap-tokyo-1",
    savedKey: "region",
    errorTestId: "adb-save-error",
    saveName: /^Autonomous Database 管理: 保存$/,
  },
  {
    name: "安全チェック",
    path: "/settings/guardrail",
    get: "/api/settings/guardrail",
    initial: { input_enabled: false, output_enabled: false, oci_configured: true, oci_warning_code: null },
    fields: ["input_enabled", "output_enabled"],
    theirs: { output_enabled: true },
    input: 'input[aria-label="入力を検査する"]',
    kind: "checkbox",
    first: false,
    theirsShown: false,
    mine: true,
    savedKey: "input_enabled",
    errorTestId: "guardrail-save-error",
  },
];

const hash = (fields: readonly string[], values: Values) =>
  createHash("sha256").update(JSON.stringify(fields.map((field) => values[field] ?? null))).digest("hex");

const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });

/** backend（`ensure_edit_version`）と同じ判定をする保存先。画面が読むほかの API は固定の応答。 */
async function mockSettings<L>(page: SettingsPage<L>, target: SettingsConflictCase) {
  const state = { values: { ...target.initial } };
  const versionKey = target.versionKey ?? "etag";
  const body = () => ({
    etag: "fixed",
    adb_etag: "fixed",
    object_storage_etag: "fixed",
    ...state.values,
    [versionKey]: hash(target.fields, state.values),
  });
  await page.route("**/api/settings/oci", (route) => route.fulfill(envelope({ ...OCI, etag: "fixed" })));
  await page.route("**/api/settings/upload-storage", (route) =>
    route.fulfill(envelope({ ...UPLOAD_STORAGE, etag: "fixed", object_storage_etag: "fixed" })),
  );
  await page.route("**/api/settings/database/**", (route) =>
    route.fulfill(
      envelope(
        route.request().url().endsWith("/wallet/download")
          ? { status: "already_configured", settings: body() }
          : ADB_INFO,
      ),
    ),
  );
  await page.route(`**${target.get}`, (route) => route.fulfill(envelope(body())));
  await page.route(`**${target.save ?? target.get}`, async (route) => {
    if (route.request().method() === "GET") {
      await route.fallback();
      return;
    }
    const version = route.request().headers()["if-match"];
    const current = hash(target.fields, state.values);
    if (version !== `"${current}"`) {
      await route.fulfill({
        status: version ? 409 : 428,
        json: {
          data: null,
          error_messages: [version ? CONFLICT_MESSAGE : "版がありません。"],
          warning_messages: [],
          error_code: version ? "EDIT_CONFLICT" : "HTTP_428",
        },
      });
      return;
    }
    const payload = route.request().postDataJSON() as Values;
    for (const field of target.fields) if (field in payload) state.values[field] = payload[field];
    await route.fulfill(
      envelope(
        versionKey === "adb_etag" ? { ...ADB_INFO, settings_etag: hash(target.fields, state.values) } : body(),
      ),
    );
  });
  return state;
}

/** 画面に戻ったときの取り直し（TanStack Query は visibilitychange で取り直す）。 */
async function refetch<L>(page: SettingsPage<L>) {
  await page.evaluate(() => void window.dispatchEvent(new Event("visibilitychange")));
}

/** `onConflict` は競合の知らせが出た所で呼ぶ（撮影・幅の確かめ）。 */
export async function exerciseSettingsConflict<L extends Element<L>>(
  page: SettingsPage<L>,
  expect: Expect<L>,
  target: SettingsConflictCase,
  onConflict?: () => Promise<void>,
) {
  const state = await mockSettings(page, target);
  await page.goto(target.path);
  const field = page.locator(target.input);
  const save = page.getByRole("button", { name: target.saveName ?? "保存", exact: true });
  const enter = async (value: Value) => {
    if (typeof value === "boolean") await field.setChecked(value);
    else if (target.kind === "select") {
      await field.click();
      await page.getByRole("option", { name: value, exact: true }).click();
    } else await field.fill(value);
  };
  const expectShown = async (value: Value) => {
    if (typeof value === "boolean") await expect(field).toBeChecked({ checked: value });
    else if (target.kind === "select") await expect(field).toHaveText(value);
    else await expect(field).toHaveValue(value);
  };
  await expectShown(target.first);
  await enter(target.mine);

  Object.assign(state.values, target.theirs);
  await refetch(page);
  await expectShown(target.mine);
  await save.click();

  const banner = page.getByTestId(target.errorTestId);
  await expect(banner.getByRole("alert")).toContainText(CONFLICT_MESSAGE);
  await expectShown(target.mine);
  await expect
    .poll(() => Object.entries(target.theirs).every(([key, value]) => state.values[key] === value))
    .toBe(true);
  await onConflict?.();

  await banner.getByRole("button", { name: "最新の内容を読み込む" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "破棄して読み込む" }).click();
  await expectShown(target.theirsShown);
  await expect(banner).toHaveCount(0);

  // 読み直した後は、続けて保存できる（1 回目の保存の応答の版で、2 回目も通る）。
  for (const value of [target.mine, target.first]) {
    await enter(value);
    await save.click();
    await expect.poll(() => state.values[target.savedKey]).toBe(value);
    await expectShown(value);
  }
}
