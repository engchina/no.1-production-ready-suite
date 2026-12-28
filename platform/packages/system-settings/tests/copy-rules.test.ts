import {
  PLACEMENT_WORDS,
  copyEntriesFrom,
  findMissingScriptSpaces,
  findPlacementWordViolations,
  isExplanationKey,
  withoutQuotations,
  type CopyEntry,
} from "@production-ready/ui";
import { describe, expect, it } from "vitest";

/**
 * 共有の設定の画面の文言の定義（`src/<画面>/messages.ts` の `*_MESSAGES`）を、書き方の規則に照らして確かめる
 * （#6300・#6301・#6308）。画面を描かずに定義だけを読むので、条件で出る文も対象になる。
 * 配置の語と和欧の空きの判定は 3 製品の辞書の検査と同じ（`@production-ready/ui` の copy-rules）。
 *
 * - 文言に、画面の配置に頼る語を書かない（messaging.md §4.4。欄の説明に限らない）。
 * - 欄の説明（key の名前に helper / help / hint を含む文）に `.env` の名前を書かない
 *   （docs/agents/ui.md「欄の説明（helper）は用途だけを書き、状態で変えない」）。
 * - 確定のボタンの文言に対象の名前を付けない（「〇〇を保存」としない。buttons.md §7）。
 * - 日本語と英数字の間は半角の空白を 1 つ空ける（messaging.md §4）。
 */

// 新しい画面の messages.ts も自動で対象になる。
const modules = import.meta.glob<Record<string, unknown>>("../src/*/messages.ts", { eager: true });

function collectEntries(): CopyEntry[] {
  const entries: CopyEntry[] = [];
  for (const exported of Object.values(modules)) {
    for (const [name, definition] of Object.entries(exported)) {
      if (!name.endsWith("_MESSAGES") || typeof definition !== "object" || definition === null) continue;
      entries.push(...copyEntriesFrom(definition as Record<string, unknown>, `${name}:`));
    }
  }
  return entries;
}

const ENTRIES = collectEntries();
/** 設定の画面の文言（チャットは区画の見出しを持たない画面なので、保存のボタンの書き方だけは分ける。#7352）。 */
const SETTINGS_ENTRIES = ENTRIES.filter((entry) => !entry.id.startsWith("AGENT_CHAT_MESSAGES:"));
/** 欄・区画の説明の文（helper / help / hint）。 */
const EXPLANATIONS = ENTRIES.filter((entry) => isExplanationKey(entry.key));

/** `.env` と、環境変数の名前（接頭辞は docs/agents/naming.md の `PLATFORM_` / `RAG_` / `NL2SQL_` / `AGENT_`）。 */
const ENV_NAMES = /\.env(?![A-Za-z])|(?<![A-Za-z0-9_])(?:PLATFORM|RAG|NL2SQL|AGENT)_[A-Z0-9_*]+/;

function violations(entries: readonly CopyEntry[], pattern: RegExp): string[] {
  return entries.filter((entry) => pattern.test(entry.value)).map((entry) => `${entry.id} = ${entry.value}`);
}

describe("共有の設定の画面の文言の書き方", () => {
  it("文言の定義を読めている（検査が空振りしていない）", () => {
    expect(ENTRIES.length).toBeGreaterThan(500);
    expect(EXPLANATIONS.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([
        "OCI_MESSAGES:settings.oci.helper.configFile",
        "DATABASE_MESSAGES:settings.adb.helper.ocid",
        "MODEL_MESSAGES:settings.model.defaults.textHelp",
        "UPLOAD_STORAGE_MESSAGES:helperLocalStorageDir",
      ]),
    );
  });

  it("文言に、画面の配置に頼る語（右の・左の・上の・下の）を書かない", () => {
    // 375px では欄の横のボタンが下へ回るなど、画面の幅で並びが変わる。対象はラベル・ボタン・区画の名前で指す。
    expect(findPlacementWordViolations(ENTRIES)).toEqual([]);
  });

  it("欄の説明に、.env と環境変数の名前を書かない", () => {
    // 設定の場所は、未設定で困る状態の警告（何が起きたか + どうするか）と配備の文書に書く。
    expect(violations(EXPLANATIONS, ENV_NAMES)).toEqual([]);
  });

  it("配置の語と環境変数の名前の判定が、別の意味の語を誤って拾わない", () => {
    // 配置の語の判定の用例は @production-ready/ui の copy-rules のテストが持つ。ここでは代表だけを確かめる。
    expect(PLACEMENT_WORDS.test("右のボタンで読み取ります。")).toBe(true);
    expect(PLACEMENT_WORDS.test("2 文字以上の名前")).toBe(false);
    for (const text of ["platform/.env を直します。", "PLATFORM_ORACLE_ADB_OCID を直します。", "PLATFORM_AIDP_* を直します。"]) {
      expect(ENV_NAMES.test(text), text).toBe(true);
    }
    for (const text of ["ADB OCID を確認します。", "OCI Enterprise AI を使うときだけ入力します。", "DROP_ALL を入力します。"]) {
      expect(ENV_NAMES.test(text), text).toBe(false);
    }
  });

  it("確定のボタンの文言に対象の名前を付けない（「〇〇を保存」としない）", () => {
    // 対象は区画の見出しが示す。同じ画面に保存が 2 つあるときは、読み上げ名に区画の見出しを付けて区別する。
    expect(violations(SETTINGS_ENTRIES, /を保存$/)).toEqual([]);
    // 保存のボタンの key（`save`・`….actions.save`・`….common.save`・`settings.model.save`）。処理中の文（`processing.save`）は除く。
    const saveLabels = SETTINGS_ENTRIES.filter((entry) => /(^|\.)save$/.test(entry.key) && !/processing\.save$/.test(entry.key));
    expect(saveLabels.length).toBeGreaterThan(5);
    expect(saveLabels.filter((entry) => entry.value !== "保存").map((entry) => entry.id)).toEqual([]);
  });

  it("日本語と英数字の間に半角の空白を入れる", () => {
    expect(findMissingScriptSpaces(ENTRIES)).toEqual([]);
    // 「」の中は利用者の文書・入力の表記の写しなので確かめない（messaging.md §4）。
    expect(withoutQuotations("「第1条」を参照")).toBe("「」を参照");
  });
});
