// D-6852 共通規則の適用範囲と検出・許容の例。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import stylelint from "stylelint";
import { additions, exceptions } from "./check-frontend-exceptions.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cwd = resolve(root, "platform");

test("製品の直下の設定とサブディレクトリもコミット時に検査する", () => {
  const hooks = readFileSync(resolve(root, ".pre-commit-config.yaml"), "utf8");
  const pattern = new RegExp(hooks.match(/- id: frontend-lint\n(?:[^\n]+\n)*? +files: (.+)/)[1]);
  test("除外の適用範囲・否定パターン・入れ子の条件を照合する", () => {
  const read = (input) => exceptions("agent/frontend/eslint.config.js", input);
  const local = '{ ignores: ["**/*.js"], files: ["test/**"] }';
  const global = '{ ignores: ["**/*.js"] }';
  assert.equal(additions(read(local), read(global)).length, 1);
  const keep = 'globalIgnores(["src/**/*", "!src/index.js"])';
  assert.equal(additions(read(keep), read('globalIgnores(["src/**/*"])')).length, 1);
  assert.equal(additions(read(keep), read('globalIgnores(["!src/index.js", "src/**/*"])')).length, 1);
  const rule = '{ files: [["src/**", "**/*.ts"]], rules: { example: "off" } }';
  assert.equal(additions(read(rule), read(rule.replace("]]", '], "lib/**"]'))).length, 1);
});

for (const product of ["rag", "agent", "nl2sql"]) {
    for (const file of ["vite.config.ts", "eslint.config.mjs", "lint/plugin.mjs", "src/a.css"]) {
      assert.match(product + "/frontend/" + file, pattern);
    }
  }
  assert.match("platform/packages/ui/src/Button.tsx", pattern);
  assert.doesNotMatch("rag/backend/server.ts", pattern);
});

test("行内のルール上書きと除外の移動を検知し、行番号の変更は許す", () => {
  const path = "rag/frontend/src/example.ts";
  const directive = "// eslint-disable-next-line no-debugger\n";
  const expectedError = "// @ts-expect-error 型の互換性を確認\n";
  const ignored = exceptions(path, expectedError + "const value: number = false;");
  assert.equal(ignored.length, 1);
  assert.equal(additions(ignored, exceptions(path, expectedError + "const value: number = null;")).length, 1);
  const original = exceptions(path, directive + "debugger;");
  assert.deepEqual(exceptions(path, "\n" + directive + "debugger;"), original);
  assert.equal(additions(original, exceptions(path, directive + "if (ready) debugger;")).length, 1);
  for (const comment of ['/* eslint no-debugger: "off" */', "/* eslint\n no-debugger: 0\n*/"]) {
    assert.equal(exceptions(path, comment + "\ndebugger;").length, 1);
  }
});

test("無効化した規則の適用先の変更だけを検出する", () => {
  const read = (config) => exceptions("rag/frontend/eslint.config.mjs", config);
  const rules = 'rules: { "no-debugger": "off" }';
  const before = read('[{ files: ["test/**"], ' + rules + ' }]');
  for (const config of [
    '[{ files: ["src/**"], ' + rules + ' }]',
    '[{ ' + rules + ', files: ["test/**", "src/**/*.{ts,tsx}"] }]',
    '[{ ' + rules + ' }]',
  ]) assert.equal(additions(before, read(config)).length, 1);
  const after = read('[{ files: ["src/**"], rules: { "no-debugger": "error" } }, { ' + rules + ', files: ["test/**"] }]');
  assert.deepEqual(after, before);
});

test("設定の無効化と除外パターンの追加を検知する", () => {
  for (const [path, value] of [
    ["rag/frontend/eslint.config.mjs", '{ "no-debugger": "off" }'],
    ["platform/docs/design-system/eslint.mjs", '{ "no-eval": [0] }'],
    ["platform/stylelint.config.mjs", '{ "color-no-hex": null }'],
    ["platform/stylelint.config.mjs", '{ ignoreFiles: ["**/*.{css,scss}"] }'],
    ["platform/stylelint.config.mjs", '{ ignoreFiles: "src/**" }'],
    ["agent/frontend/eslint.config.js", 'globalIgnores(["src/[ab]/**"])'],
    ["nl2sql/frontend/.oxlintrc.json", '{ "ignorePatterns": ["src/**"] }'],
  ]) assert.equal(exceptions(path, value).length, 1, path);
  const read = (list) => exceptions("agent/frontend/eslint.config.js", "{ ignores: " + JSON.stringify(list) + " }");
  assert.equal(additions(read(["dist"]), read(["dist", "src"])).length, 1);
  assert.deepEqual(additions(read(["dist", "src"]), read(["dist"])), []);
});

