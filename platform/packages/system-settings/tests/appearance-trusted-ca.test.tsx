// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppearanceSettingsPage } from "../src/appearance/AppearanceSettingsPage";
import type { TrustedCaApi, TrustedCaCertificate } from "../src/appearance/TrustedCaCard";

// #6469: 信頼する CA 証明書は system_admin のときだけ（製品が API を渡したときだけ）区画を出す。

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

const expired: TrustedCaCertificate = {
  fingerprint_sha256: "AA:BB",
  subject: "CN=Test Private CA",
  issuer: "CN=Test Private CA",
  not_before: "2025-01-01T00:00:00+00:00",
  not_after: "2026-01-01T00:00:00+00:00",
  expired: true,
  added_by: "admin",
  added_at: "2026-12-15T00:00:00+00:00",
};

async function render(trustedCaApi?: TrustedCaApi) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ConfirmProvider>
            <AppearanceSettingsPage
              theme="light"
              onThemeChange={() => undefined}
              probeCaCertificate={async () => false}
              trustedCaApi={trustedCaApi}
            />
          </ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("信頼する CA 証明書", () => {
  it("API を渡さない（system_admin でない）ときは区画を出さない", async () => {
    await render();
    expect(host.querySelector('[data-testid="appearance-trusted-ca"]')).toBeNull();
  });

  it("登録した証明書を一覧に出し、期限切れに印を付ける", async () => {
    const api: TrustedCaApi = { list: vi.fn(async () => [expired]), upload: vi.fn(), remove: vi.fn() };
    await render(api);
    const card = host.querySelector('[data-testid="appearance-trusted-ca"]');
    expect(card?.textContent).toContain("信頼する CA 証明書");
    expect(card?.textContent).toContain("CN=Test Private CA");
    expect(card?.textContent).toContain("期限切れ");
    expect(card?.textContent).toContain("全 1 件");
  });

  it("登録が無いときは空の表示を出す", async () => {
    const api: TrustedCaApi = { list: vi.fn(async () => []), upload: vi.fn(), remove: vi.fn() };
    await render(api);
    expect(host.textContent).toContain("登録した CA 証明書はありません。");
  });
});
