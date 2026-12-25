import { layoutGraphHierarchy, type GraphLayoutEdge, type GraphPoint } from "./graph-layout";

export type ExplorerLayout = "force" | "hierarchy" | "radial" | "circle" | "path";
export interface ExplorerLayouts {
  labels: Record<ExplorerLayout | "label" | "needsCenter" | "pin" | "unpin", string>;
  /** 利用者・製品・画面の組。未指定のときは永続化しない。 */
  preferenceKey?: string;
  /** 保存した選択がないときだけ使う。指定しない画面は従来の力学配置。 */
  defaultMode?: "force" | "hierarchy";
  /** 検索側で確定した経路だけを順に渡す。 */
  path?: readonly string[];
  modes?: readonly ExplorerLayout[];
  /** 図の外の操作の行に配置の選択を置くときの場所（#7146）。未指定なら図の上に置き、null の間は出さない。 */
  container?: HTMLElement | null;
}

export function validPath(path: readonly string[], ids: readonly string[], edges: readonly GraphLayoutEdge[]) {
  return path.length > 1 && new Set(path).size === path.length && path.every((id, i) =>
    ids.includes(id) && (!i || edges.some(({ source, target }) =>
      (source === path[i - 1] && target === id) || (target === path[i - 1] && source === id))));
}

export function readLayout(key?: string, fallback: "force" | "hierarchy" = "force"): ExplorerLayout {
  try {
    const value = key && localStorage.getItem(key);
    if (value === "force" || value === "hierarchy" || value === "circle" || value === "radial") return value;
  } catch { /* 保存を拒否する環境でも図を利用できる。 */ }
  return fallback;
}

/** 座標はノードの中心。固定点に重なる場合は未固定の点だけをずらす。 */
export function explorerPositions(
  mode: Exclude<ExplorerLayout, "force">, ids: readonly string[], edges: readonly GraphLayoutEdge[],
  fixed: ReadonlyMap<string, GraphPoint>, center?: string, path: readonly string[] = [],
) {
  const ordered = [...ids].sort();
  const positions = new Map<string, GraphPoint>(fixed);
  const place = (id: string, x: number, y: number) => {
    if (positions.has(id)) return;
    while ([...positions.values()].some((p) => Math.abs(p.x - x) < 160 && Math.abs(p.y - y) < 110)) y += 124;
    positions.set(id, { x, y });
  };
  if (mode === "hierarchy") {
    const result = layoutGraphHierarchy({
      nodes: ordered.map((id) => ({ id, width: 176, height: 120 })), edges: [...edges], columnGap: 68, rowGap: 28,
    });
    result.positions.forEach(({ x, y }, id) => place(id, x, y));
  } else if (mode === "path") {
    path.forEach((id, i) => place(id, i * 232, 0));
    ordered.filter((id) => !positions.has(id)).forEach((id, i) => place(id, (i % path.length) * 232, (1 + Math.floor(i / path.length)) * 160));
  } else {
    const root = mode === "radial" && center && ordered.includes(center) ? center : undefined;
    const origin = (root && fixed.get(root)) || { x: 0, y: 0 };
    let ring = root ? [root] : ordered;
    let radius = 0;
    const remaining = new Set(ordered);
    while (ring.length) {
      radius = Math.max(radius, ring.length === 1 ? 0 : 104 / Math.sin(Math.PI / ring.length));
      const current = new Set(ring);
      ring.forEach((id, i) => {
        remaining.delete(id);
        const angle = 2 * Math.PI * i / ring.length - Math.PI / 2;
        place(id, origin.x + radius * Math.cos(angle), origin.y + radius * Math.sin(angle));
      });
      const adjacent = new Set<string>();
      for (const { source, target } of edges) {
        if (current.has(source)) adjacent.add(target);
        if (current.has(target)) adjacent.add(source);
      }
      ring = [...remaining].filter((id) => adjacent.has(id));
      if (!ring.length) ring = [...remaining];
      radius += 208;
    }
  }
  return positions;
}
