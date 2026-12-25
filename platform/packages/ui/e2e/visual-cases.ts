// D-6852。実行時の製品名や外部データに依存しない共通の画像比較条件。
export const visualCases = [
  { name: "navigation", path: "/chat" },
  { name: "chat", path: "/chat" },
  { name: "form", path: "/settings/appearance" },
  { name: "list", path: "/settings/security/api-keys" },
  { name: "dialog", path: "/settings/security/api-keys" },
] as const;

export const visualOptions = {
  animations: "disabled",
  scale: "device",
  threshold: 0,
  maxDiffPixels: 0,
} as const;

export function visualViewport(isMobile: boolean) {
  return isMobile ? { width: 375, height: 812 } : { width: 1440, height: 900 };
}

// 自動配置そのものは各製品の操作テストで確認する。画像比較用に節点の順序と位置を固定する。
export async function stabilizeGraph(root: Element, integralScale?: boolean) {
  type Core = {
    stop(): void;
    nodes(): Array<{ id(): string; stop(): void; emit(event: string): void; position(p: { x: number; y: number }): void }>;
    width(): number;
    height(): number;
    viewport(options: { zoom: number; pan: { x: number; y: number } }): void;
    elements(): unknown;
    renderer(): { data: Record<string, { lookup: { constructor: new (...args: unknown[]) => unknown }; getKey: unknown; doesEleInvalidateKey: unknown; invalidateElements(eles: unknown): void }> };
    forceRender(): void;
    on(event: "render", fn: () => void): void;
    off(event: "render", fn: () => void): void;
  };
  const host = root.firstElementChild as HTMLElement & { _cyreg?: { cy: Core } };
  const cy = host?._cyreg?.cy;
  if (!cy) throw new Error("図の描画先が見つかりません");
  cy.stop();
  const nodes = Array.from(cy.nodes()).sort((a, b) => a.id().localeCompare(b.id(), "en"));
  if (!nodes.length) throw new Error("図に節点がありません");
  const columns = Math.ceil(Math.sqrt(nodes.length));
  nodes.forEach((node, i) => {
    node.stop();
    node.position({ x: (i % columns) * 200, y: Math.floor(i / columns) * 140 + (i % columns) ** 2 * 4 });
  });
  // ラベルの実測値や曲線の外接矩形に拡大率が左右されないよう、配置枠を基準にする。
  const width = (columns - 1) * 200;
  const height = (Math.ceil(nodes.length / columns) - 1) * 140 + (columns - 1) ** 2 * 4;
  const available = Math.min(1.2, cy.width() / (width + 168), cy.height() / (height + 160));
  // 小さな図では等倍か半分の倍率でサブピクセル描画の揺れを避ける。
  const zoom = integralScale && available >= 0.5 ? Math.floor(available * 2) / 2 : available;
  cy.viewport({ zoom, pan: { x: (cy.width() - width * zoom) / 2, y: (cy.height() - height * zoom) / 2 } });
  // 固定前の自動配置に由来する線の迂回情報を、ドラッグ完了時と同じ処理で更新する。
  nodes[0].emit("dragfree");
  if (integralScale === false) {
    // 同じ文字の画像は、最初に描いた線の位置のまま使い回される。最初に描く時点は配信の方法（dev・preview）で変わるので、
    // 固定前の位置で作った画像を捨てて作り直す（#7177）。
    // ponytail: 値を渡さない NL2SQL の図は今の基準で安定しているので対象外。Wiki（true）は基準と一緒に #7177 で足し、
    // 条件は `integralScale !== undefined` になる。
    const caches = cy.renderer().data;
    for (const name of ["eleTxrCache", "lblTxrCache", "slbTxrCache", "tlbTxrCache"]) {
      const cache = caches[name];
      cache.lookup = new cache.lookup.constructor(cache.getKey, cache.doesEleInvalidateKey) as typeof cache.lookup;
    }
    caches.lyrTxrCache.invalidateElements(cy.elements());
  }
  // DOM の寸法が同じでも拡縮後のテクスチャは複数フレームに分けて描き直される。
  // 初回描画を確認し、描画が止まるまで待つ。期待画像は待機条件に使わない。
  const start = performance.now();
  let renderedAt = 0;
  const onRender = () => { renderedAt = performance.now(); };
  cy.on("render", onRender);
  try {
    cy.forceRender();
    while (performance.now() - start < 5000) {
      await new Promise(requestAnimationFrame);
      if (renderedAt && performance.now() - renderedAt >= 550) return;
    }
    throw new Error("図の描画が安定しません");
  } finally {
    cy.off("render", onRender);
  }
}

// 初回の拡縮や遅延した再配置が終わるまで待つ。停止しなければ検査を失敗させる。
export async function waitForGraphViewport(root: Element) {
  const start = performance.now();
  let last = "";
  let since = start;
  while (performance.now() - start < 5000) {
    await new Promise(requestAnimationFrame);
    const rect = root.getBoundingClientRect();
    const key = [rect.x, rect.y, rect.width, rect.height, getComputedStyle(root).transform].join();
    if (key !== last) {
      last = key;
      since = performance.now();
    } else if (performance.now() - since >= 550) return;
  }
  throw new Error("画布の位置が安定しません");
}

export function seedVisualLayout() {
  // 初期の力学配置でも乱数列を揃え、固定位置へ移す前の線と描画キャッシュの差を防ぐ。
  let seed = 6852;
  Math.random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
