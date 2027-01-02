// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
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

// #7708: ログインの後に、開けない画面や前の利用者の画面へ移らない。期限切れでは元の画面へ戻す。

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
              <Route
                path="/login"
                element={
                  <LoginPage
                    brand={{ line1: "Production Ready", line2: "TEST" }}
                    routes={routes}
                    entryRoute={() => "/home"}
                    canOpenRoute={canOpenRoute}
                  />
                }
              />
              <Route path="/forbidden" element={<RequireAuth routes={routes}>{null}</RequireAuth>} />
              <Route path="/admin" element={<RequireAuth routes={routes} requiredPermission="menu.admin">{null}</RequireAuth>} />
              <Route path="*" element={<RequireAuth routes={routes}>{null}</RequireAuth>} />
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
  it("期限切れの後に同じ利用者でログインすると、検索条件を含む元の画面へ戻る", async () => {
    await open("/search?q=1", user("a", ADMIN), user("a", ADMIN));
    await expire();
    expect(current).toBe("/login");
    await login();
    expect(current).toBe("/search?q=1");
  });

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
    expect(current).toBe("/login");
    await login();
    expect(current).toBe("/work?id=2");
  });
});
