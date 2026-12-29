import { expect, it } from "vitest";
import samples from "../../backend_core/tests/text_match_samples.json";
import { matchesAllTerms, matchesQuery, normalizeForMatch } from "../src/lib/text-match";

it("表記をそろえた形が backend と同じになる", () => {
  for (const [text, key] of Object.entries(samples.keys)) {
    expect(normalizeForMatch(text)).toBe(key);
  }
});

it("欄ごとに比べ、隣の欄にまたがって当てない", () => {
  expect(matchesQuery("ＡＢ c", "x", "ab C")).toBe(true);
  expect(matchesQuery("売上原価", "売上", "原価")).toBe(false);
  expect(matchesQuery(" ", null)).toBe(true);
  expect(matchesAllTerms("原価 売上", "売上", undefined, "原価")).toBe(true);
  expect(matchesAllTerms("原価 粗利", "売上", "原価")).toBe(false);
});
