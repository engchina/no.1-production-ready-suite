import { copyEntriesFrom, findMissingScriptSpaces, findPlacementWordViolations } from "@production-ready/ui";
import { describe, expect, it } from "vitest";

import { ragScreensJa } from "@production-ready/system-settings/rag-screens/lib/i18n";

import { ja } from "./i18n";

/**
 * 文言の module（`i18n/<名前>.ts`）の置き場所の規則を確かめる（#6140）。
 *
 * 1 つの object literal なら TypeScript が同じキーの重複を止めるが、module を展開して組み立てると
 * 後の展開が黙って勝つ。重複・展開の足し忘れ・置き場所のずれをここで止める。
 */
const loaded = import.meta.glob<Record<string, Record<string, string>>>("./i18n/*.ts", {
  eager: true,
});
const modules = new Map(
  Object.entries(loaded).map(([path, exports]) => [
    path.replace(/^\.\/i18n\//, "").replace(/\.ts$/, ""),
    exports,
  ])
);
const COMMON = "common";

/** キーの先頭から 1 語以上を camelCase でつないだ名前の module のうち、最も長く一致するもの。無ければ common。 */
function expectedModule(key: string): string {
  const segments = key.split(".");
  for (let length = segments.length; length >= 1; length -= 1) {
    const name = segments
      .slice(0, length)
      .map((segment, index) =>
        index === 0 ? segment : segment.charAt(0).toUpperCase() + segment.slice(1)
      )
      .join("");
    if (modules.has(name)) return name;
  }
  return COMMON;
}

describe("文言の module（i18n/）", () => {
  it("module は `<ファイル名>Ja` だけを export する", () => {
    expect(modules.size).toBeGreaterThan(1);
    expect(modules.has(COMMON)).toBe(true);
    for (const [name, exports] of modules) {
      expect(Object.keys(exports), name).toEqual([`${name}Ja`]);
    }
  });

  it("同じキーを 2 つの module に書かない", () => {
    const owners = new Map<string, string[]>();
    for (const [name, exports] of modules) {
      for (const key of Object.keys(exports[`${name}Ja`] ?? {})) {
        owners.set(key, [...(owners.get(key) ?? []), name]);
      }
    }
    const duplicated = [...owners].filter(([, names]) => names.length > 1);
    expect(duplicated).toEqual([]);
  });

  it("「AI 活用」の RAG の画面の文言（共有の rag-screens）と同じキーを書かない", () => {
    const shared = new Set(Object.keys(ragScreensJa));
    const duplicated = [...modules].flatMap(([name, exports]) =>
      Object.keys(exports[`${name}Ja`] ?? {}).filter((key) => shared.has(key)).map((key) => `${name}: ${key}`)
    );
    expect(duplicated).toEqual([]);
  });

  it("すべての module を `ja` に展開している", () => {
    const table: Record<string, string> = ja;
    const missing: string[] = [];
    for (const [name, exports] of modules) {
      for (const [key, value] of Object.entries(exports[`${name}Ja`] ?? {})) {
        if (table[key] !== value) missing.push(`${name}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("キーは、名前が最も長く一致する module に置く（無ければ common）", () => {
    const misplaced: string[] = [];
    for (const [name, exports] of modules) {
      for (const key of Object.keys(exports[`${name}Ja`] ?? {})) {
        const expected = expectedModule(key);
        if (expected !== name) misplaced.push(`${key}: ${name}.ts → ${expected}.ts`);
      }
    }
    expect(misplaced).toEqual([]);
  });
});

/**
 * 文言の書き方の規則（#6308）。判定は共有の設定の画面の検査と同じ `@production-ready/ui` の copy-rules。
 * 規則の正本は platform/docs/ux-contracts/messaging.md §4（和欧の空き）・§4.4（配置の語の判定）。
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
