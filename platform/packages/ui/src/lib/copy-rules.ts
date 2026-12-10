/**
 * 画面の文言の書き方の規則を、文言の定義（key → 文）に照らして確かめる検査（#6300・#6301・#6308）。
 *
 * 共有の設定の画面（`@production-ready/system-settings` の `*_MESSAGES`）と 3 製品の i18n の辞書の単体テストが、
 * 同じ判定を使う。規則の正本は platform/docs/ux-contracts/messaging.md §4・§4.4 と docs/agents/ui.md
 * 「欄の説明（helper）」。判定は文字の並びだけで決め、特定の語の一覧を持たない。
 *
 * ```ts
 * const entries = copyEntriesFrom(ja);
 * expect(findPlacementWordViolations(entries)).toEqual([]);
 * expect(findMissingScriptSpaces(entries)).toEqual([]);
 * ```
 */

export interface CopyEntry {
  /** 違反の一覧に出す名前（`<定義の名前>:<key>` や key）。 */
  id: string;
  key: string;
  value: string;
}

/** 辞書（key → 文）から、文の値だけを取り出す。 */
export function copyEntriesFrom(definition: Readonly<Record<string, unknown>>, prefix = ""): CopyEntry[] {
  return Object.entries(definition).flatMap(([key, value]) =>
    typeof value === "string" ? [{ id: `${prefix}${key}`, key, value }] : [],
  );
}

/** 欄・区画の説明の文（key の名前に helper / help / hint を含む）。 */
export function isExplanationKey(key: string): boolean {
  return /helper|help|hint/i.test(key);
}

/**
 * 画面の配置に頼る語（「右の」「左の」「上の」「下の」「右上」「右側」「右端」など）。
 *
 * 次は画面の配置ではないので拾わない（messaging.md §4.4「配置の語の判定」）:
 * - 漢字・カタカナに続く「上の」「下の」（熟語の一部）: 「以上の」「業務上の」「原本上の」「却下の」
 * - 「の」に続く「上の」「下の」（名前を挙げた対象との上下の関係。文書・階層の構造を指す）:
 *   「見出しの下の段落」「節の下の区分」「その下の階層」
 * - 「左右」の「右の」（「左右の矢印」）
 * 「右」「左」は前の字に関わらず拾う（「画面右上のメニュー」「画面の右側」「一覧右端の操作」は、画面の幅で
 * 位置が変わる）。
 */
export const PLACEMENT_WORDS =
  /(?<![左右])(?:[右左]の|[右左][上下]|[右左]側|[右左]端)|(?<![一-龠々ァ-ヶーの])[上下]の/;

/** 日本語と英数字が空白なしで隣り合う箇所。 */
export const NO_SPACE_BETWEEN_SCRIPTS = /[ぁ-んァ-ヶー一-龠々][A-Za-z0-9]|[A-Za-z0-9][ぁ-んァ-ヶ一-龠々]/;

/**
 * 「」の中（引用）を除いた文。引用は利用者の文書・入力の表記をそのまま写すので（「第1条」「令和6年度」など）、
 * 和欧の空きを確かめない（messaging.md §4「日本語と英数字の間」）。
 */
export function withoutQuotations(value: string): string {
  return value.replace(/「[^「」]*」/g, "「」");
}

function describe(entry: CopyEntry): string {
  return `${entry.id} = ${entry.value}`;
}

/** 画面の配置に頼る語を含む文。 */
export function findPlacementWordViolations(entries: readonly CopyEntry[]): string[] {
  return entries.filter((entry) => PLACEMENT_WORDS.test(entry.value)).map(describe);
}

/** 日本語と英数字の間に空白が無い文（引用の中は除く）。 */
export function findMissingScriptSpaces(entries: readonly CopyEntry[]): string[] {
  return entries.filter((entry) => NO_SPACE_BETWEEN_SCRIPTS.test(withoutQuotations(entry.value))).map(describe);
}
