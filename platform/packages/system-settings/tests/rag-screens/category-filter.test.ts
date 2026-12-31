import { describe, expect, it } from "vitest";
import {
  activeCategoryFilters, categoryFiltersText, categoryPathLabel, formatCategoryPaths, NO_CATEGORY_FILTERS, parseCategoryPaths,
} from "../../src/rag-screens/search/category-filter";

// #7271
describe("分類の条件の値", () => {
  it("名前 1 つと、大分類からの名前の並びの配列を読み書きする", () => {
    expect(parseCategoryPaths("")).toEqual([]);
    expect(parseCategoryPaths(" 経理 ")).toEqual([["経理"]]);
    expect(parseCategoryPaths('["経理","人事"]')).toEqual([["経理"], ["人事"]]);
    const paths = [["経理", "申請"], ["人事", "申請"]];
    expect(parseCategoryPaths(formatCategoryPaths(paths))).toEqual(paths);
    // 1 つの大分類は、今までと同じ名前だけの値。
    expect(formatCategoryPaths([["経理"]])).toBe("経理");
    expect(formatCategoryPaths([])).toBe("");
  });

  it.each(["[社外秘] 規程", "[]", "[1]"])("角かっこで始まる名前 %s を配列と取り違えない", (name) => {
    expect(parseCategoryPaths(name)).toEqual([[name]]);
    expect(parseCategoryPaths(formatCategoryPaths([[name]]))).toEqual([[name]]);
  });

  it("別の親の同じ名前が並ぶときだけ、親の名前を添える", () => {
    const paths = [["経理", "申請"], ["人事", "申請"], ["人事", "規程"]];
    expect(paths.map((path) => categoryPathLabel(path, paths))).toEqual(["経理 > 申請", "人事 > 申請", "規程"]);
    expect(categoryFiltersText({ large_category: '["経理","人事"]', middle_category: '[["経理","申請"]]' })).toBe("経理、人事 / 申請");
    expect(categoryFiltersText(undefined)).toBe("");
  });

  it("選んでいない段は送らない", () => {
    expect(activeCategoryFilters(NO_CATEGORY_FILTERS)).toEqual({});
    expect(activeCategoryFilters({ ...NO_CATEGORY_FILTERS, middle_category: "申請" })).toEqual({ middle_category: "申請" });
  });
});
