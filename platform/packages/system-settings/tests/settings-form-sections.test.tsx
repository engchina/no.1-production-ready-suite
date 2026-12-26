// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADB_INFO_QUERY_KEY,
  AnswerNoticeSettingsPage,
  ChatAttachmentSettingsPage,
  DATABASE_SETTINGS_QUERY_KEY,
  DatabaseSettingsPage,
  ModelSettingsPage,
  OciSettingsPage,
  TraceRecordingSettingsPage,
  UploadStorageSettingsPage,
  type AdbInfoData,
  type AnswerNoticeSettingsData,
  type DatabaseSettingsApi,
  type DatabaseSettingsData,
  type ModelSettingsData,
  type OciSettingsApi,
  type UploadStorageSettingsData,
} from "../src";

// 設定のカードのフォームの確定の行（#6312・#6313）。
// - 保存の後は変更が無いので保存は押せなくなるが、押した保存はフォーカスを保つ（aria-disabled。buttons.md §8）。
//   保存中に入力欄を無効にする fieldset は、操作の行を包まない。
// - 「変更を破棄」は区画の欄だけを戻す。データベースの「表示」で取り出した保存済みのパスワードは変更に数えない。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const never = () => new Promise<never>(() => undefined);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flush() {
  for (let i = 0; i < 20; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function render(node: ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConfirmProvider>{node}</ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await flush();
}

function element<T extends Element>(selector: string, scope: ParentNode = host): T {
  const found = scope.querySelector<T>(selector);
  if (!found) throw new Error(`${selector} が無い`);
  return found;
}

/** 欄を含む form の確定の行の操作（save / discard）。 */
function formAction(fieldSelector: string, id: "save" | "discard") {
  const form = element(fieldSelector).closest("form");
  if (!form) throw new Error(`${fieldSelector} の form が無い`);
  return element<HTMLButtonElement>(`button[data-form-action-id="${id}"]`, form);
}

async function typeInto(selector: string, value: string) {
  const input = element<HTMLInputElement | HTMLTextAreaElement>(selector);
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/**
 * キーボードで押したのと同じく、フォーカスしてから押す。
 * TanStack Query は mutation の状態の通知を setTimeout(0) で配るので、押した後に 1 回まわして保存中の描き直しまで待つ
 * （待たないと、CI の遅い実行で保存中の aria-disabled が付く前に確かめてしまう。#6335）。
 */
async function press(button: HTMLButtonElement) {
  await act(async () => {
    button.focus();
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 押した保存: ネイティブの disabled にならず（fieldset にも包まれず）、フォーカスが残る。 */
function expectPressedSaveKeepsFocus(button: HTMLButtonElement) {
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.matches(":disabled")).toBe(false);
  expect(button.closest("fieldset:disabled")).toBeNull();
  expect(document.activeElement).toBe(button);
}

/**
 * 保存中（入力欄は無効・押した保存はフォーカスを保つ）→ 保存の後（変更が無いので押せないが、フォーカスは残る）を確かめる。
 * `fieldSelector` は保存中に無効になる入力欄。`save` は描き直しの後も同じボタンを取り直す。
 */
async function expectSaveKeepsFocusThroughCompletion(
  save: () => HTMLButtonElement,
  fieldSelector: string,
  complete: () => void,
) {
  await press(save());
  expectPressedSaveKeepsFocus(save());
  expect(element(fieldSelector).closest("fieldset")?.disabled).toBe(true);

  await act(async () => complete());
  await flush();

  expectPressedSaveKeepsFocus(save());
  expect(element(fieldSelector).closest("fieldset")?.disabled).toBe(false);
}

describe("保存の後も押した保存にフォーカスが残る（#6313・buttons.md §8）", () => {
  it("軌跡の記録", async () => {
    const pending = deferred<{ enabled: boolean }>();
    await render(<TraceRecordingSettingsPage api={{ get: async () => ({ enabled: false }), update: () => pending.promise }} />);
    await act(async () => element<HTMLButtonElement>('[role="switch"]').click());

    await expectSaveKeepsFocusThroughCompletion(
      () => formAction('[role="switch"]', "save"),
      '[role="switch"]',
      () => pending.resolve({ enabled: true }),
    );
  });

  it("チャットの添付", async () => {
    const data = { enabled: false, max_bytes: 50 * 1024 * 1024, max_files: 5, ttl_hours: 24 };
    const pending = deferred<typeof data>();
    await render(<ChatAttachmentSettingsPage api={{ get: async () => data, update: () => pending.promise }} />);
    await act(async () => element<HTMLButtonElement>('[role="switch"]').click());

    await expectSaveKeepsFocusThroughCompletion(
      () => formAction('[role="switch"]', "save"),
      '[role="switch"]',
      () => pending.resolve({ ...data, enabled: true }),
    );
  });

  it("回答の注記", async () => {
    const data: AnswerNoticeSettingsData = {
      enabled: true,
      text: null,
      default_text: "既定の注記",
      contact: null,
      default_contact: "既定の窓口",
      contact_template: "解決しない場合は、{contact}へお問い合わせください。",
      effective_text: "既定の注記",
      max_chars: 500,
      contact_max_chars: 200,
      updated_at: null,
    };
    const pending = deferred<AnswerNoticeSettingsData>();
    await render(<AnswerNoticeSettingsPage api={{ get: async () => data, update: () => pending.promise }} />);
    await typeInto("#answer-notice-contact", "合成の窓口");

    await expectSaveKeepsFocusThroughCompletion(
      () => formAction("#answer-notice-contact", "save"),
      "#answer-notice-contact",
      () => pending.resolve({ ...data, contact: "合成の窓口" }),
    );
  });

  it("アップロード保存先", async () => {
    const data: UploadStorageSettingsData = {
      backend: "local",
      local_storage_dir: "/data/uploads-a",
      object_storage_region: "ap-osaka-1",
      object_storage_namespace: "",
      object_storage_bucket: "",
      readiness: "ok",
      max_upload_bytes: 1,
      config_source: "runtime",
    };
    const pending = deferred<UploadStorageSettingsData>();
    await render(
      <UploadStorageSettingsPage
        api={{ get: async () => data, update: () => pending.promise, test: never }}
        onOpenOciSettings={() => undefined}
      />,
    );
    await typeInto("#upload-storage-local-dir", "/data/uploads-b");

    await expectSaveKeepsFocusThroughCompletion(
      () => formAction("#upload-storage-local-dir", "save"),
      "#upload-storage-local-dir",
      () => pending.resolve({ ...data, local_storage_dir: "/data/uploads-b" }),
    );
  });

  it("モデル設定（区画ごとの保存）", async () => {
    const pending = deferred<ModelSettingsData>();
    await render(
      <ModelSettingsPage
        api={{ getModelSettings: async () => modelData(), updateModelSettings: () => pending.promise, testModelSettings: never }}
      />,
    );
    await typeInto("#genai-rerank-model", "rerank-b");

    await expectSaveKeepsFocusThroughCompletion(
      () => formAction("#genai-rerank-model", "save"),
      "#genai-rerank-model",
      () => pending.resolve(modelData("rev-2", { rerank_model: "rerank-b" })),
    );
  });
});

function modelData(
  revision = "rev-1",
  generative: Partial<ModelSettingsData["settings"]["generative_ai"]> = {},
): ModelSettingsData {
  return {
    settings: {
      enterprise_ai: {
        connections: [
          {
            connection_id: "primary",
            endpoint: "https://primary.example",
            project_ocid: "ocid1.generativeaiproject.oc1..primary",
            api_key: "",
            has_api_key: true,
            clear_api_key: false,
          },
        ],
        models: [{ model_id: "vlm", display_name: "モデル A", vision_enabled: true, connection_id: "primary" }],
        default_text_model_id: "vlm",
        default_vision_model_id: "vlm",
        api_path: "/responses",
        vlm_input_mode: "auto",
        text_payload_template: "",
        vision_payload_template: "",
        text_response_path: "",
        vision_response_path: "",
        timeout_seconds: 600,
        max_retries: 3,
      },
      generative_ai: {
        embedding_model: "cohere.embed-v4.0",
        embedding_dim: 1536,
        rerank_model: "rerank-a",
        ...generative,
      },
    },
    model_settings_file: "model-settings.json",
    source: "runtime",
    secret_source: "environment",
    legacy_secret_detected: false,
    revision,
  };
}

describe("「変更を破棄」は区画の欄だけを戻す（#6312）", () => {
  it("モデル設定: 区画 A（Generative AI）と B（登録モデル）を変え、A を破棄すると B の入力は残る", async () => {
    await render(
      <ModelSettingsPage api={{ getModelSettings: async () => modelData(), updateModelSettings: never, testModelSettings: never }} />,
    );
    const displayName = "#enterprise-model-0-display-name";
    expect(formAction("#genai-rerank-model", "discard").matches(":disabled")).toBe(true);
    expect(formAction("#genai-rerank-model", "save").matches(":disabled")).toBe(true);

    await typeInto("#genai-rerank-model", "rerank-b");
    await typeInto(displayName, "モデル B");
    expect(formAction("#genai-rerank-model", "discard").matches(":disabled")).toBe(false);
    expect(formAction(displayName, "discard").matches(":disabled")).toBe(false);

    await press(formAction("#genai-rerank-model", "discard"));

    expect(element<HTMLInputElement>("#genai-rerank-model").value).toBe("rerank-a");
    expect(formAction("#genai-rerank-model", "save").matches(":disabled")).toBe(true);
    expect(element<HTMLInputElement>(displayName).value).toBe("モデル B");
    expect(formAction(displayName, "save").matches(":disabled")).toBe(false);
    expect(element(displayName).closest("form")?.textContent).toContain("未保存の変更があります。");
  });

  it("OCI: 認証の区画を破棄しても、Object Storage の入力は残る", async () => {
    const readOciObjectStorageNamespace = vi.fn(async () => ({ namespace: "synthetic-ns" }));
    const api: OciSettingsApi = {
      getOciSettings: async () => ({
        config_file: "~/.oci/config",
        profile: "DEFAULT",
        user: "ocid1.user.oc1..aaaaaaaa",
        fingerprint: "12:34:56:78:90:ab:cd:ef:12:34:56:78:90:ab:cd:ef",
        tenancy: "ocid1.tenancy.oc1..aaaaaaaa",
        region: "ap-osaka-1",
        key_file: "~/.oci/key.pem",
        key_file_exists: true,
        config_file_exists: true,
        config_source: "runtime",
      }),
      getUploadStorageSettings: async () => ({
        backend: "local",
        local_storage_dir: "/data",
        object_storage_region: "ap-osaka-1",
        object_storage_namespace: "",
        object_storage_bucket: "",
        readiness: "ok",
        max_upload_bytes: 1,
        config_source: "runtime",
      }),
      updateOciSettings: never,
      updateOciObjectStorageSettings: never,
      readOciConfig: never,
      testOciConfig: never,
      readOciObjectStorageNamespace,
      uploadOciPrivateKey: never,
    };
    await render(<OciSettingsPage api={api} />);

    await typeInto("#oci-user-ocid", "ocid1.user.oc1..bbbbbbbb");
    const fetchNamespace = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      (button.getAttribute("aria-label") ?? "").includes("ネームスペース"),
    );
    if (!fetchNamespace) throw new Error("ネームスペースの取得のボタンが無い");
    await press(fetchNamespace);
    await flush();
    expect(readOciObjectStorageNamespace).toHaveBeenCalledTimes(1);
    expect(element<HTMLInputElement>("#oci-object-storage-namespace").value).toBe("synthetic-ns");

    const authDiscard = element<HTMLButtonElement>('button[aria-label="OCI 認証設定: 変更を破棄"]');
    const storageSave = element<HTMLButtonElement>('button[aria-label="Object Storage: 保存"]');
    expect(storageSave.matches(":disabled")).toBe(false);
    await press(authDiscard);

    expect(element<HTMLInputElement>("#oci-user-ocid").value).toBe("ocid1.user.oc1..aaaaaaaa");
    expect(element<HTMLButtonElement>('button[aria-label="OCI 認証設定: 保存"]').matches(":disabled")).toBe(true);
    expect(element<HTMLInputElement>("#oci-object-storage-namespace").value).toBe("synthetic-ns");
    expect(element<HTMLButtonElement>('button[aria-label="Object Storage: 保存"]').matches(":disabled")).toBe(false);
    expect(element<HTMLButtonElement>('button[aria-label="Object Storage: 変更を破棄"]').matches(":disabled")).toBe(false);
  });

  it("データベース: 「表示」で保存済みのパスワードを出しても変更に数えず、書き換えた後の破棄で戻る", async () => {
    const settings: DatabaseSettingsData = {
      user: "app",
      dsn: "db_high",
      driver_mode: "thin",
      connection_security: "wallet_mtls",
      client_lib_dir: "",
      wallet_dir: "/wallet",
      wallet_uploaded: true,
      available_services: ["db_high"],
      has_password: true,
      has_wallet_password: false,
      readiness: "ok",
      embedding_dimension: 1536,
      vector_column: "EMBEDDING",
      adb_ocid: "",
      region: "ap-osaka-1",
      config_source: "runtime",
    };
    const adb: AdbInfoData = { status: "success", message: "", lifecycle_state: "AVAILABLE" };
    const api: DatabaseSettingsApi = {
      getDatabaseSettings: async () => settings,
      updateDatabaseSettings: never,
      uploadDatabaseWallet: never,
      downloadDatabaseWallet: never,
      testDatabaseSettings: never,
      revealDatabasePassword: async () => ({ password: "synthetic-saved-password" }),
      getAdbInfo: async () => adb,
      updateAdbSettings: async () => adb,
      startAdb: never,
      stopAdb: never,
      getAidpIntegration: never,
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, settings);
    client.setQueryData(ADB_INFO_QUERY_KEY, adb);
    await render(<DatabaseSettingsPage api={api} />, client);
    const save = () => formAction("#oracle-user", "save");
    const discard = () => formAction("#oracle-user", "discard");
    expect(save().matches(":disabled")).toBe(true);

    await press(element<HTMLButtonElement>("#oracle-password + button"));
    await flush();
    expect(element<HTMLInputElement>("#oracle-password").value).toBe("synthetic-saved-password");
    // 取り出した保存済みの値は変更ではない。
    expect(save().matches(":disabled")).toBe(true);
    expect(discard().matches(":disabled")).toBe(true);

    await typeInto("#oracle-password", "synthetic-new-password");
    expect(save().matches(":disabled")).toBe(false);
    expect(discard().matches(":disabled")).toBe(false);

    await press(discard());

    expect(element<HTMLInputElement>("#oracle-password").value).toBe("");
    expect(element<HTMLInputElement>("#oracle-password").type).toBe("password");
    expect(save().matches(":disabled")).toBe(true);
    // 押した破棄は押せなくなってもフォーカスを保つ（aria-disabled）。
    expect(discard().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(discard());
  });
});
