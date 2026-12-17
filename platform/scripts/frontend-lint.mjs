// 全件と pre-commit は同じ規則、同じ既存違反の照合を使う。
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const baseline = JSON.parse(readFileSync(new URL("./frontend-debt.json", import.meta.url)));
const cwd = process.cwd();
const paths = process.argv.slice(2);
const full = paths.length === 0;
const require = createRequire(resolve(cwd, "package.json"));
const { ESLint } = require("eslint");
const eslint = new ESLint({ cwd });
const scope = relative(root, cwd);
const files = full ? [scope.startsWith("platform/") ? "src" : "."] : paths;
const results = await eslint.lintFiles(files);
if (!results.length) throw new Error("検査対象が見つかりません");
const seen = new Set();
const failures = [];
for (const result of results) {
  const path = relative(root, result.filePath);
  seen.add(path);
  const lines = result.source?.split(/\r?\n/);
  for (const issue of result.messages) {
    const { ruleId, severity, message, line, column } = issue;
    const source = lines?.slice(line - 1, issue.endLine ?? line).join("\n").trim();
    const hash = createHash("sha256").update(JSON.stringify([severity, message, source])).digest("hex");
    const index = baseline.findIndex((item) => item.path === path && item.rule === ruleId && item.hash === hash);
    if (index >= 0 && ruleId && !issue.fatal) baseline.splice(index, 1);
    else failures.push(`${path}:${line}:${column} ${ruleId ?? "eslint"} ${message}`);
  }
}
// 解消済みの記録を残すと再発を見逃す。ファイルを削除した場合も全件で検出する。
for (const item of baseline) {
  if (seen.has(item.path) || (full && item.path.startsWith(scope + "/"))) {
    failures.push(`${item.path}: ${item.rule} の解消済みの記録を frontend-debt.json から削除してください (${item.hash})`);
  }
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
}
