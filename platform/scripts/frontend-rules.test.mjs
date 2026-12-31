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
    // 任意のバリアント、末尾の重要指定、テンプレート内の静的部分も含める。
    for (const token of ["text-lg", "rounded", "font-bold", "outline-none", "p-[7px]",
      "[&>span]:text-lg!", "dark:[&>span]:-mt-[3px]", "md:hover:!font-bold"]) {
      for (const value of [JSON.stringify(token), "{`flex " + token + "`}" ]) {
        const result = await lint(`export const View = () => <div className=${value} />;`);
        assert.ok(result.some((m) => ["no-restricted-syntax", "design-system/ui-tokens"].includes(m.ruleId)), token);
      }
    }
    assert.deepEqual(await lint('export const View = () => <div className="text-base font-semibold rounded-lg [&>span]:p-action" />;'), []);
    // 間隔と余白は段の名前で書く（D-7515）。共通部品も同じ（対象外のファイルは packages/ui の eslint.config.mjs）。
    if (["platform/packages/ui", "platform/packages/system-settings", "agent/frontend", "nl2sql/frontend", "rag/frontend"].includes(scope)) {
      const spacing = async (token) => (await lint(`export const View = () => <div className={\`flex ${token}\`} />;`)).filter((m) => m.ruleId === "design-system/spacing").length;
      for (const token of ["gap-3", "sm:gap-x-1.5", "space-y-[1rem]", "p-3", "pl-4", "hover:!px-2", "[&>span]:pt-px", "mt-1", "-mb-4", "ml-action", "mt-[3px]", "mbs-4", "pbe-3"]) assert.equal(await spacing(token), 1, token);
      for (const token of ["gap-action", "md:space-y-block", "p-frame", "px-frame py-action", "list-disc pl-5", "p-0", "space-y-0", "mx-auto", "sm:ml-auto", "scroll-mt-24", "my-api-keys"]) assert.equal(await spacing(token), 0, token);
    }
    for (const [expression, id] of [
      ["eval(n)", "no-eval"], ["n > 4 && n < 3", "ranges/empty-range"],
      ["Math.min(0, Math.max(n, 10))", "ranges/inverted-clamp"],
    ]) {
      assert.ok((await lint(`export const f = (n: number) => ${expression};`)).some((m) => m.ruleId === id), id);
    }
    assert.deepEqual(await lint("export const f = (n: number) => n >= 3 && n <= 3 && Math.min(5, Math.max(0, n));"), []);
    // 案内の枠: 続けて並べない・Card の縁に接しない（#7059）。
    const placement = async (jsx) => (await lint(`export const View = ({ a, b }: { a: boolean; b: boolean }) => ${jsx};`))
      .filter((m) => m.ruleId === "banners/placement").map((m) => m.messageId);
    for (const jsx of ["<div>{a && <Banner />}{b && <Banner />}</div>", "<><Banner />{/* 説明 */}{b ? null : <CombinedBanner />}</>",
      "<div>{a ? <><p /><Banner /></> : null}<ProcessFailureNotice /></div>"]) assert.deepEqual(await placement(jsx), ["stacked"], jsx);
    for (const jsx of ["<Card><Banner /></Card>", '<Card>{a && <Banner className="w-full" />}</Card>', "<Card>{a ? <ApiErrorBanner /> : b}</Card>",
      "<Card>{a && <><p /><Banner /></>}</Card>", '<Card><Banner className="mt-3" /></Card>', '<Card><Banner className="m-0" /></Card>',
      '<Card><Banner className="md:m-3" /></Card>', '<Card className={`p-0 ${b}`}><Banner /></Card>']) {
      assert.deepEqual(await placement(jsx), ["flush"], jsx);
    }
    for (const jsx of ["<div>{a ? <Banner /> : b && <Banner />}</div>", "<div><Banner /><p /><Banner /></div>", "<div><Banner /><OperationErrorBanner /></div>",
      "<div>{a && <><Banner /><p /></>}{b && <Banner />}</div>", '<Card><Banner className="m-3" /></Card>', '<Card><Banner className="mx-3 mt-3" /></Card>',
      '<Card className="grid gap-3 p-5"><Banner /></Card>', "<Card><CardContent><Banner /></CardContent></Card>"]) {
      assert.deepEqual(await placement(jsx), [], jsx);
    }
    // 緑の枠を状態・保存の結果に使わない（#7068）。1 回だけ出す結果の面を実装する共有 UI には適用しない。
    const success = async (jsx) => (await lint(`export const View = ({ a, b }: { a: boolean; b: string }) => ${jsx};`))
      .filter((m) => m.ruleId === "banners/success").length;
    const shared = scope === "platform/packages/ui";
    for (const jsx of ['<Banner severity="success" />', '<Banner severity={"success"} />', '<Banner severity={a ? "success" : "warning"} />',
      '<CombinedBanner items={[a && { id: "x", severity: "success" }]} />', '<CombinedBanner items={[{ id: "x", severity: a ? "info" : "success" }]} />',
      '<CombinedBanner items={[b].map((id) => ({ id, severity: "success" as const }))} />',
      '<CombinedBanner items={[...(a ? [{ id: "x", severity: "success" }] : [])]} />', '<Banner severity={`success`} />']) {
      assert.equal(await success(jsx), shared ? 0 : 1, jsx);
    }
    for (const jsx of ['<Banner severity={b === "success" ? "info" : "warning"} />', '<Banner severity="info" title="success" />',
      '<FormStatus tone="success" />', '<StatusBadge variant="success" />', '<CombinedBanner items={[{ id: "success", severity: "info" }]} />']) {
      assert.equal(await success(jsx), 0, jsx);
    }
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
    if (["nl2sql/frontend", "platform/packages/system-settings"].includes(scope)) {
      // 旧検査の correctness で検出していた構文を、同じソースで比較する。
      for (const [rule, code] of [
        ["correctness/expressions", "export function x(){ return arguments.map(String); }"],
        ["correctness/expressions", "export const x = s => s.charAt(0) === 'ab';"],
        ["correctness/expressions", "export const x = n => 1 < n < 4;"],
        ["correctness/expressions", "export const x = s => s.matchAll(/x/);"],
        ["ranges/inverted-clamp", "export const x = n => Math.max(3, Math.min(2, n));"],
        ["no-constant-binary-expression", "export const x = n => n === [];"],
        ["correctness/expressions", "export const x = s => s.replaceAll(/x/, 'a');"],
        ["ranges/empty-range", "export const x = n => n > 5 && n < 2;"],
        ["correctness/expressions", "export const x = (a,b) => a < b || a === b;"],
        ["correctness/expressions", "export const x = n => n * 0;"],
        ["correctness/expressions", "export function x(){ new Error('bad'); }"],
        ["correctness/expressions", "export const x = n => n.toFixed(101);"],
        ["correctness/expressions", "export function x(a,b){ if(a) return x(a-1,b); }"],
        ["correctness/expressions", "export const x = new Array(5).map(String);"],
        ["unicorn/no-await-in-promise-methods", "export const x = async p => Promise.all([await p]);"],
        ["unicorn/no-empty-file", ""],
        ["unicorn/no-invalid-fetch-options", "export const x = () => fetch('/',{method:'GET',body:'a'});"],
        ["unicorn/no-invalid-remove-event-listener", "export const x = el => el.removeEventListener('a',()=>{});"],
        ["unicorn/no-new-array", "export const x = new Array(3);"],
        ["unicorn/no-single-promise-in-promise-methods", "export const x = p => Promise.all([p]);"],
        ["unicorn/no-thenable", "export const x = {then:1};"],
        ["unicorn/no-unnecessary-await", "export const x = async () => await 1;"],
        ["unicorn/no-useless-fallback-in-spread", "export const x = a => ({...(a||{})});"],
        ["unicorn/no-useless-length-check", "export const x = a => a.length > 0 && a.some(Boolean);"],
        ["unicorn/no-useless-spread", "export const x = [...[1,2]];"],
        ["unicorn/prefer-set-size", "export const x = s => [...new Set(s)].length;"],
        ["unicorn/prefer-string-starts-ends-with", "export const x = s => /^abc/.test(s);"],
      ]) assert.ok((await lint(code)).some((m) => m.ruleId === rule), rule + " " + code);
      for (const code of [
        "export const format = n => n.toFixed(2);",
        "export const match = s => s.matchAll(/ab/g);",
        "export const replace = s => s.replaceAll('a', 'b');",
        "export const xs = Array.from({ length: 4 }, String);",
        "export const first = s => s.charAt(0) === 'a';",
        "export function f(n) { return n > 0 ? f(n - 1) : 1; }",
        "export function fail() { throw new Error('bad'); }",
        "export const inRange = n => 0 < n && n < 3;",
        "export const size = xs => new Set(xs).size;",
      ]) assert.deepEqual(await lint(code), [], code);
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
