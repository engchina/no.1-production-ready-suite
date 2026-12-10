import { copyEntriesFrom, findMissingScriptSpaces, findPlacementWordViolations } from "@production-ready/ui";
import { describe, expect, it } from "vitest";

import { ja } from "./i18n";

/**
 * 文言の書き方の規則（#6308）。判定は共有の設定の画面の検査と同じ `@production-ready/ui` の copy-rules。
 * 規則の正本は platform/docs/ux-contracts/messaging.md §4（和欧の空き）・§4.4（配置の語の判定）。
 * RAG と共有の文言（`rag-i18n.ts`）も、Agent の辞書に入った形で確かめる。
 */
describe("文言の書き方の規則", () => {
  const entries = copyEntriesFrom(ja);

  it("辞書の文を読めている（検査が空振りしていない）", () => {
    expect(entries.length).toBeGreaterThan(1000);
  });

  it("画面の配置に頼る語（右の・左の・上の・下の）を書かない", () => {
    // 375px では横の区画が下へ回るなど、画面の幅で並びが変わる。対象はラベル・ボタン・区画の名前で指す。
    expect(findPlacementWordViolations(entries)).toEqual([]);
  });

  it("日本語と英数字の間に半角の空白を入れる（「」の中の引用は除く）", () => {
    expect(findMissingScriptSpaces(entries)).toEqual([]);
  });
});
