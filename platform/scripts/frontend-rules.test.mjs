// D-6852 共通規則の適用範囲と検出・許容の例。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import stylelint from "stylelint";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cwd = resolve(root, "platform");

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
