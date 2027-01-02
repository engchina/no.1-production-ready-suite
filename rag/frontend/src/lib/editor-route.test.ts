import { describe, expect, it } from "vitest";

import { editorItemHref, parseEditorTarget } from "./editor-route";

describe("parseEditorTarget", () => {
  it("?id= が無い・空白だけなら一覧", () => {
    expect(parseEditorTarget(null)).toEqual({ kind: "list" });
    expect(parseEditorTarget("")).toEqual({ kind: "list" });
    expect(parseEditorTarget("  ")).toEqual({ kind: "list" });
  });

  it("new は新規、それ以外はその ID の編集", () => {
    expect(parseEditorTarget("new")).toEqual({ kind: "new" });
    expect(parseEditorTarget("bv-1")).toEqual({ kind: "edit", id: "bv-1" });
  });
});

describe("editorItemHref", () => {
  it("別の対象の URL には、前の対象の中の位置（タブ・業務ガイド）を残さない", () => {
    expect(editorItemHref("/p", "q=x&id=a&tab=guides&guide=g1", "b")).toBe("/p?q=x&id=b");
  });

  it("対象の中の編集の URL は、対象とタブを残す", () => {
    expect(editorItemHref("/p", "id=a&tab=guides", "g1", "guide")).toBe("/p?id=a&tab=guides&guide=g1");
  });
});
