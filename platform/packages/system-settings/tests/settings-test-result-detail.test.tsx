// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { SettingsTestResultPanel } from "../src/oci/SettingsTestResultPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("設定テストのエラー本文", () => {
  it.each([null, "", "   "])("本文が %j なら空の詳細を出さない", (rawError) => {
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      act(() => root.render(<SettingsTestResultPanel tone="danger" message="失敗しました。" rawError={rawError} />));
      expect(host.textContent).not.toContain("エラーの詳細");
      expect(host.querySelector("details")).toBeNull();
    } finally { act(() => root.unmount()); }
  });

  it("伏せた本文は HTML として実行せず文字として詳細に出す", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const rawError = 'HTTP 400: output token limit exceeded\n<secret> <script>alert(1)</script>';
    try {
      act(() => root.render(<SettingsTestResultPanel tone="danger" message="失敗しました。" errorType="HTTPStatusError" rawError={rawError} />));
      expect(host.textContent).toContain("HTTPStatusError");
      expect(host.textContent).toContain(rawError);
      expect(host.querySelector("script")).toBeNull();
      expect(host.querySelector("details")?.open).toBe(true);
    } finally { act(() => root.unmount()); }
  });
});

describe("成功は 1 行、失敗と警告はパネル（#7427）", () => {
  const render = (tone: "success" | "warning" | "danger") => {
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() =>
      root.render(
        <SettingsTestResultPanel tone={tone} message="結果の文。" elapsedMs={9} checkedAt="12/30 00:56" details={[{ label: "network_call", value: true }]}>
          <ol data-testid="stages" />
        </SettingsTestResultPanel>,
      ),
    );
    return { host, unmount: () => act(() => root.unmount()) };
  };

  it("成功は塗りの面を使わず、段階と技術的な詳細を閉じた「詳細」に入れる", () => {
    const { host, unmount } = render("success");
    try {
      expect(host.querySelector('[class*="bg-success"]')).toBeNull();
      expect(host.querySelector('[role="status"]')?.textContent).toContain("結果の文。");
      expect(host.textContent).toContain("9 ms");
      expect(host.textContent).toContain("12/30 00:56");
      expect(host.querySelector("details")?.open).toBe(false);
      expect(host.querySelector('details [data-testid="stages"]')).not.toBeNull();
    } finally { unmount(); }
  });

  it.each(["warning", "danger"] as const)("%s はパネルのまま、段階を畳まずに出す", (tone) => {
    const { host, unmount } = render(tone);
    try {
      expect(host.querySelector(`[class*="bg-${tone}"]`)).not.toBeNull();
      expect(host.querySelector('[data-testid="stages"]')?.closest("details")).toBeNull();
    } finally { unmount(); }
  });
});
