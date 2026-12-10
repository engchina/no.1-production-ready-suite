import { describe, expect, it } from "vitest";

/**
 * 共有の設定の画面の文言の定義（`src/<画面>/messages.ts` の `*_MESSAGES`）を、書き方の規則に照らして確かめる
 * （#6300・#6301）。画面を描かずに定義だけを読むので、条件で出る文も対象になる。
 *
 * - 欄の説明（key の名前に helper / help / hint を含む文）に、画面の配置に頼る語と `.env` の名前を書かない
 *   （docs/agents/ui.md「欄の説明（helper）は用途だけを書き、状態で変えない」）。
 * - 確定のボタンの文言に対象の名前を付けない（「〇〇を保存」としない。buttons.md §7）。
 * - 日本語と英数字の間は半角の空白を 1 つ空ける（messaging.md §4）。
 */

interface CopyEntry {
  /** `<定義の名前>:<key>`（例: `OCI_MESSAGES:settings.oci.helper.configFile`）。 */
  id: string;
  key: string;
  value: string;
}

// 新しい画面の messages.ts も自動で対象になる。
const modules = import.meta.glob<Record<string, unknown>>("../src/*/messages.ts", { eager: true });

function collectEntries(): CopyEntry[] {
  const entries: CopyEntry[] = [];
  for (const exported of Object.values(modules)) {
    for (const [name, definition] of Object.entries(exported)) {
      if (!name.endsWith("_MESSAGES") || typeof definition !== "object" || definition === null) continue;
      for (const [key, value] of Object.entries(definition)) {
        if (typeof value === "string") entries.push({ id: `${name}:${key}`, key, value });
      }
    }
  }
  return entries;
}

const ENTRIES = collectEntries();
/** 欄・区画の説明の文（helper / help / hint）。 */
const EXPLANATIONS = ENTRIES.filter((entry) => /helper|help|hint/i.test(entry.key));

/** 画面の配置に頼る語。「以上の」「上下の矢印」のような別の意味の語は除く。 */
const PLACEMENT_WORDS = /(?<![以左右上下])[右左上下]の|[右左][上下]|[右左]側|[右左]端/;
/** `.env` と、環境変数の名前（接頭辞は docs/agents/naming.md の `PLATFORM_` / `RAG_` / `NL2SQL_` / `AGENT_`）。 */
const ENV_NAMES = /\.env(?![A-Za-z])|(?<![A-Za-z0-9_])(?:PLATFORM|RAG|NL2SQL|AGENT)_[A-Z0-9_*]+/;
/** 日本語と英数字が空白なしで隣り合う箇所。 */
const NO_SPACE_BETWEEN_SCRIPTS = /[ぁ-んァ-ヶー一-龠々][A-Za-z0-9]|[A-Za-z0-9][ぁ-んァ-ヶ一-龠々]/;

/**
 * 空白をまだ入れていない文（#6300 の残り）。「ログインユーザーID」「リクエストID」は backend のエラーの文・
 * NL2SQL の辞書・3 製品のテストと同じ語なので、そろえて直すまでここに載せる。直したら、ここからも消す。
 */
const KNOWN_NO_SPACE = [
  "AUTH_MESSAGES:requestId",
  "AUTH_MESSAGES:loginUserId",
  "AUTH_MESSAGES:loginRequired",
  "USERS_ROLES_MESSAGES:security.users.loginUserId",
  "USERS_ROLES_MESSAGES:security.users.loginUserIdRequired",
  "USERS_ROLES_MESSAGES:security.users.loginUserIdConflict",
];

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

  it("欄の説明に、画面の配置に頼る語（右の・左の・上の・下の）を書かない", () => {
    // 375px では欄の横のボタンが下へ回るなど、画面の幅で並びが変わる。対象はラベル・ボタンの名前で指す。
    expect(violations(EXPLANATIONS, PLACEMENT_WORDS)).toEqual([]);
  });

  it("欄の説明に、.env と環境変数の名前を書かない", () => {
    // 設定の場所は、未設定で困る状態の警告（何が起きたか + どうするか）と配備の文書に書く。
    expect(violations(EXPLANATIONS, ENV_NAMES)).toEqual([]);
  });

  it("配置の語と環境変数の名前の判定が、別の意味の語を誤って拾わない", () => {
    for (const text of ["右のボタンで読み取ります。", "下の欄に入力します。", "画面の右側で確かめます。", "右上のボタン"]) {
      expect(PLACEMENT_WORDS.test(text), text).toBe(true);
    }
    for (const text of ["2 文字以上の名前", "上下の矢印キーで移動します。", "左右の矢印キー"]) {
      expect(PLACEMENT_WORDS.test(text), text).toBe(false);
    }
    for (const text of ["platform/.env を直します。", "PLATFORM_ORACLE_ADB_OCID を直します。", "PLATFORM_AIDP_* を直します。"]) {
      expect(ENV_NAMES.test(text), text).toBe(true);
    }
    for (const text of ["ADB OCID を確認します。", "OCI Enterprise AI を使うときだけ入力します。", "DROP_ALL を入力します。"]) {
      expect(ENV_NAMES.test(text), text).toBe(false);
    }
  });

  it("確定のボタンの文言に対象の名前を付けない（「〇〇を保存」としない）", () => {
    // 対象は区画の見出しが示す。同じ画面に保存が 2 つあるときは、読み上げ名に区画の見出しを付けて区別する。
    expect(violations(ENTRIES, /を保存$/)).toEqual([]);
    // 保存のボタンの key（`save`・`….actions.save`・`….common.save`・`settings.model.save`）。処理中の文（`processing.save`）は除く。
    const saveLabels = ENTRIES.filter((entry) => /(^|\.)save$/.test(entry.key) && !/processing\.save$/.test(entry.key));
    expect(saveLabels.length).toBeGreaterThan(5);
    expect(saveLabels.filter((entry) => entry.value !== "保存").map((entry) => entry.id)).toEqual([]);
  });

  it("日本語と英数字の間に半角の空白を入れる", () => {
    const found = ENTRIES.filter((entry) => NO_SPACE_BETWEEN_SCRIPTS.test(entry.value)).map((entry) => entry.id);
    expect(found.filter((id) => !KNOWN_NO_SPACE.includes(id)).map((id) => `${id} = ${ENTRIES.find((entry) => entry.id === id)?.value}`)).toEqual([]);
    // 直した文が一覧に残っていない。
    expect(KNOWN_NO_SPACE.filter((id) => !found.includes(id))).toEqual([]);
  });
});
