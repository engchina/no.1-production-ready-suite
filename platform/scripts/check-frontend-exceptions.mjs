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

const lintConfig = /(?:^|\/)(?:(?:eslint|stylelint)\.config\.[cm]?[jt]s|(?:adherence)?\.oxlintrc\.json)$|^platform\/docs\/design-system\/eslint\.mjs$/;

// CI の依存インストール前に実行するため、変更された設定を import しない。
// 静的な設定の入れ子をたどる。files が rules の後にあっても、同じ設定内の無効化にだけ結び付ける。
function configExceptions(input, record) {
  const scopes = [{}];
  const disabled = [];
  const exclusions = [];
  const tokens = input.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\w@/.-]+|[^\s]/g)
    ?.filter((token) => !token.startsWith("//") && !token.startsWith("/*")) ?? [];
  for (const [index, token] of tokens.entries()) {
    if (token === "{") scopes.push({});
    if (token === "}" && scopes.length > 1) scopes.pop();
    const global = token === "globalIgnores" && tokens[index + 1] === "(";
    if (!global && tokens[index + 1] !== ":") continue;
    const key = token.replace(/^["']|["']$/g, "");
    const start = index + 2;
    const scope = scopes.at(-1);
    if (!global && !["name", "ignores"].includes(key)) scope.local = true;
    if (global || ["files", "ignores", "ignorePatterns", "excludedFiles", "ignoreFiles"].includes(key)) {
      // files の AND 条件は配列が入れ子になる。glob 内の角括弧は文字列の一部。
      let end = start;
      if (tokens[start] === "[") {
        let depth = 1;
        while (depth && ++end < tokens.length) {
          if (tokens[end] === "[") depth++;
          if (tokens[end] === "]") depth--;
        }
      }
      const values = tokens.slice(start, end + 1);
      if (key === "files") scope.files = values;
      else exclusions.push({ key, values, scope });
      continue;
    }
    const value = tokens[tokens[start] === "[" ? start + 1 : start];
    if (['"off"', "'off'", "0", "null"].includes(value)) disabled.push({ key, scopes: [...scopes] });
  }
  for (const { key, values, scope } of exclusions) {
    const patterns = values.filter((v) => !["[", "]", ","].includes(v));
    // 否定パターンの削除や順番の変更でも除外が広がるため、順序ごと比較する。
    const ordered = patterns.some((v) => /^["']!/.test(v));
    for (const pattern of ordered ? [patterns] : patterns) {
      record(key, scope.files ?? [], Boolean(scope.local), pattern);
    }
  }
  for (const entry of disabled) record(entry.key, entry.scopes.flatMap((scope) => scope.files ?? []));
}

export function exceptions(path, input) {
  if (path === "platform/scripts/frontend-debt.json") {
    return JSON.parse(input).map(({ path, rule, hash }) => JSON.stringify([path, rule, hash]));
  }
  const result = [];
  const record = (...parts) => result.push(JSON.stringify([path, ...parts]));
  const lines = input.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const directive = line.match(/(?:eslint|stylelint|oxlint)-disable(?:-next-line|-line)?\b|@ts-(?:ignore|nocheck|expect-error)\b/);
    if (!directive) continue;
    // 次行だけを除外する指示の付け替えは、同じファイル内でも別の承認が必要。
    if (/next-line|@ts-(?:ignore|expect-error)/.test(directive[0])) record(line.trim(), lines[index + 1]?.trim());
    else record(line.trim());
  }
  // 複数行のルール上書きもコメント単位で記録する。
  for (const [comment] of input.matchAll(/\/\*\s*eslint\s+[\s\S]*?\*\//g)) record(comment);
  if (lintConfig.test(path)) configExceptions(input, record);
  return result;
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
    if (file !== "platform/scripts/frontend-debt.json" && !lintConfig.test(file) &&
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
