import { normalizeBasePath } from "../lib/base-path";

/** suite の 3 製品（#7351）。サイドバーの製品の切り替えの並びの順。 */
const PRODUCTS = [
  { id: "agent", label: "Production Ready Agent", devPort: 3002 },
  { id: "rag", label: "Production Ready RAG", devPort: 3000 },
  { id: "nl2sql", label: "Production Ready NL2SQL", devPort: 3001 },
] as const;

export type ProductId = (typeof PRODUCTS)[number]["id"];

export interface ProductLink {
  id: ProductId;
  label: string;
  href: string;
  current: boolean;
}

/**
 * 製品の切り替えのリンク。`basePath` は今の製品の画面の基点（Vite の `import.meta.env.BASE_URL`）。
 * 配備では 3 製品が同じ origin の `/<製品>/` にある（#1316）。基点が `/` のときはローカルの開発で、
 * 製品ごとの dev server の port（`vite.config.ts`）へ移る。
 */
export function productLinks(current: ProductId, basePath: string, location: Pick<Location, "protocol" | "hostname"> = window.location): ProductLink[] {
  const local = normalizeBasePath(basePath) === "/";
  return PRODUCTS.map(({ id, label, devPort }) => ({
    id,
    label,
    href: local ? `${location.protocol}//${location.hostname}:${devPort}/` : `/${id}/`,
    current: id === current,
  }));
}
