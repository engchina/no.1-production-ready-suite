// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Sidebar } from "../src/components/app-shell/Sidebar";
import { productLinks } from "../src/navigation/products";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const trigger = () => document.querySelector<HTMLElement>('[data-testid="sidebar-product"]')!;
const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));

function render(collapsed = false) {
  act(() =>
    root.render(
      <Sidebar
        sections={[]}
        currentPath="/chat"
        title={{ line1: "Production Ready", line2: "RAG", full: "Production Ready RAG" }}
        products={productLinks("rag", "/rag/")}
        collapsed={collapsed}
        onToggleCollapsed={() => undefined}
        collapsedSections={{}}
        onSetSectionCollapsed={() => undefined}
        linkComponent={({ to, children }) => <a href={to}>{children}</a>}
        labels={{ aria: "ナビ", expand: "展開", collapse: "折りたたむ", sectionContainsActive: "", sectionToggleExpand: String, sectionToggleCollapse: String }}
      />
    )
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("製品の切り替え（#7351）", () => {
  it("配備では同じ origin の /<製品>/、ローカルの開発では製品の port へ移る", () => {
    expect(productLinks("agent", "/agent/").map(({ href }) => href)).toEqual(["/agent/", "/rag/", "/nl2sql/"]);
    expect(productLinks("agent", "/", { protocol: "http:", hostname: "127.0.0.1" }).map(({ href }) => href)).toEqual([
      "http://127.0.0.1:3002/",
      "http://127.0.0.1:3000/",
      "http://127.0.0.1:3001/",
    ]);
  });

  it("製品名のボタンから 3 製品のリンクを Agent → RAG → NL2SQL の順に出し、今の製品に印を付ける", () => {
    render();
    expect(trigger().getAttribute("aria-label")).toBe("Production Ready RAG 製品を切り替え");
    expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
    act(() => trigger().click());
    expect(items().map((item) => [item.textContent, item.getAttribute("href"), item.getAttribute("aria-current")])).toEqual([
      ["Production Ready Agent", "/agent/", null],
      ["Production Ready RAG", "/rag/", "true"],
      ["Production Ready NL2SQL", "/nl2sql/", null],
    ]);
    expect(document.activeElement).toBe(items()[0]);
  });

  it("今の製品を選ぶと、画面を移らずにメニューだけを閉じる", () => {
    render();
    act(() => trigger().click());
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    act(() => { items()[1].dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(true);
    expect(items()).toEqual([]);
    expect(document.activeElement).toBe(trigger());
  });

  it("折りたたみのときは切り替えのボタンを 1 つだけ出す", () => {
    render(true);
    expect(document.querySelectorAll('[data-testid="sidebar-product"]')).toHaveLength(1);
    act(() => trigger().click());
    expect(items()).toHaveLength(3);
  });
});
