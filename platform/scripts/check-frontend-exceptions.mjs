// D-6852。消した違反の再登録や、行内の新しい除外を検出する。行番号だけの変化は無視する。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

export function additions(previous, current) {
  const remaining = new Map();
  for (const item of previous) remaining.set(item, (remaining.get(item) ?? 0) + 1);
  return current.filter((item) => {
    const count = remaining.get(item) ?? 0;
    if (count === 0) return true;
    remaining.set(item, count - 1);
    return false;
  });
}

export function exceptions(path, input) {
  if (path === "platform/scripts/frontend-debt.json") {
    return JSON.parse(input).map(({ path, rule, hash }) => JSON.stringify([path, rule, hash]));
  }
  const directive = /(?:eslint|stylelint|oxlint)-disable\b|@ts-(?:ignore|nocheck)\b/;
  return input.split(/\r?\n/).filter((line) => directive.test(line)).map((line) => JSON.stringify([path, line.trim()]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const base = process.argv[2];
  assert.match(base, /^[a-f0-9]{40}$/);
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const changed = git("diff", "--no-renames", "--name-only", "--diff-filter=AMT", "-z", base, "HEAD").split("\0");
  const tracked = new Set(git("ls-tree", "-r", "--name-only", "-z", base).split("\0"));
  const register = "platform/scripts/approved-exceptions.json";
  const entries = (ref) => JSON.parse(git("show", ref + ":" + register)).map((entry) => JSON.stringify(entry));
  const approvals = additions(tracked.has(register) ? entries(base) : [], entries("HEAD")).map((record) => JSON.parse(record));
  const missing = [];
  for (const file of changed) {
    if (file !== "platform/scripts/frontend-debt.json" &&
      !/^(?:(?:agent|nl2sql|rag)\/frontend|platform\/packages\/(?:ui|system-settings))\/.*\.(?:[cm]?[jt]sx?|css)$/.test(file)) continue;
    const previous = tracked.has(file) ? exceptions(file, git("show", base + ":" + file)) : [];
    const current = exceptions(file, git("show", "HEAD:" + file));
    for (const item of additions(previous, current)) {
      const hash = createHash("sha256").update(item).digest("hex");
      const found = approvals.findIndex((entry) => entry.hash === hash && entry.file === file && entry.issue && entry.reason?.trim());
      if (found === -1) missing.push(file + " " + hash);
      else approvals.splice(found, 1);
    }
  }
  assert.equal(missing.length, 0, "追加した除外の確認記録がありません: " + missing.join("\n"));
}
