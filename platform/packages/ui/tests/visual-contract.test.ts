// @vitest-environment happy-dom
import { inspectThemeParity } from "../e2e/theme-contract";
import { afterEach, expect, it, vi } from "vitest";
import { checkAccountTabs } from "../e2e/accessibility-contract";
import { inspectButtonContract, loadingButtonBox } from "../e2e/button-contract";
import { checkKeyboard, inspectInteraction } from "../e2e/interaction-contract";
import { inspectPage } from "../e2e/page-contract";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("DOM 順が正しくても、主操作が同じ行の左に描画されたら検出する", () => {
  document.body.innerHTML = '<div data-page-header-actions><button data-header-action="secondary"></button>' +
    '<button data-header-action="primary"></button></div>';
  const [secondary, primary] = document.querySelectorAll("button");
  let x = 0;
  vi.spyOn(secondary, "getBoundingClientRect").mockImplementation(() => new DOMRect(50, 0, 40, 36));
  vi.spyOn(primary, "getBoundingClientRect").mockImplementation(() => new DOMRect(x, 0, 40, 36));
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect()] as unknown as DOMRectList);
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "red" }));
  const misplaced = () => inspectButtonContract(false).some((issue) => issue.includes("右端"));
  expect(misplaced()).toBe(true);
  x = 100;
  expect(misplaced()).toBe(false);
});

it("確認ボタンはダイアログの色と照合し、ボタンだけの上書きを検出する", () => {
  document.body.innerHTML = '<div role="alertdialog"><button></button><button></button></div>';
  const dialog = document.querySelector('[role="alertdialog"]');
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect()] as unknown as DOMRectList);
  let backgroundColor = "red";
  vi.stubGlobal("getComputedStyle", (el: HTMLElement) => ({
    backgroundColor,
    color: el.tagName === "SPAN" ? el.style.color : "red",
    getPropertyValue: () => el.parentElement === dialog ? "red" : "blue",
  }));
  const backgrounds = () => inspectButtonContract(true).filter((issue) => issue.includes("background"));
  expect(backgrounds()).toEqual([]);
  backgroundColor = "blue";
  expect(backgrounds()).toHaveLength(2);
  expect(dialog?.querySelector("span")).toBeNull();
});

it("テーマの選択肢が Tab 順から外れた場合と、Tab で移動できない場合を検出する", async () => {
  document.body.innerHTML = '<div data-testid="appearance-theme-toggle" role="group" aria-label="テーマ">' +
    '<button type="button" aria-pressed="true">明</button><button type="button" aria-pressed="false">暗</button></div>';
  const choice = document.querySelectorAll("button")[1];
  expect(inspectInteraction("form")).toEqual([]);
  choice.tabIndex = -1;
  expect(inspectInteraction("form")).toContain("テーマの選択状態が不正です");
  choice.tabIndex = 0;
  const press = vi.fn(async () => {});
  await expect(checkKeyboard({ keyboard: { press }, evaluate: async (fn) => fn() }, "form")).rejects.toThrow("Tab");
  expect(press).toHaveBeenCalledWith("Tab");
});

it("不透明な単色として検査できない面はコントラストの合格に含めない", () => {
  document.body.innerHTML = "<header data-page-header><div><h1>見出し</h1></div></header><main data-page-body><div data-card></div></main>";
  const card = document.querySelector("[data-card]");
  let opacity = "1";
  let image = "none";
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect()] as unknown as DOMRectList);
  vi.stubGlobal("getComputedStyle", (el: Element) => ({
    opacity: el === card?.parentElement ? opacity : "1", backgroundImage: el === card ? image : "none", fontFamily: "sans-serif",
  }));
  const read = () => inspectPage({ name: "navigation", product: "Agent", font: "sans-serif" });
  expect(read().pairs).toHaveLength(1);
  opacity = "0.1";
  expect(read().pairs).toHaveLength(0);
  expect(read().issues.join()).toContain("透過");
  opacity = "1";
  image = "linear-gradient(black,white)";
  expect(read().pairs).toHaveLength(0);
  expect(read().issues.join()).toContain("背景画像");
});

