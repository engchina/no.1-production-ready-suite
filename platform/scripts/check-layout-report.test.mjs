// D-6852。画面が一つでも抜けた場合に緑にならないことを確かめる。
import test from "node:test";
import assert from "node:assert/strict";
import { checkLayoutReport, checkLayoutShards, layoutShard } from "./check-layout-report.mjs";

function example() {
  const paths = Array.from({ length: 29 }, (_, i) => "/example-" + i);
  const titles = [
    "SCREENS はサイドナビの全項目と同じ",
    ...paths.map((path) => path + " の主操作は通知の置き場所と重ならない"),
    ...["chat", "navigation", "list", "form", "dialog"].flatMap((s) => [s + " dark", s + " light"]),
  ];
  const specs = titles.map((title) => ({
    title, tests: ["desktop", "mobile-375"].map((projectName) => ({
      annotations: title === titles[0] ? [{ type: "layout-paths", description: JSON.stringify(paths) }] : [],
      projectName, expectedStatus: "passed", results: [{ status: "passed" }],
    })),
  }));
  return { errors: [], suites: [{ specs }] };
}

test("両方の画面幅と全画像を検査", () => checkLayoutReport("agent", example()));
for (const [name, change] of [
  ["メニュー不足", (s) => s.splice(1, 1)],
  ["同じ件数での別画面への置き換え", (s) => { s[1].title = s[1].title.replace("/example-0", "/other"); }],
  ["画面一覧の欠落", (s) => { s[0].tests[0].annotations = []; }],
  ["画像不足", (s) => s.pop()],
  ["片方の幅だけ", (s) => s.forEach((spec) => spec.tests.pop())],
  ["重複", (s) => s.push(s[0])],
  ["skip", (s) => { s[1].tests[0].results[0].status = "skipped"; }],
  ["失敗後の再試行", (s) => s[2].tests[1].results.unshift({ status: "failed" })],
]) {
  test(name + "を拒否", () => {
    const report = example();
    change(report.suites[0].specs);
    assert.throws(() => checkLayoutReport("agent", report));
  });
}

test("夜間は検査対象だけを集約し、欠落・重複・再試行を拒否", () => {
  const { specs } = example().suites[0];
  const first = layoutShard({ errors: [], suites: [
    { title: "配置の網羅性", specs: specs.slice(0, 30) },
    { title: "対象外", specs },
  ] }, 1, 2);
  const second = layoutShard({ errors: [], suites: [{ title: "画像確認", specs: specs.slice(30) }] }, 2, 2);
  checkLayoutShards("agent", [second, first]);
  assert.throws(() => checkLayoutShards("agent", [first]));
  assert.throws(() => checkLayoutShards("agent", [first, { ...second, shard: 1 }]));
  assert.throws(() => checkLayoutShards("agent", [first, { ...second, specs: [] }]));
  second.specs[0].tests[0].results.unshift({ status: "failed" });
  assert.throws(() => checkLayoutShards("agent", [first, second]));
});

import { checkVisualApprovals } from "./check-visual-approvals.mjs";

test("画像の変更・削除・追加・承認の重複を検知", () => {
  const record = { issue: 6852, date: "2026-12-17", scope: "例", files: { sample: "abc" } };
  const files = new Map([["sample", "abc"]]);
  checkVisualApprovals([record], files);
  assert.throws(() => checkVisualApprovals([record], new Map([["sample", "xyz"]])));
  assert.throws(() => checkVisualApprovals([record], new Map()));
  assert.throws(() => checkVisualApprovals([], files));
  assert.throws(() => checkVisualApprovals([record, record], files));
});

import { additions, exceptions } from "./check-frontend-exceptions.mjs";
test("既存違反は移動と削除を許可し、重複や別の違反への入れ替えを検知", () => {
  assert.deepEqual(additions(["a", "b"], ["b"]), []);
  assert.deepEqual(additions(["a", "b"], ["b", "b", "c"]), ["b", "c"]);
  const source = "// eslint-disable-next-line test\n/* stylelint-disable */\n// @ts-ignore";
  assert.equal(exceptions("sample.ts", source).length, 3);
  assert.deepEqual(exceptions("sample.ts", source), exceptions("sample.ts", "\n" + source));
});
