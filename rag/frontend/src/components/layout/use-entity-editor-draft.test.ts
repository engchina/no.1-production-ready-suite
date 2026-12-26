import { describe, expect, it } from "vitest";

import { rebaseDraft } from "./use-entity-editor-draft";

// #7235: 復元した下書きは、利用者が変えた項目だけを最新の値に重ねる。
describe("rebaseDraft", () => {
  type Draft = { name: string; config: { model?: string; ids: string[]; query: { limit: number } } };
  const base: Draft = { name: "A", config: { model: "old", ids: ["1"], query: { limit: 1 } } };
  const latest: Draft = { name: "A", config: { model: "new", ids: ["1", "2"], query: { limit: 1 } } };

  it("変えていない項目は最新の値、変えた項目は下書きの値にする", () => {
    const draft: Draft = { ...base, name: "B", config: { ...base.config, query: { limit: 5 } } };
    expect(rebaseDraft(base, draft, latest)).toEqual({
      name: "B",
      config: { model: "new", ids: ["1", "2"], query: { limit: 5 } },
    });
  });

  it("同じ項目を両方で変えたら下書きを残し、消した項目は消えたままにする", () => {
    const draft: Draft = { name: "A", config: { ids: ["3"], query: { limit: 1 } } };
    expect(rebaseDraft(base, draft, latest)).toEqual({ name: "A", config: { ids: ["3"], query: { limit: 1 } } });
  });

  it("配列どうしは丸ごと比べる", () => {
    expect(rebaseDraft(["1"], ["1"], ["2"])).toEqual(["2"]);
  });
});
