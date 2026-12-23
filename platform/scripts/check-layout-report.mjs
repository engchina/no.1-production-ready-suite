// D-6852。PR と夜間で同じ画面一覧を照合し、部分実行・再試行・skip を成功として扱わない。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const scopes = {
  rag: { minimum: 42, graphs: ["wiki", "graph"], mobile: "mobile" },
  nl2sql: { minimum: 40, graphs: ["ontology", "er"], mobile: "mobile-375" },
  agent: { minimum: 29, graphs: [], mobile: "mobile-375" },
};
const inventory = "SCREENS はサイドナビの全項目と同じ";
const suffix = " の主操作は通知の置き場所と重ならない";

function* specs(suite) {
  yield* suite.specs ?? [];
  for (const child of suite.suites ?? []) yield* specs(child);
}

export function checkLayoutReport(product, report) {
  const scope = scopes[product];
  assert.ok(scope, "対象製品が不明です");
  assert.deepEqual(report.errors, []);
  const projects = new Map(["desktop", scope.mobile].map((project) => [project, new Map()]));
  for (const spec of specs(report)) {
    for (const test of spec.tests) {
      const tests = projects.get(test.projectName);
      assert.ok(tests, test.projectName);
      assert.equal(test.expectedStatus, "passed", spec.title);
      assert.deepEqual(test.results.map((result) => result.status), ["passed"], spec.title);
      assert.ok(!tests.has(spec.title), spec.title);
      tests.set(spec.title, test);
    }
  }
  for (const [project, tests] of projects) {
    const annotations = tests.get(inventory)?.annotations?.filter(({ type }) => type === "layout-paths");
    assert.equal(annotations?.length, 1, project + " の画面一覧が不正です");
    const paths = JSON.parse(annotations[0].description);
    assert.ok(Array.isArray(paths) && paths.length >= scope.minimum, project + " の画面一覧が不足しています");
    assert.ok(paths.every((path) => typeof path === "string" && path.startsWith("/")));
    assert.equal(new Set(paths).size, paths.length, project + " の画面一覧に重複があります");
    const expected = new Set([inventory, ...paths.map((path) => path + suffix)]);
    for (const state of ["navigation", "chat", "list", "form", "dialog", ...scope.graphs]) {
      for (const theme of ["light", "dark"]) expected.add(state + " " + theme);
    }
    assert.deepEqual(new Set(tests.keys()), expected, project + " の配置・画像検査が画面一覧と一致しません");
  }
  assert.deepEqual(new Set(projects.get("desktop").keys()), new Set(projects.get(scope.mobile).keys()));
}

// 夜間の全件から配置と画像の結果だけを取り出す。ログ・添付ファイルは集約しない。
export function layoutShard(report, shard, total) {
  assert.deepEqual(report.errors, []);
  const selected = [];
  function collect(suite) {
    if (["配置の網羅性", "画像確認", "図の画像比較"].includes(suite.title)) {
      for (const { title, tests } of specs(suite)) {
        selected.push({
          title,
          tests: tests.map(({ projectName, expectedStatus, results, annotations }) => ({
            projectName, expectedStatus,
            results: results.map(({ status }) => ({ status })),
            annotations: annotations.filter(({ type }) => type === "layout-paths"),
          })),
        });
      }
      return;
    }
    for (const child of suite.suites ?? []) collect(child);
  }
  collect(report);
  return { shard, total, specs: selected };
}

export function checkLayoutShards(product, shards) {
  assert.ok(shards.length > 0);
  const ids = new Set();
  for (const { shard, total } of shards) {
    assert.equal(total, shards.length, product + " の分割結果が不足しています");
    assert.ok(Number.isInteger(shard) && shard > 0 && shard <= total && !ids.has(shard), "分割番号が不正です");
    ids.add(shard);
  }
  checkLayoutReport(product, { errors: [], suites: shards });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, ...args] = process.argv.slice(2);
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  if (mode === "--extract") {
    console.log(JSON.stringify(layoutShard(read(args[0]), Number(args[1]), Number(args[2]))));
  } else if (mode === "--merge") {
    checkLayoutShards(args[0], args.slice(1).map(read));
  } else {
    checkLayoutReport(mode, read(args[0]));
  }
}
