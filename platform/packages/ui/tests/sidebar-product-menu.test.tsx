// @vitest-environment happy-dom
import { Search } from "lucide-react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Sidebar, type SidebarProps } from "../src/components/app-shell/Sidebar";
import { productLinks } from "../src/navigation/products";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const trigger = () => document.querySelector<HTMLElement>('[data-testid="sidebar-product"]')!;
const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));

function render(collapsed = false, sections: SidebarProps["sections"] = []) {
  act(() =>
    root.render(
      <Sidebar
        sections={sections}
        currentPath="/chat"
        title={{ line1: "Production Ready", line2: "RAG", full: "Production Ready RAG" }}
        products={productLinks("rag", "/rag/")}
        collapsed={collapsed}
        onToggleCollapsed={() => undefined}
        collapsedSections={{}}
        onSetSectionCollapsed={() => undefined}
        // 配備の router と同じく、製品の基点を前に付ける。
        linkComponent={({ to, children }) => <a href={`/rag${to}`}>{children}</a>}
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

  it("ほかの製品の項目には、今の製品の基点を付けない（付けると配備で今の製品の中の知らない URL になる）", () => {
    render(false, [
      {
        key: "use",
        title: "AI 活用",
        items: [
          { href: "/search", label: "RAG 検索", icon: Search },
          { href: "/nl2sql/direct-sql", label: "SELECT SQL を実行", icon: Search, external: true },
        ],
      },
    ]);
    expect(Array.from(document.querySelectorAll("nav a"), (link) => link.getAttribute("href"))).toEqual(["/rag/search", "/nl2sql/direct-sql"]);
  });

  it("製品名のボタンから 3 製品のリンクを Agent → RAG → NL2SQL の順に出し、今の製品に印を付ける", () => {
    render();
    expect(trigger().getAttribute("aria-label")).toBe("Production Ready RAG 製品を切り替え");
    expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
    act(() => trigger().click());
    expect(items().map((item) => [item.textContent, item.getAttribute("href"), item.getAttribute("aria-current")])).toEqual([
      ["Production Ready Agent", "/agent/", null],
      ["Production Ready RAG", null, "true"],
      ["Production Ready NL2SQL", "/nl2sql/", null],
    ]);
    expect(document.activeElement).toBe(items()[0]);
  });

  it("今の製品を選ぶと、画面を移らずにメニューだけを閉じる", () => {
    render();
    act(() => trigger().click());
    // リンクではないので、未保存の編集の確認（リンクの click を受ける離脱のガード）も出ない。
    expect(items()[1].closest("a")).toBeNull();
    act(() => items()[1].click());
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
