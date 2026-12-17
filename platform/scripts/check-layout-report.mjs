// D-6852。部分実行や skip を成功として扱わない。全メニューの順序は SCREENS のテストが確認する。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const scopes = {
  rag: { minimum: 41, graphs: ["wiki", "graph"], mobile: "mobile" },
  nl2sql: { minimum: 40, graphs: ["ontology", "er"], mobile: "mobile-375" },
  agent: { minimum: 29, graphs: [], mobile: "mobile-375" },
};

export function checkLayoutReport(product, report) {
  const scope = scopes[product];
  assert.ok(scope, "対象製品が不明です");
  assert.deepEqual(report.errors, []);
  const projects = new Map(["desktop", scope.mobile].map((project) => [project, new Set()]));
  function visit(suite) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        const names = projects.get(test.projectName);
        assert.ok(names, test.projectName);
        assert.equal(test.expectedStatus, "passed", spec.title);
        assert.deepEqual(test.results.map((result) => result.status), ["passed"], spec.title);
        assert.ok(!names.has(spec.title), spec.title);
        names.add(spec.title);
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  visit(report);
  for (const [project, names] of projects) {
    assert.ok(names.has("SCREENS はサイドナビの全項目と同じ"), project);
    const paths = [...names].filter((title) => title.endsWith("の主操作は通知の置き場所と重ならない"));
    assert.ok(paths.length >= scope.minimum, project + " の配置検査が不足しています");
    for (const state of ["navigation", "chat", "list", "form", "dialog", ...scope.graphs]) {
      for (const theme of ["light", "dark"]) {
        assert.ok(names.has(state + " " + theme), [project, state, theme].join(" "));
      }
    }
  }
  assert.deepEqual(projects.get("desktop"), projects.get(scope.mobile));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  checkLayoutReport(process.argv[2], JSON.parse(readFileSync(process.argv[3], "utf8")));
}
