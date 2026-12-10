import assert from "node:assert/strict";
import test from "node:test";

import { copyEntriesFrom, findMissingScriptSpaces, findPlacementWordViolations } from "@production-ready/ui";

import { ja } from "../src/lib/i18n";

/**
 * 文言の書き方の規則（#6308）。判定は共有の設定の画面の検査と同じ `@production-ready/ui` の copy-rules。
 * 規則の正本は platform/docs/ux-contracts/messaging.md §4（和欧の空き）・§4.4（配置の語の判定）。
 */
const entries = copyEntriesFrom(ja);

test("辞書の文を読めている（検査が空振りしていない）", () => {
  assert.ok(entries.length > 1000, `${entries.length} 件`);
});

test("画面の配置に頼る語（右の・左の・上の・下の）を書かない", () => {
  // 375px では横の区画が下へ回るなど、画面の幅で並びが変わる。対象はラベル・ボタン・区画の名前で指す。
  assert.deepEqual(findPlacementWordViolations(entries), []);
});

test("日本語と英数字の間に半角の空白を入れる（「」の中の引用は除く）", () => {
  assert.deepEqual(findMissingScriptSpaces(entries), []);
});
