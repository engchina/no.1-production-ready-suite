// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, useMutation, useQuery } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { OracleCredentialCard, type OracleCredentialCreateRequest, type OracleCredentialData } from "../src";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE: OracleCredentialData = {
  credential_name: "TEST_CRED",
  schema_name: "APP",
  exists: false,
  oci_auth_ready: true,
  missing_fields: [],
};
type Create = (payload: OracleCredentialCreateRequest) => Promise<OracleCredentialData>;

function Harness({ data, create }: { data: OracleCredentialData; create: Create }) {
  const status = useQuery({ queryKey: ["credential"], queryFn: async () => data });
  const change = useMutation({ mutationFn: create });
  return (
    <OracleCredentialCard
      id="test-credential"
      label="Test Credential"
      status={status}
      change={change}
      onExecute={(payload) => change.mutate(payload)}
      errorMessage={() => undefined}
    />
  );
}

async function mount(data: Partial<OracleCredentialData>, create: Create) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const flush = async () => {
    for (let i = 0; i < 10; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness data={{ ...BASE, ...data }} create={create} />
      </QueryClientProvider>,
    ),
  );
  await flush();
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(name)) as HTMLButtonElement;
  const type = async (value: string) => {
    const input = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  return { host, flush, button, type, cleanup };
}

it.each([
  [false, "Credential を作成"],
  [true, "Credential を再作成"],
])("確認語が一致したときだけ実行し、再作成かどうかは今の状態で決める（exists=%s）", async (exists, name) => {
  const create = vi.fn<Create>(async () => ({ ...BASE, exists: true }));
  const card = await mount({ exists }, create);
  try {
    await card.type("ADMIN");
    expect(card.button(name).disabled).toBe(true);
    await card.type("ADMIN_EXECUTE");
    await act(async () => card.button(name).click());
    await card.flush();
    expect(create.mock.calls[0]![0]).toEqual({ confirmation: "ADMIN_EXECUTE", recreate: exists });
    expect(card.host.querySelector('[data-testid="test-credential-success"]')?.textContent).toContain(
      "Test Credential を作成しました。",
    );
    expect(card.host.querySelector("input")!.value).toBe("");
  } finally {
    card.cleanup();
  }
});

it("OCI 認証材料がそろっているときは、その状態の文を出さない（#7447）", async () => {
  const card = await mount({ exists: true }, vi.fn<Create>());
  try {
    expect(card.button("Credential を再作成")).toBeTruthy();
    expect(card.host.textContent).not.toContain("OCI 認証材料");
    expect(card.host.querySelector('[data-testid="execution-confirmation-field"]')?.textContent).toContain("ADMIN_EXECUTE");
  } finally {
    card.cleanup();
  }
});

it("OCI 認証材料が足りないときは不足の項目を出し、実行できない", async () => {
  const create = vi.fn<Create>();
  const card = await mount({ oci_auth_ready: false, missing_fields: ["compartment", "unknown_field"] }, create);
  try {
    expect(card.host.textContent).toContain("PLATFORM_OCI_COMPARTMENT_ID、OCI 認証設定");
    expect(card.host.querySelector("input")!.disabled).toBe(true);
    expect(card.button("Credential を作成").disabled).toBe(true);
    expect(card.button("最新情報を取得")).toBeTruthy();
  } finally {
    card.cleanup();
  }
});

it("失敗したら既定の文を出し、成功の文を出さない", async () => {
  const card = await mount({}, async () => {
    throw new Error("synthetic");
  });
  try {
    await card.type("ADMIN_EXECUTE");
    await act(async () => card.button("Credential を作成").click());
    await card.flush();
    expect(card.host.textContent).toContain("Test Credential を変更できませんでした。");
    expect(card.host.textContent).not.toContain("synthetic");
    expect(card.host.querySelector('[data-testid="test-credential-success"]')).toBeNull();
  } finally {
    card.cleanup();
  }
});
