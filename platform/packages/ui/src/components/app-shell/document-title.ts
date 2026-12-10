import { type RefObject, useEffect } from "react";

/**
 * 画面ごとの document の `<title>`（WCAG 2.2 の 2.4.2 ページのタイトル。#6303）。
 *
 * 「画面の名前 - 製品の名前」にする（タブ・履歴・読み上げで、どの製品のどの画面かが分かる）。製品の名前は各製品の
 * `index.html` の `<title>`（例: `Production Ready RAG`）を最初に読んだ値で、製品は名前を二重に持たない。
 * 共有の `PageHeader`（h1 の `title`）・認証の画面・ページの差し止め（`BlockedPageNotice`）が呼ぶので、製品は
 * 画面ごとに書かない。同時に複数が呼ぶときは、見えている画面の見出しのうち後から出たものを使い、それが消えたら前の名前に戻す。
 * 開いた画面を消さずに隠す製品（NL2SQL の常時マウントの画面は `hidden` で隠す）でも、隠れた画面の名前を出さないよう、
 * 見出しの要素（`element`）を渡した項目は描かれている（`checkVisibility`）間だけ使い、見える・隠れるの変化で付け直す。
 */
export const DOCUMENT_TITLE_SEPARATOR = " - ";

let appTitle: string | null = null;
interface Entry {
  title: string;
  element?: RefObject<Element | null>;
}

const entries: Entry[] = [];

function readAppTitle(): string {
  if (appTitle === null) appTitle = document.title.trim();
  return appTitle;
}

/** 画面の名前と製品の名前から document の `<title>` を作る。画面の名前が空・製品の名前と同じなら製品の名前だけ。 */
export function formatDocumentTitle(pageTitle: string, productTitle: string): string {
  const page = pageTitle.trim();
  if (!page || page === productTitle) return productTitle;
  if (!productTitle) return page;
  return `${page}${DOCUMENT_TITLE_SEPARATOR}${productTitle}`;
}

/** 項目の見出しが描かれているか。要素を渡していない項目（認証の画面など。画面に 1 つだけ）は常に見えているとみなす。 */
function isShown(entry: Entry): boolean {
  const element = entry.element?.current;
  if (!element) return true;
  return typeof element.checkVisibility === "function" ? element.checkVisibility() : element.getClientRects().length > 0;
}

function applyDocumentTitle() {
  let current: Entry | undefined;
  for (let index = entries.length - 1; index >= 0 && !current; index -= 1) {
    if (isShown(entries[index])) current = entries[index];
  }
  // 全部隠れている間（画面の切り替えの途中）は後から出たものを使う。
  current ??= entries[entries.length - 1];
  document.title = formatDocumentTitle(current?.title ?? "", readAppTitle());
}

/**
 * 表示している間、document の `<title>` を「`pageTitle` - 製品の名前」にする。空・未指定なら変えない。
 * `element`（見出しの要素）を渡すと、その要素が描かれている間だけ使う（`PageHeader` は自分の `<header>` を渡す）。
 */
export function useDocumentTitle(pageTitle: string | null | undefined, element?: RefObject<Element | null>) {
  useEffect(() => {
    const title = pageTitle?.trim();
    if (!title || typeof document === "undefined") return undefined;
    // 製品の名前は、最初に書き換える前の値を読む。
    readAppTitle();
    const entry: Entry = { title, element };
    entries.push(entry);
    applyDocumentTitle();
    // 隠す（display: none）・出すと大きさが 0 ⇔ 0 でないに変わるので、その変化で付け直す。
    const target = element?.current;
    let observer: ResizeObserver | undefined;
    if (target && typeof ResizeObserver !== "undefined") {
      let shown = isShown(entry);
      observer = new ResizeObserver(() => {
        const next = isShown(entry);
        if (next === shown) return;
        shown = next;
        applyDocumentTitle();
      });
      observer.observe(target);
    }
    return () => {
      observer?.disconnect();
      const index = entries.indexOf(entry);
      if (index >= 0) entries.splice(index, 1);
      applyDocumentTitle();
    };
  }, [pageTitle, element]);
}

/** テスト用: 読んだ製品の名前と表示中の名前を忘れる。 */
export function resetDocumentTitleForTest() {
  appTitle = null;
  entries.length = 0;
}
