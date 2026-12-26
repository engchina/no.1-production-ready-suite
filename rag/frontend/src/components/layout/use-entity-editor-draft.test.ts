import { describe, expect, it } from "vitest";

import { followInitial, rebaseDraft } from "./use-entity-editor-draft";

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

// #7235: エディタを開いている間に、ほかの画面・ほかの人が変えた値を取り込む。
describe("followInitial", () => {
  type Draft = { description: string; config: { model: string; ids: string[] } };
  const value = (model: string, description = "A"): Draft => ({ description, config: { model, ids: ["1"] } });
  const open = (initial: Draft) => ({ baseline: initial, draft: initial, source: JSON.stringify(initial) });

  it("説明だけを変えた下書きは、説明を残してモデルを後継にする", () => {
    const state = followInitial({ ...open(value("old")), draft: value("old", "B") }, value("new"));
    expect(state.draft).toEqual(value("new", "B"));
    expect(state.baseline).toEqual(value("new"));
  });

  it("変更が無ければ、取り直した値と同じ（未保存にならない）", () => {
    const state = followInitial(open(value("old")), value("new"));
    expect(state.draft).toEqual(state.baseline);
  });

  it("中身が同じで参照だけが変わったときは、作り直さない", () => {
    const state = { ...open(value("old")), draft: value("old", "B") };
    expect(followInitial(state, value("old"))).toBe(state);
  });

  it("保存した後に、サーバーが整えた値を取り直しても、未保存に戻らない", () => {
    const saved = value("old", " B ");
    const state = followInitial({ ...open(value("old")), draft: saved, baseline: saved }, value("old", "B"));
    expect(state.draft).toEqual(value("old", "B"));
    expect(state.baseline).toEqual(value("old", "B"));
  });
});
