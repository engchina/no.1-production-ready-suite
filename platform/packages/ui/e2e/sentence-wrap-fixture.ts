/**
 * テストの終わりに、画面の説明文が 1 行に入らないとき、文末（。）の後で改行していることを確かめる（#7190。messaging.md §4.1）。
 *
 * - 見るのは**製品と共有の画面の文言だけ**。ソースの文字列（i18n の辞書など）に同じ文があるものに限り、
 *   文書の原文・AI の回答・利用者が付けた名前と説明は見ない。`{name}` などの差し込みは、どの値でも同じ文とみなす。
 * - 前後に別の文字が付いた文、サーバーが返した文、テストの途中の画面は見つけられない。
 * - 見るのはテストの `page` の、終わったときの画面だけ。失敗したテストには重ねない。閉じたページ・遷移の途中は見ない。
 * - 直し方: 説明文を共有の `<MessageText text={...} />` で描く。
 *
 * 3 製品の `test` がこの関数で包む（置き場所と型の理由は `fieldset-box-fixture.ts` と同じ）。
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { findMidSentenceWraps, type EvaluatePage } from "./layout-checks";

interface CheckedPage extends EvaluatePage {
  isClosed(): boolean;
}

type SentenceWrapFixture = [
  (
    args: { page: CheckedPage },
    use: (value: undefined) => Promise<void>,
    testInfo: { status?: string; expectedStatus: string }
  ) => Promise<void>,
  { auto: true },
];

interface Extendable {
  extend(fixtures: { sentenceWrapCheck: SentenceWrapFixture }): unknown;
}

/** 製品の frontend（Playwright を動かす場所）から見た、画面の文言があるソース。 */
const SOURCES = ["src", "../../platform/packages/ui/src", "../../platform/packages/system-settings/src"];

let matchers: RegExp[] | undefined;

/** ソースの文字列のうち、2 文以上のもの。落ちそうな文を見つけたときに 1 回だけ読む。 */
function copyMatchers(): RegExp[] {
  if (matchers) return matchers;
  const texts = new Set<string>();
  for (const source of SOURCES) {
    for (const file of readdirSync(path.resolve(source), { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(file) || /\.test\./.test(file)) continue;
      const code = readFileSync(path.resolve(source, file), "utf8");
      for (const match of code.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*[。！？](?:(?!\1)[^\\\n]|\\.)+)\1/g)) texts.add(match[2] ?? "");
    }
  }
  matchers = Array.from(texts, (text) => {
    const parts = text.replace(/\s+/g, " ").trim().split(/\$?\{[^{}]*\}/);
    return new RegExp(`^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  });
  return matchers;
}

/** 読み上げの説明との比較に使う。`MessageText` は文ごとの箱なので、文の間に空白が入る。 */
export function sentencesPattern(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/([。！？])(?=[^」』）])/g, "$1\\s*"));
}

/** ソースにある 2 文以上の文言か（差し込みはどの値でもよい）。 */
export function isScreenCopy(text: string): boolean {
  return copyMatchers().some((matcher) => matcher.test(text));
}

export function withSentenceWrapCheck<T>(base: T): T {
  const sentenceWrapCheck: SentenceWrapFixture = [
    async ({ page }, use, testInfo) => {
      await use(undefined);
      if (testInfo.status !== testInfo.expectedStatus || page.isClosed()) return;
      let found: Awaited<ReturnType<typeof findMidSentenceWraps>>;
      try {
        found = await findMidSentenceWraps(page);
      } catch (error) {
        // 遷移の途中・閉じかけのページは見ない。それ以外の失敗（検査の不具合）は隠さない。
        if (/closed|destroyed|navigat/i.test(String(error))) return;
        throw error;
      }
      const copy = found.filter((item) => isScreenCopy(item.text));
      if (copy.length === 0) return;
      throw new Error(
        "説明文が 1 行に入らないのに、「。」の後で改行していません（#7190）。共有の <MessageText text={...} /> で描いてください: " +
          JSON.stringify(copy)
      );
    },
    { auto: true },
  ];
  return (base as Extendable).extend({ sentenceWrapCheck }) as T;
}
