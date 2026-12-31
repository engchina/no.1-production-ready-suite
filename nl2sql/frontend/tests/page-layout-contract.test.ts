import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { SQL_SCREENS_ROOT } from "./shared-sources";

// NL2SQL は全画面が画面幅いっぱい（共有の PageHeader / PageBody が常に全幅。#566・#7507）。例外を作らない。
// カード内の中身も幅を止めず、フォームは grid の段組み、検索欄は toolbar の配分で広い画面を埋める（#575）。
const root = new URL("../src/", import.meta.url).pathname;
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".tsx") ? [join(dir, entry.name)] : [],
  );
}

test("メモリモードの警告バナーも全幅で、直下の PageHeader と左端をそろえる", () => {
  const gate = readFileSync(new URL("../src/components/system/DatabaseGate.tsx", import.meta.url), "utf8");
  // ページの末尾ではないので、md 以上で通知の表示中に空ける通知の領域の高さ（#5388）も空けない。
  assert.match(gate, /<PageBody className="pb-0 md:pb-0">/u);
});

test("カード内の中身に最大幅を付けず、100% を使う（#575）", () => {
  // 広い画面ではコンテナを止めず、フォームや toolbar を grid の段組みで埋める。
  // 例外（ダイアログ・ポップオーバー本体、長文の max-w-prose、バッジ等の truncate）は対象の文字列に当たらない。
  const forbidden = [/READABLE_FORM_WIDTH/u, /form-layout/u, /max-w-\[var\(--content-max-width\)\]/u, /max-w-\[22rem\]/u, /max-w-\[34rem\]/u, /sm:max-w-md/u, /xl:max-w-3xl/u];
  const violations: string[] = [];
  for (const file of [...files(root), ...files(SQL_SCREENS_ROOT.pathname), ...readdirSync(join(root, "lib")).map((name) => join(root, "lib", name))]) {
    const source = readFileSync(file, "utf8");
    for (const pattern of forbidden) if (pattern.test(source)) violations.push(`${relative(root, file)}: ${pattern}`);
  }
  assert.deepEqual(violations, []);
});
