// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AUTH_BROADCAST_CHANNEL,
  AUTH_UNAUTHORIZED_EVENT,
  AuthProvider,
  LoginPage,
  RequireAuth,
  useAuth,
  type AuthApi,
  type AuthContextValue,
  type BaseCurrentUser,
  type HasPermission,
} from "../src";

// #7708: ログインの後に、開けない画面や前の利用者の画面へ移らない。期限切れでは画面を隠して残す（#7944）。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routes = { login: "/login", passwordChange: "/password/change", forbidden: "/forbidden" };
const ADMIN = ["menu.admin", "menu.search"];
const canOpenRoute = (pathname: string, hasPermission: HasPermission) =>
  pathname !== "/admin" || hasPermission("menu.admin");

function user(id: string, permissions: string[]): BaseCurrentUser {
  return {
    user_uuid: id,
    login_user_id: id,
    display_name: id,
    status: "ACTIVE",
    force_password_change: false,
    role_codes: [],
    is_system_admin: false,
    permissions,
    debug_mode: false,
    password_change_allowed: true,
  };
}

let root: Root | undefined;
let auth: AuthContextValue;
let current = "";
let navigate: NavigateFunction;

function Capture() {
  auth = useAuth();
  navigate = useNavigate();
  const location = useLocation();
  current = location.pathname + location.search;
  return null;
}

const loginPage = (
  <LoginPage
    brand={{ line1: "Production Ready", line2: "TEST" }}
    routes={routes}
    entryRoute={() => "/home"}
    canOpenRoute={canOpenRoute}
  />
);

