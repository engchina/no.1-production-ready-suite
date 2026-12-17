// 会話の確認は人が行う。ここでは承認記録の対象と実ファイルの一致だけを確かめる。
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../", import.meta.url));
export function checkVisualApprovals(records, files) {
  const pending = new Map(files);
  for (const { issue, date, scope, files: entries } of records) {
    assert.ok(Number.isSafeInteger(issue) && issue > 0 && scope?.trim() && /^\d{4}-\d{2}-\d{2}$/.test(date));
    assert.ok(Object.keys(entries).length);
    for (const [file, hash] of Object.entries(entries)) {
      assert.ok(pending.has(file), "基準画像がありません。または記録が重複しています: " + file);
      assert.equal(pending.get(file), hash, "承認時と基準画像が異なります: " + file);
      pending.delete(file);
    }
  }
  assert.equal(pending.size, 0, "確認の記録がない基準画像: " + [...pending.keys()].join("\n"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = new Map();
  for (const dir of ["rag/frontend/e2e", "agent/frontend/e2e", "nl2sql/frontend/tests/e2e"]) {
    for (const name of readdirSync(resolve(root, dir), { recursive: true })) {
      if (!name.includes(".spec.ts-snapshots/") || !name.endsWith(".png")) continue;
      const path = dir + "/" + name;
      const file = resolve(root, path);
      assert.ok(lstatSync(file).isFile(), path);
      files.set(path, createHash("sha256").update(readFileSync(file)).digest("hex"));
    }
  }
  checkVisualApprovals(JSON.parse(readFileSync(new URL("./approved-visuals.json", import.meta.url), "utf8")), files);
}
