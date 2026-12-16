import { describe, expect, it } from "vitest";
import { trialDuplicates } from "./trial-duplicates";

const item = { id: 1, title: " 資料Ａ ", type_name: "資料", allowed: true, refs: [1] };
const second = { ...item, id: 2, title: "資料a", refs: [2, 2, 9] };
const sources = new Map([
  [1, { id: 1, document_id: "A", text: "合成原文 1" }],
  [2, { id: 2, document_id: "B", text: "合成原文 2" }],
  [9, { id: 9, document_id: "C", text: "選択外の文書" }],
]);
const titles = new Map([["A", "文書 A"], ["B", "文書 B"]]);

describe("試し抽出の統合候補", () => {
  it("正規化した名前ごとに別の項目と選択中の文書の原文だけをまとめる", () => {
    const groups = trialDuplicates([item, second, item], sources, titles);
    expect(groups).toEqual([[{ ...item, sources: [sources.get(1)] }, { ...second, sources: [sources.get(2)] }]]);
    expect(trialDuplicates([item, second].map((e) => ({ ...e, type_name: null })), sources, titles)).toHaveLength(1);
  });
  it("別の型、対象外、同じ番号、別名、原文なしを候補にしない", () => {
    for (const change of [{ type_name: null }, { type_name: "組織" }, { allowed: false }, { id: 1 },
      { title: "資料 B" }, { title: " " }, { refs: [] }, { refs: [9, 999] }]) {
      expect(trialDuplicates([item, { ...second, ...change }], sources, titles)).toEqual([]);
    }
  });
});