for (const product of ["rag", "agent", "nl2sql"]) {
  test(`${product} CSS の共通変数は参照だけ許す`, async () => {
    const lint = async (code) => {
      const result = await stylelint.lint({
        cwd, code, codeFilename: resolve(root, product, "frontend/src/example.css"),
        configFile: resolve(cwd, "stylelint.config.mjs"),
      });
      return result.results[0].warnings.map((warning) => warning.rule);
    };
    assert.deepEqual(await lint(".x { color: var(--color-fg); font-size: var(--font-size-sm); }"), []);
    assert.deepEqual(await lint(".x { font: var(--text-body); }"), []);
    for (const [code, rule] of [
      [".x { font: 11px sans-serif; }", "declaration-property-value-allowed-list"],
      [".panel button:hover { border: 3px dashed; }", "selector-disallowed-list"],
      [".x { --button-height-md: 10px; }", "property-disallowed-list"],
      [".x { color: #fff; }", "color-no-hex"],
      [".x { color: rgb(1 2 3); }", "function-disallowed-list"],
      [".x { --color-fg: red; }", "property-disallowed-list"],
      [".dark .x { opacity: 1; }", "selector-disallowed-list"],
      [".x { border-radius: var(--radius-sm) 123px; }", "declaration-property-value-allowed-list"],
      [".x { border-radius: var(--radius-sm, 123px); }", "declaration-property-value-allowed-list"],
      [".x { font-size: 18px; }", "declaration-property-value-allowed-list"],
      [".x { margin: 0 !important; }", "declaration-no-important"],
    ]) assert.ok((await lint(code)).includes(rule), code);
  });
}

// 各 job がインストールした製品（または共有パッケージ）を指定して実際の設定を読む。
for (const scope of process.argv.slice(2)) {
  test(`${scope} の規則と適用範囲`, async () => {
    const dir = resolve(root, scope);
    const { ESLint } = createRequire(resolve(dir, "package.json"))("eslint");
    const checker = new ESLint({ cwd: dir });
    const lint = async (code) => {
      const [file] = await checker.lintText(code, { filePath: resolve(dir, "src/QualityExample.tsx") });
      assert.equal(file.fatalErrorCount, 0, JSON.stringify(file.messages));
      return file.messages;
    };
    assert.deepEqual(await lint('export const View = () => <div className="text-fg" />;'), []);
    assert.ok((await lint('export const View = () => <div style={{ color: "#abcdef" }} />;'))
      .some((m) => ["no-restricted-syntax", "design-system/ui-tokens"].includes(m.ruleId)));
    for (const [expression, id] of [
      ["eval(n)", "no-eval"], ["n > 4 && n < 3", "ranges/empty-range"],
      ["Math.min(0, Math.max(n, 10))", "ranges/inverted-clamp"],
    ]) {
      assert.ok((await lint(`export const f = (n: number) => ${expression};`)).some((m) => m.ruleId === id), id);
    }
    assert.deepEqual(await lint("export const f = (n: number) => n >= 3 && n <= 3 && Math.min(5, Math.max(0, n));"), []);
    if (scope !== "platform/packages/ui") {
      assert.deepEqual(await lint('export const View = () => <Button variant="secondary" size="sm" className="w-full text-left" />;'), []);
      for (const props of ['iconOnly aria-label="更新"', 'iconOnly={false}', 'iconOnly aria-label={label}', 'iconOnly {...props}']) {
        assert.deepEqual(await lint(`export const View = () => <Button ${props} />;`), []);
      }
      for (const props of [
        'iconOnly', 'iconOnly={true} aria-label="  "', 'iconOnly aria-label={null}', 'iconOnly aria-label={undefined}',
        'className="border-4 border-dashed"', 'className="bg-red-500"', 'className="text-danger-fg"',
        'className={cn("gap-2", selected && "hover:bg-danger-emphasis")}', 'className="rounded-none"',
        'style={{ borderStyle: "dashed" }}', 'style={{ color: "red" }}',
      ]) {
        assert.ok((await lint(`export const View = () => <Button ${props} />;`)).some((m) => m.ruleId === "buttons/appearance"), props);
      }
      assert.ok((await lint('import { Button as Action } from "@production-ready/ui"; export const View = () => <Action className="border-2" />;'))
        .some((m) => m.ruleId === "buttons/appearance"));
    }
    const table = await lint("export const View = () => <table />;");
    assert.equal(table.length > 0, scope !== "platform/packages/ui");
  });
}

test("共有 UI の暗いテーマで手書きの色と寸法の上書きを検出する", async () => {
  const check = async (code) => {
    const report = await stylelint.lint({
      cwd, code, codeFilename: resolve(cwd, "packages/ui/src/styles/example.css"),
      configFile: resolve(cwd, "stylelint.config.mjs"),
    });
    return report.results[0].warnings.map((warning) => warning.rule);
  };
  assert.deepEqual(await check(":root.dark { color-scheme: dark; --sidebar-fg: var(--neutral-65); }"), []);
  assert.deepEqual(await check(".dark-panel { padding: 1rem; }"), []);
  for (const code of [
    '@media (prefers-color-scheme: dark) { [data-theme="auto"] { --sidebar-fg: #fff; } }',
    ":root.dark { --sidebar-fg: var(--neutral-65, red); }",
    '.dark { @media (width > 1px) { .label { color: #fff; } } }',
    '[data-theme="dark"] .panel { margin: 1px; }',
    ".x:is(.dark,.y) { background: rgb(1 2 3); }",
  ]) assert.ok((await check(code)).includes("suite/dark-theme-declaration"), code);
});