/** 作業中の画面。入力・秘密の欄・portal のダイアログ・取得した内容を持つ。 */
let fetches = 0;
function Work() {
  const [secret, setSecret] = useState("");
  const list = useQuery({
    queryKey: ["work"],
    queryFn: () => Promise.resolve((fetches += 1)),
    refetchInterval: 1000,
    staleTime: Infinity,
  });
  return (
    <>
      <input aria-label="名前" />
      <input aria-label="鍵" type="password" value={secret} onChange={(event) => setSecret(event.target.value)} />
      <output>{list.data}</output>
      {createPortal(<div role="dialog">編集中</div>, document.body)}
    </>
  );
}
const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
function type(input: HTMLInputElement | null, value: string) {
  if (!input) throw new Error("欄がありません");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** `initial` の利用者で `path` を開く。ログインすると `next` の利用者になる。 */
async function open(path: string, initial: BaseCurrentUser | null, next: BaseCurrentUser) {
  const api: AuthApi = {
    me: () => (initial ? Promise.resolve(initial) : Promise.reject(Object.assign(new Error(), { status: 401 }))),
    login: () => Promise.resolve(next),
    logout: () => Promise.resolve(),
    changePassword: () => Promise.resolve({}),
  };
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          <AuthProvider api={api}>
            <Capture />
            <Routes>
              <Route path="/login" element={loginPage} />
              <Route path="/forbidden" element={<RequireAuth routes={routes} loginPage={loginPage}>{null}</RequireAuth>} />
              <Route
                path="/admin"
                element={<RequireAuth routes={routes} requiredPermission="menu.admin" loginPage={loginPage}>{null}</RequireAuth>}
              />
              <Route path="*" element={<RequireAuth routes={routes} loginPage={loginPage}><Work /></RequireAuth>} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

const login = () => act(async () => void (await auth.login("next", "password")));
const expire = () => act(async () => void window.dispatchEvent(new Event(AUTH_UNAUTHORIZED_EVENT)));

afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("ログイン後の戻り先（#7708）", () => {
  it("ログインの前に開いた画面を開けなければ、権限なしの画面ではなく既定の画面へ移る", async () => {
    await open("/admin", null, user("b", []));
    await login();
    expect(current).toBe("/home");
  });

  it("権限なしの画面へは戻さない", async () => {
    await open("/forbidden", null, user("a", ADMIN));
    await login();
    expect(current).toBe("/home");
  });

  it("ログアウトの後は、次の利用者が開ける画面でも前の画面へ戻さない", async () => {
    await open("/search?q=1", user("a", ADMIN), user("b", ADMIN));
    await act(async () => void (await auth.logout()));
    expect(current).toBe("/login");
    await login();
    expect(current).toBe("/home");
  });

  it("別のタブのログアウトの後も、前の画面へ戻さない。ログインし直した後の期限切れでは戻す", async () => {
    const channels: EventTarget[] = [];
    vi.stubGlobal("BroadcastChannel", class extends EventTarget {
      constructor(readonly name: string) {
        super();
        channels.push(this);
      }
      postMessage() {}
      close() {}
    });
    await open("/search?q=1", user("a", ADMIN), user("b", ADMIN));
    expect(channels.map((channel) => (channel as unknown as { name: string }).name)).toEqual([AUTH_BROADCAST_CHANNEL]);
    await act(async () => void channels[0].dispatchEvent(new MessageEvent("message", { data: { type: "logout" } })));
    expect(current).toBe("/login");
    await login();
    expect(current).toBe("/home");

    await act(async () => void (await navigate("/work?id=2")));
    await expire();
    await login();
    expect(current).toBe("/work?id=2");
  });
});

describe("期限切れの後のログイン（#7944）", () => {
  const html = document.documentElement;
  const expiredText = "ログインの期限が切れました。もう一度ログインしてください。";

  it("画面を外さずに隠し、同じ利用者がログインし直すと、入力を残したまま元の画面に戻る", async () => {
    await open("/search?q=1", user("a", ADMIN), user("a", ADMIN));
    const name = field("名前");
    type(name, "書きかけ");
    type(field("鍵"), "secret");
    name?.focus();

    await expire();
    await expire();
    expect(current).toBe("/search?q=1");
    expect(html.hasAttribute("data-session-expired")).toBe(true);
    // 隠さないのはログインの画面だけ（隠すのは session-expired.css。見えないことは 3 製品の e2e で確かめる）。
    const layers = document.querySelectorAll("body > [data-session-login]");
    expect(layers).toHaveLength(1);
    expect(layers[0].textContent).toContain(expiredText);
    expect(layers[0].contains(name)).toBe(false);
    expect(document.activeElement?.id).toBe("auth-login-user-id");
    expect(field("鍵")?.value).toBe("");

    await login();
    expect(html.hasAttribute("data-session-expired")).toBe(false);
    expect(document.querySelector("[data-session-login]")).toBeNull();
    expect(field("名前")).toBe(name);
    expect(name?.value).toBe("書きかけ");
    expect(document.activeElement).toBe(name);
    expect(current).toBe("/search?q=1");
  });

  it("ログインの失敗では、期限切れの文と前の画面を残す", async () => {
    await open("/search", user("a", ADMIN), user("a", ADMIN));
    type(field("名前"), "書きかけ");
    await expire();
    await act(async () => document.querySelector("form")?.requestSubmit());
    expect(document.querySelector("[data-session-login]")?.textContent).toContain(expiredText);
    expect(field("名前")?.value).toBe("書きかけ");
  });

  it("別の利用者がログインしたら、前の利用者の画面・入力・URL を渡さない", async () => {
    await open("/search?q=1", user("a", ADMIN), user("b", ADMIN));
    const name = field("名前");
    type(name, "書きかけ");
    await expire();
    await login();
    expect(current).toBe("/home");
    expect(field("名前")).not.toBe(name);
    expect(field("名前")?.value).toBe("");
    expect(html.hasAttribute("data-session-expired")).toBe(false);
  });

  it("期限切れの間にログアウトされたら、画面を捨ててログイン画面へ移る", async () => {
    await open("/search?q=1", user("a", ADMIN), user("a", ADMIN));
    await expire();
    await act(async () => void (await auth.logout()));
    expect(current).toBe("/login");
    expect(field("名前")).toBeNull();
    expect(document.body.textContent).not.toContain(expiredText);
    await login();
    expect(current).toBe("/home");
  });

  it("パスワードを変えた後の 401 は、期限切れではなくログアウトとして扱う", async () => {
    await open("/search?q=1", user("a", ADMIN), user("a", ADMIN));
    await act(async () => void (await auth.changePassword("old", "new")));
    await expire();
    expect(auth.status).toBe("unauthenticated");
    expect(current).toBe("/login");
  });

  it("隠している間は定期的な取得を止め、戻ったら再開する。取得した内容は残す", async () => {
    vi.useFakeTimers();
    try {
      await open("/search", user("a", ADMIN), user("a", ADMIN));
      await act(() => vi.advanceTimersByTimeAsync(1100));
      const before = fetches;
      await expire();
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(fetches).toBe(before);
      await login();
      expect(document.querySelector("output")?.textContent).toBe(String(before));
      await act(() => vi.advanceTimersByTimeAsync(1100));
      expect(fetches).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("隠している間の Escape を、残したダイアログに渡さない", async () => {
    await open("/search", user("a", ADMIN), user("a", ADMIN));
    const onKeyDown = vi.fn();
    document.addEventListener("keydown", onKeyDown, true);
    const escape = () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await expire();
    escape();
    expect(onKeyDown).not.toHaveBeenCalled();
    await login();
    escape();
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", onKeyDown, true);
  });
});
