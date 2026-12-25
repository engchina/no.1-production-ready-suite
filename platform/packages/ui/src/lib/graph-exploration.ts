/** 二つの端点の組を向きごとにまとめ、詳細で実際の関係を一件ずつ参照できるようにする。 */
export function directedGraphBundles<T>(
  edges: readonly T[],
  endpoints: (edge: T) => readonly [string, string],
): Map<string, T[]> {
  const bundles = new Map<string, T[]>();
  for (const edge of edges) {
    const key = JSON.stringify(endpoints(edge));
    const group = bundles.get(key);
    if (group) group.push(edge);
    else bundles.set(key, [edge]);
  }
  return bundles;
}

/** 探索の起点から到達できる追加分だけを返す。循環と複数の親を持つ原文も一度だけ辿る。 */
export function reachableGraphBranches<T>(
  seeds: readonly string[], branches: readonly T[], ownerOf: (branch: T) => string,
  childrenOf: (branch: T) => readonly string[],
): T[] {
  const byOwner = new Map<string, T[]>();
  for (const branch of branches) {
    const owner = ownerOf(branch);
    const owned = byOwner.get(owner);
    if (owned) owned.push(branch);
    else byOwner.set(owner, [branch]);
  }
  const visible: T[] = [];
  const queue = [...seeds];
  const visited = new Set(seeds);
  for (let i = 0; i < queue.length; i++) {
    for (const branch of byOwner.get(queue[i]) ?? []) {
      visible.push(branch);
      for (const id of childrenOf(branch)) {
        if (!visited.has(id)) { visited.add(id); queue.push(id); }
      }
    }
  }
  return visible;
}
