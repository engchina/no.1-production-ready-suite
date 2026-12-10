import { useEffect } from "react";

/**
 * 画面ごとの document の `<title>`（WCAG 2.2 の 2.4.2 ページのタイトル。#6303）。
 *
 * 「画面の名前 - 製品の名前」にする（タブ・履歴・読み上げで、どの製品のどの画面かが分かる）。製品の名前は各製品の
 * `index.html` の `<title>`（例: `Production Ready RAG`）を最初に読んだ値で、製品は名前を二重に持たない。
 * 共有の `PageHeader`（h1 の `title`）・認証の画面・ページの差し止め（`BlockedPageNotice`）が呼ぶので、製品は
 * 画面ごとに書かない。同時に複数が呼ぶときは後から出た画面の名前を使い、それが消えたら前の名前に戻す。
 */
export const DOCUMENT_TITLE_SEPARATOR = " - ";

let appTitle: string | null = null;
const entries: { title: string }[] = [];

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

function applyDocumentTitle() {
  const current = entries[entries.length - 1];
  document.title = formatDocumentTitle(current?.title ?? "", readAppTitle());
}

/** 表示している間、document の `<title>` を「`pageTitle` - 製品の名前」にする。空・未指定なら変えない。 */
export function useDocumentTitle(pageTitle: string | null | undefined) {
  useEffect(() => {
    const title = pageTitle?.trim();
    if (!title || typeof document === "undefined") return undefined;
    // 製品の名前は、最初に書き換える前の値を読む。
    readAppTitle();
    const entry = { title };
    entries.push(entry);
    applyDocumentTitle();
    return () => {
      const index = entries.indexOf(entry);
      if (index >= 0) entries.splice(index, 1);
      applyDocumentTitle();
    };
  }, [pageTitle]);
}

/** テスト用: 読んだ製品の名前と表示中の名前を忘れる。 */
export function resetDocumentTitleForTest() {
  appTitle = null;
  entries.length = 0;
}
