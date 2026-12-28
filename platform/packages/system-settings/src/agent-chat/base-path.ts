import { productLinks, withBasePath, type ProductId } from "@production-ready/ui";

let current: { product: ProductId; base: string } = { product: "agent", base: "/" };

/**
 * チャットを開いている製品と、その画面の配信の基点（#7352。配備では `/<製品>/`、ローカルの開発・e2e は `/`）。
 * 起動のときに渡す。
 */
export function setChatHost(product: ProductId, base: string): void {
  current = { product, base };
}

/** チャット・実行履歴を開いている製品。 */
export function chatHost(): ProductId {
  return current.product;
}

/** 開いている製品の画面の path に配信の基点を付ける（リンクの `href` 用）。 */
export function hostPath(path: string): string {
  return productPath(current.product, path);
}

/** チャットを開いている製品か。 */
export function isChatHost(product: ProductId): boolean {
  return current.product === product;
}

/**
 * 製品の画面の URL。ほかの製品は、製品の切り替えと同じ URL（配備は `/<製品>/`、ローカルの開発は製品ごとの port。
 * Vite の proxy が渡すのは API だけ。#7384）。
 */
export function productScreen(product: ProductId, path: string): string {
  if (isChatHost(product)) return hostPath(path);
  const link = productLinks(current.product, current.base).find(({ id }) => id === product);
  return `${link?.href ?? "/"}${path.slice(1)}`;
}

/**
 * 製品の API の path に基点を付ける。ほかの製品はいつも `/<製品>/`（配備は Nginx、ローカルは Vite の proxy が
 * その製品の backend へ渡す）。
 */
export function productPath(product: ProductId, path: string): string {
  return withBasePath(path, isChatHost(product) ? current.base : `/${product}/`);
}

/** Agent の API の path（`/api/...`）に基点を付ける。 */
export function appPath(path: string): string {
  return productPath("agent", path);
}
