import type { Core } from "cytoscape";

type Point = { id: string; x: number; y: number; radius: number };

// 線の近くの節点だけを調べる。1 区画以下の間隔で線をたどり、隣の区画も調べる。
// 区画は最大直径より広くし、遠くへドラッグしても空の区画を延々と走査しない。
export function detourIndex(points: Point[]) {
  let radius = 0, left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const p of points) {
    radius = Math.max(radius, p.radius);
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  const cell = Math.max(2 * radius + 1, Math.max(right - left, bottom - top) / Math.sqrt(points.length || 1));
  const bins = new Map<string, Point[]>();
  for (const p of points) {
    const key = Math.floor(p.x / cell) + ":" + Math.floor(p.y / cell);
    const bin = bins.get(key);
    if (bin) bin.push(p);
    else bins.set(key, [p]);
  }
  return (a: Point, b: Point) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length <= a.radius + b.radius) return 0;
    const steps = Math.ceil(length / cell);
    const visited = new Set<string>();
    let distance = 0;
    for (let step = 0; step <= steps; step++) {
      const x = Math.floor((a.x + dx * step / steps) / cell);
      const y = Math.floor((a.y + dy * step / steps) / cell);
      for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) {
        const key = i + ":" + j;
        if (visited.has(key)) continue;
        visited.add(key);
        for (const p of bins.get(key) ?? []) {
          if (p.id === a.id || p.id === b.id) continue;
          const along = ((p.x - a.x) * dx + (p.y - a.y) * dy) / length;
          if (along <= a.radius || length - along <= b.radius) continue;
          const across = Math.abs((p.y - a.y) * dx - (p.x - a.x) * dy) / length;
          if (across > p.radius) continue;
          // 2 次ベジェ曲線は中央で制御点の距離の半分だけ曲がる。終点付近は曲がりを補う。
          const t = along / length;
          distance = Math.max(distance, (p.radius + across + 16) / (2 * t * (1 - t)));
        }
      }
    }
    // 横向きの辺は節点名がある下側を避ける。反対向きでも同じ側を通す。
    if (!distance) return 0;
    return (dx > 0 || (dx === 0 && dy > 0) ? -1 : 1) * Math.min(distance, length / 2);
  };
}

export function routeDetours(cy: Core) {
  const points = new Map(cy.nodes().not(".hidden").nodes().map((node) => [
    node.id(), { id: node.id(), ...node.position(), radius: node.outerWidth() / 2 },
  ] as const));
  const offset = detourIndex([...points.values()]);
  cy.batch(() => {
    cy.edges().forEach((edge) => {
      const a = points.get(edge.source().id()), b = points.get(edge.target().id());
      // 自己参照と平行な辺の扇状配置は Cytoscape に任せる。
      const bend = a && b && a !== b && !edge.hasClass("hidden") && edge.parallelEdges().not(".hidden").length === 1
        ? offset(a, b) : 0;
      if (bend && edge.data("detour") !== bend) edge.data("detour", bend);
      edge.toggleClass("detour", Boolean(bend));
    });
  });
}
