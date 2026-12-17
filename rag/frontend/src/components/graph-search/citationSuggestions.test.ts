import { describe, expect, it } from "vitest";
import { suggestionGraph } from "./citationSuggestions";

const origin = { kb_id: "a", id: "s_" + "a".repeat(64) };
const names = new Map([["a", "A"], ["b", "B"]]);
const source = { kb_id: "a", source_id: origin.id, file_name: null, section_path: null, heading: "", text: "📘別紙と別紙" };
const target = { ...source, kb_id: "b", source_id: "s_" + "b".repeat(64), text: "概要" };
const item = { target, quote: "別紙", start: 1, end: 3 };
const data = { source, items: [item], ambiguous: 1, unresolved: 2 };

describe("別のナレッジベースへの参照候補", () => {
  it("同じ原文を一つにまとめ、二つの引用箇所は別々に扱う", () => {
    const result = suggestionGraph({ ...data, items: [item, { ...item, start: 4, end: 6 }] }, origin, names);
    expect(result?.sources).toHaveLength(2);
    expect(result?.edges.map((e) => [e.target, e.start, e.end])).toEqual([[1, 1, 3], [1, 4, 6]]);
    expect(result?.counts).toEqual({ ambiguous: 1, unresolved: 2 });
  });
  it("起点や表示範囲が変わった場合は表示しない", () => {
    expect(suggestionGraph(data, { ...origin, id: target.source_id }, names)).toBeUndefined();
    expect(suggestionGraph(data, origin, new Map([["a", "A"]]))).toBeUndefined();
  });
  it.each([{ ...item, start: -1 }, { ...item, end: 10 }, { ...item, quote: "本文" },
    { ...item, target: source }, { ...item, target: { ...target, kb_id: "a" } },
    { ...item, target: { ...target, text: "別の原文" } },
  ])("不正な候補を含む応答を破棄する %#", (invalid) => {
    expect(suggestionGraph({ ...data, items: [item, invalid] }, origin, names)).toBeUndefined();
  });
});
