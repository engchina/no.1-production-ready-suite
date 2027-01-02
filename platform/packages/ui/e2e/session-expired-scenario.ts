/**
 * ログインの期限切れ（#7944。3 製品の e2e が共通で使う）。画面を残したまま隠し、全面にログインの画面を出す。
 * `@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。確かめる式は各製品の spec に書く。
 */
interface LoginLocator {
  waitFor(options: { state: "visible" | "detached" }): Promise<void>;
  fill(value: string): Promise<void>;
  click(): Promise<void>;
  getByLabel(text: string): LoginLocator;
  getByRole(role: "button", options: { name: string; exact: boolean }): LoginLocator;
}
interface LoginPage {
  locator(selector: string): LoginLocator;
  evaluate<T>(read: () => T): Promise<T>;
  keyboard: { press(key: string): Promise<void> };
}

const LOGIN = "body > [data-session-login]";

/** ログインの画面だけが見えているときの `expiredLoginState` の値。 */
export const ONLY_EXPIRED_LOGIN = {
  heading: "システムにログイン",
  message: true,
  focused: "auth-login-user-id",
  /** body の直下で表示しているもの（ダイアログ・シート・Toast も body の直下に出る）。 */
  shown: ["login"],
  /** Tab で移れるのはログインの画面の中だけ。 */
  tabStaysInLogin: true,
};

export async function expiredLoginState(page: LoginPage): Promise<typeof ONLY_EXPIRED_LOGIN> {
  await page.locator(LOGIN).getByLabel("ログインユーザー ID").waitFor({ state: "visible" });
  const state = await page.evaluate(() => {
    const login = document.querySelector("[data-session-login]");
    return {
      heading: login?.querySelector("h1, h2, h3")?.textContent ?? "",
      message: !!login?.textContent?.includes("ログインの期限が切れました。もう一度ログインしてください。"),
      focused: document.activeElement?.id ?? "",
      shown: [...document.body.children]
        .filter((node) => getComputedStyle(node).display !== "none" && node.tagName !== "SCRIPT")
        .map((node) => (node === login ? "login" : node.id || node.tagName)),
    };
  });
  let tabStaysInLogin = true;
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press("Tab");
    tabStaysInLogin &&= await page.evaluate(
      () => document.activeElement === document.body || !!document.activeElement?.closest("[data-session-login]")
    );
  }
  return { ...state, tabStaysInLogin };
}

/** 出ているログインの画面でログインし、画面が外れるまで待つ。 */
export async function loginAgain(page: LoginPage, loginUserId: string, password: string): Promise<void> {
  const login = page.locator(LOGIN);
  await login.getByLabel("ログインユーザー ID").fill(loginUserId);
  await login.getByLabel("パスワード").fill(password);
  await login.getByRole("button", { name: "ログイン", exact: true }).click();
  await login.waitFor({ state: "detached" });
}