it("選択・フォーカス・下線が正しくても URL が元のタブのままなら拒否する", async () => {
  document.body.innerHTML = '<div data-page-header><button role="tab" aria-selected="true">鍵</button>' +
    '<button role="tab" tabindex="-1" aria-selected="false">変更</button>' +
    '<button role="tab" tabindex="-1" aria-selected="false">書き方</button></div>';
  const [first] = document.querySelectorAll("button");
  vi.stubGlobal("location", { search: "?tab=password" });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => fn(0));
  vi.stubGlobal("getComputedStyle", (el: Element) => ({
    color: "blue", backgroundColor: "white", borderBottomColor: el === first ? "blue" : "white", borderBottomWidth: "1px",
  }));
  let time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time += 1000);
  const press = vi.fn(async () => {});
  await expect(checkAccountTabs({
    keyboard: { press }, emulateMedia: async () => {}, evaluate: async (fn, arg) => fn(arg),
  })).rejects.toThrow("URL");
  expect(press).toHaveBeenCalledTimes(1);
});

it("処理中にフォーカスを失う、状態が欠ける、ボタンの幅やラベルが変わる場合を見分ける", () => {
  const button = document.createElement("button");
  document.body.append(button);
  button.textContent = "保存";
  button.focus();
  const box = vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 40));
  const idle = loadingButtonBox(button, false);
  button.setAttribute("aria-busy", "true");
  expect(() => loadingButtonBox(button, true)).toThrow("aria-disabled");
  button.setAttribute("aria-disabled", "true");
  expect(loadingButtonBox(button, true)).toEqual(idle);
  box.mockReturnValue(new DOMRect(0, 0, 101, 40));
  expect(loadingButtonBox(button, true)).not.toEqual(idle);
  box.mockReturnValue(new DOMRect(0, 0, 100, 40));
  button.textContent = "保存中";
  expect(loadingButtonBox(button, true)).not.toEqual(idle);
  button.blur();
  expect(() => loadingButtonBox(button, true)).toThrow("フォーカス");
});

it("明暗での位置、文字の太さ、旧 class の不一致を検出し、失敗時も元のテーマを復元する", () => {
  const root = document.documentElement;
  root.setAttribute("class", "keep light");
  root.dataset.theme = "auto";
  const el = document.createElement("div");
  document.body.append(el);
  let delta = 0;
  let attributeDelta = 0;
  let bold = false;
  let broken = false;
  vi.spyOn(el, "getClientRects").mockImplementation(() =>
    [new DOMRect(root.classList.contains("dark") ? delta : root.dataset.theme === "dark" ? attributeDelta : 0, 0, 100, 40)] as unknown as DOMRectList);
  vi.stubGlobal("getComputedStyle", () => {
    const dark = root.dataset.theme === "dark" || (!broken && root.classList.contains("dark"));
    return { colorScheme: dark ? "dark" : "light", color: dark ? "white" : "black",
      backgroundColor: dark ? "black" : "white", fontWeight: dark && bold ? "600" : "400" };
  });
  try {
    expect(inspectThemeParity).not.toThrow();
    attributeDelta = 1;
    expect(inspectThemeParity).toThrow("data-theme=dark");
    attributeDelta = 0;
    delta = 1;
    expect(inspectThemeParity).toThrow("配置");
    delta = 0;
    bold = true;
    expect(inspectThemeParity).toThrow("書体");
    bold = false;
    broken = true;
    expect(inspectThemeParity).toThrow("互換性");
    expect(root.className).toBe("keep light");
    expect(root.dataset.theme).toBe("auto");
  } finally {
    root.removeAttribute("class");
    root.removeAttribute("data-theme");
  }
});
