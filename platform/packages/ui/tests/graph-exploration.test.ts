import { describe, expect, it } from "vitest";
import { directedGraphBundles, reachableGraphBranches } from "../src/lib/graph-exploration";
import { keepClearLabels, placeOverviewLabels } from "../src/lib/graph-overview-labels";

describe("関係の探索", () => {
  it("逆方向の矢印と同方向の三つの内訳を保持する", () => {
    const relations = ["AB", "AB", "BA", "AB"];
    expect([...directedGraphBundles(relations, (edge) => [edge[0], edge[1]]).values()]).toEqual([["AB", "AB", "AB"], ["BA"]]);
  });

  it("枝を閉じた後も別の親から辿れる孫と循環を一度だけ表示する", () => {
    const branches = [{ owner: "A", ids: ["C", "D"] }, { owner: "B", ids: ["C"] }, { owner: "C", ids: ["E", "B"] }, { owner: "D", ids: ["F"] }];
    const reachable = (input: typeof branches) => reachableGraphBranches(["A", "B"], input, (b) => b.owner, (b) => b.ids);
    expect(reachable(branches)).toHaveLength(4);
    expect(reachable(branches.slice(1)).map((b) => b.owner)).toEqual(["B", "C"]);
  });

  it("画布の端に点が集まっても各名称を画布内の別の空き区間に置く", () => {
    const viewport = { left: 50, right: 425, top: 20, bottom: 400 };
    const anchors = Array.from({ length: 5 }, (_, i) => ({ x: 60 + i * 3, y: 27 + i, width: 104, height: 18 }));
    const labels = placeOverviewLabels(anchors, viewport);
    for (const [index, box] of labels.entries()) {
      expect(box.left).toBeGreaterThanOrEqual(viewport.left);
      expect(box.top).toBeGreaterThanOrEqual(viewport.top);
      expect(box.right).toBeLessThanOrEqual(viewport.right);
      expect(box.bottom).toBeLessThanOrEqual(viewport.bottom);
      expect(labels.slice(0, index).every(other => box.right <= other.left || other.right <= box.left ||
        box.bottom <= other.top || other.bottom <= box.top)).toBe(true);
    }
  });

  it("件数のラベルは、点・名称・先に残したラベルに重なるものを残さない（#6081）", () => {
    const box = (left: number, top: number) => ({ left, top, right: left + 60, bottom: top + 20 });
    const dot = { left: 300, top: 100, right: 310, bottom: 110 };
    // 1 つ目は空いている。2 つ目は 1 つ目に、3 つ目は点に重なる。4 つ目は 2 つ目（残さない）にだけ重なるので残す。
    expect(keepClearLabels([box(0, 0), box(40, 10), box(280, 95), box(95, 25)], [dot])).toEqual([true, false, false, true]);
    // 辺が接するだけなら重なりではない。
    expect(keepClearLabels([box(0, 0), box(60, 0), box(0, 20)], [])).toEqual([true, true, true]);
  });
});
