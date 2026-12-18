// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { inspectSidebarFocus } from "../e2e/accessibility-contract";
import { inspectSystemTheme } from "../e2e/theme-contract";
import { StatusBadge, type StatusVariant } from "../src/components/data/status-badge";

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("class");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("OS の暗色指定を無視した配色を検出し、失敗しても元の指定に戻す", () => {
  const root = document.documentElement;
  root.className = "light";
  root.dataset.theme = "light";
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  let broken = true;
  vi.stubGlobal("getComputedStyle", () => ({
    color: broken && root.dataset.theme === "auto" ? "black" : "white",
  }));
  expect(() => inspectSystemTheme("dark")).toThrow("OS の配色");
  expect(root.className).toBe("light");
  expect(root.dataset.theme).toBe("light");
  broken = false;
  inspectSystemTheme("dark");
});

it("現在地の枠が無い・隠れた・小さすぎる場合に失敗する", () => {
  const link = document.createElement("button");
  document.body.append(link);
  link.focus();
  vi.spyOn(link, "matches").mockReturnValue(true);
  let width = 32;
  vi.spyOn(link, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, width, 32));
  const top = vi.spyOn(document, "elementFromPoint").mockReturnValue(link);
  const style = { outlineStyle: "solid", outlineWidth: "2px", outlineColor: "white", backgroundColor: "black", lineBreak: "strict" };
  vi.stubGlobal("getComputedStyle", () => style);
  inspectSidebarFocus();
  top.mockReturnValueOnce(document.body);
  expect(inspectSidebarFocus).toThrow("見えません");
  width = 12;
  expect(inspectSidebarFocus).toThrow("小さすぎます");
  width = 32;
  style.outlineStyle = "none";
  expect(inspectSidebarFocus).toThrow("見えません");
});

it("状態の文字と図形は色を取り除いても別々に残る", () => {
  const labels = { neutral: "通常", info: "情報", pending: "待機", success: "成功", warning: "注意", danger: "失敗" } satisfies Record<StatusVariant, string>;
  const shapes = new Set<string>();
  for (const variant of Object.keys(labels) as StatusVariant[]) {
    document.body.innerHTML = renderToStaticMarkup(<StatusBadge variant={variant} label={labels[variant]} />);
    expect(document.body.textContent).toBe(labels[variant]);
    const geometry = document.querySelector("svg")?.innerHTML;
    expect(geometry).toBeTruthy();
    shapes.add(geometry!);
  }
  expect(shapes.size).toBe(Object.keys(labels).length);
});

it("共有のサイドバーとコード面で白を直接指定しない", () => {
  const white = /#(?:fff[0-9a-f]?|ffffff[0-9a-f]{0,2})\b|rgba?\(\s*255[\s,]+255[\s,]+255\b/i;
  expect("rgb(255 255 255 / .4)").toMatch(white);
  expect("#ffffff").toMatch(white);
  const read = (path: string) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
  const css = read("styles/tokens/colors.css").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const declaration of css.match(/--sidebar-[^:]+:[^;]+;/g) ?? []) expect(declaration).not.toMatch(white);
  for (const scope of ["inverted", "code"]) {
    const block = css.split('[data-surface="' + scope + '"] {')[1]?.split("}")[0];
    expect(block).toBeTruthy();
    expect(block).not.toMatch(white);
  }
  expect(read("components/app-shell/Sidebar.tsx")).not.toMatch(white);
});
