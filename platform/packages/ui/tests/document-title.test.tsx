// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Database } from "lucide-react";

import { BlockedPageNotice, formatDocumentTitle, PageHeader, useDocumentTitle } from "../src";
import { resetDocumentTitleForTest } from "../src/components/app-shell/document-title";

// WCAG 2.2 の 2.4.2（#6303）: document の <title> は「画面の見出し - 製品の名前」。製品の名前は index.html の <title>。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function Titled({ title }: { title: string }) {
  useDocumentTitle(title);
  return null;
}

beforeEach(() => {
  resetDocumentTitleForTest();
  document.title = "Production Ready RAG";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("document の <title>（2.4.2）", () => {
  it("画面の見出しと製品の名前を「 - 」でつなぐ。空・同じ名前なら製品の名前だけ", () => {
    expect(formatDocumentTitle("文書インデックス", "Production Ready RAG")).toBe("文書インデックス - Production Ready RAG");
    expect(formatDocumentTitle("  ", "Production Ready RAG")).toBe("Production Ready RAG");
    expect(formatDocumentTitle("Production Ready RAG", "Production Ready RAG")).toBe("Production Ready RAG");
    expect(formatDocumentTitle("ログイン", "")).toBe("ログイン");
  });

  it("PageHeader の title から付け、画面を移ると変わり、消えたら製品の名前に戻す", () => {
    act(() => root.render(<PageHeader title="検索方法" />));
    expect(document.title).toBe("検索方法 - Production Ready RAG");
    act(() => root.render(<PageHeader title="文書分割" />));
    expect(document.title).toBe("文書分割 - Production Ready RAG");
    act(() => root.render(<div />));
    expect(document.title).toBe("Production Ready RAG");
  });

  it("同時に 2 つあれば後から出た名前を使い、それが消えたら前の名前に戻す", () => {
    act(() => root.render(<Titled title="一覧" />));
    act(() =>
      root.render(
        <>
          <Titled title="一覧" />
          <Titled title="詳細" />
        </>
      )
    );
    expect(document.title).toBe("詳細 - Production Ready RAG");
    act(() => root.render(<Titled title="一覧" />));
    expect(document.title).toBe("一覧 - Production Ready RAG");
  });

  it("業務画面の代わりのページの差し止め（BlockedPageNotice）も見出しから付ける", () => {
    act(() => root.render(<BlockedPageNotice title="データベースが未設定です" titleId="blocked-title" icon={Database} />));
    expect(document.title).toBe("データベースが未設定です - Production Ready RAG");
  });

  it("開いた画面を hidden で隠すときは、見えている画面の見出しを使い、見える・隠れるの変化で付け直す", () => {
    // happy-dom の ResizeObserver は何もしないので、呼び出しを手で起こす。
    const callbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          callbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      }
    );
    const notifyResize = () => callbacks.forEach((callback) => callback([], {} as ResizeObserver));
    // NL2SQL の常時マウント（開いた画面を消さず、hidden で隠す）と同じ形。
    const Pages = ({ visited, active }: { visited: string[]; active: string }) => (
      <>
        {visited.map((title) => (
          // happy-dom は hidden に display: none を当てないので、style でも隠す。
          <div key={title} hidden={title !== active} style={title === active ? undefined : { display: "none" }}>
            <PageHeader title={title} />
          </div>
        ))}
      </>
    );
    try {
      act(() => root.render(<Pages visited={["SQL 生成"]} active="SQL 生成" />));
      expect(document.title).toBe("SQL 生成 - Production Ready RAG");
      act(() => root.render(<Pages visited={["SQL 生成", "チャット"]} active="チャット" />));
      expect(document.title).toBe("チャット - Production Ready RAG");
      // 前の画面へ戻る: 後から出た「チャット」は隠れたまま残る。
      act(() => root.render(<Pages visited={["SQL 生成", "チャット"]} active="SQL 生成" />));
      act(() => notifyResize());
      expect(document.title).toBe("SQL 生成 - Production Ready RAG");
      act(() => root.render(<Pages visited={["SQL 生成", "チャット"]} active="チャット" />));
      act(() => notifyResize());
      expect(document.title).toBe("チャット - Production Ready RAG");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
