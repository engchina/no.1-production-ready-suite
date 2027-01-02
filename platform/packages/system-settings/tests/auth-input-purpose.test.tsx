// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider, LoginPage, PasswordChangePage, type AuthApi } from "../src";

// WCAG 2.2 の 1.3.5・3.3.8（#6303）: ログインとパスワード変更の欄は目的の autocomplete を持ち、貼り付けと
// パスワード管理ツールの自動入力を止めない。document の <title> は画面の見出し（2.4.2）。
// 規則の正本は platform/docs/design-system/components-fields.md「入力の目的（autocomplete）と認証の入力」。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pending = () => new Promise<never>(() => undefined);
const authApi: AuthApi = { me: pending, login: pending, logout: pending, changePassword: pending };
const routes = { login: "/login", passwordChange: "/password/change" };
const brand = { line1: "Production Ready", line2: "RAG" };

let host: HTMLDivElement;
let root: Root;

function render(node: ReactNode) {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ConfirmProvider>
            <AuthProvider api={authApi}>{node}</AuthProvider>
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
  );
}

function input(id: string): HTMLInputElement {
  const node = host.querySelector<HTMLInputElement>(`#${id}`);
  if (!node) throw new Error(`#${id} がありません`);
  return node;
}

/** 貼り付けの既定の動作を止めていない（`onPaste` で preventDefault しない）。 */
function pasteAllowed(node: HTMLInputElement): boolean {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  node.dispatchEvent(event);
  return !event.defaultPrevented;
}

beforeEach(() => {
  document.title = "Production Ready RAG";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("認証の欄の入力の目的と貼り付け（1.3.5・3.3.8）", () => {
  it("ログインは username と current-password を持ち、貼り付けを止めず、読み取り専用にしない", () => {
    render(<LoginPage brand={brand} routes={routes} entryRoute={() => "/"} canOpenRoute={() => true} />);
    const userId = input("auth-login-user-id");
    const password = input("auth-login-password");
    expect(userId.getAttribute("autocomplete")).toBe("username");
    expect(password.getAttribute("autocomplete")).toBe("current-password");
    expect(password.type).toBe("password");
    for (const node of [userId, password]) {
      expect(node.readOnly).toBe(false);
      expect(pasteAllowed(node)).toBe(true);
    }
    expect(document.title).toBe("システムにログイン - Production Ready RAG");
  });

  it("パスワード変更は現在のパスワードに current-password、新しいパスワードと確認に new-password を持つ", () => {
    render(<PasswordChangePage brand={brand} routes={routes} entryRoute={() => "/"} />);
    expect(input("auth-password-current").getAttribute("autocomplete")).toBe("current-password");
    expect(input("auth-password-current").readOnly).toBe(false);
    for (const id of ["auth-password-new", "auth-password-confirm"]) {
      expect(input(id).getAttribute("autocomplete")).toBe("new-password");
      expect(input(id).readOnly).toBe(false);
    }
    for (const id of ["auth-password-current", "auth-password-new", "auth-password-confirm"]) {
      expect(pasteAllowed(input(id))).toBe(true);
    }
  });
});

describe("パスワード変更の欄の誤り（#7946）", () => {
  const fieldError = Object.assign(new Error("現在と違うパスワードを入力してください。"), {
    status: 400,
    fieldErrors: [{ pointer: "/new_password", message: "現在と違うパスワードを入力してください。" }],
  });

  it("現在と同じパスワードの誤りを「新しいパスワード」の下に出して欄へ移り、入力で消す", async () => {
    const changePassword = vi.spyOn(authApi, "changePassword").mockRejectedValue(fieldError);
    render(<PasswordChangePage brand={brand} routes={routes} entryRoute={() => "/"} />);
    const type = (id: string, value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input(id), value);
        input(id).dispatchEvent(new Event("input", { bubbles: true }));
      });
    for (const id of ["auth-password-current", "auth-password-new", "auth-password-confirm"]) type(id, "Temporary!2026");
    await act(async () => host.querySelector("form")?.requestSubmit());

    const field = input("auth-password-new");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    // 同じ文を上の帯に重ねない。
    expect(host.textContent?.split(fieldError.message)).toHaveLength(2);

    type("auth-password-new", "Changed!2026");
    expect(host.textContent).not.toContain(fieldError.message);
    changePassword.mockRestore();
  });
});
