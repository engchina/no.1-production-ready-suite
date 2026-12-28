import { withBasePath, type ProductId } from "@production-ready/ui";

let current: { product: ProductId; base: string } = { product: "agent", base: "/" };

/**
 * チャットを開いている製品と、その画面の配信の基点（#7352。配備では `/<製品>/`、ローカルの開発・e2e は `/`）。
 * 起動のときに渡す。
 */
export function setChatHost(product: ProductId, base: string): void {
  current = { product, base };
}

/** チャットを開いている製品か。 */
export function isChatHost(product: ProductId): boolean {
  return current.product === product;
}

/**
 * 製品の API・画面の path に基点を付ける。ほかの製品はいつも `/<製品>/`（配備は Nginx、ローカルは Vite の proxy が
 * その製品の backend へ渡す）。
 */
export function productPath(product: ProductId, path: string): string {
  return withBasePath(path, isChatHost(product) ? current.base : `/${product}/`);
}

/** Agent の API の path（`/api/...`）に基点を付ける。 */
export function appPath(path: string): string {
  return productPath("agent", path);
}
