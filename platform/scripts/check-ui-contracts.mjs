// 規約の追加・変更時は担当者が検査方法を明示し、未対応を自動化済みに数えない。
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(resolve(root, path), "utf8");
export function checkContracts(records, source, load = read) {
  const lines = [...source.matchAll(/^[ \t]*[-*] \[[ xX]\] (.+)$/gm)].map((match) => match[1]);
  assert.ok(lines.length > 0);
  assert.deepEqual(records.map((r) => r.requirement).sort(), lines.sort(), "設計規約と対応表が一致しません");
  assert.equal(new Set(records.map((r) => r.id)).size, records.length);
  const count = { automated: 0, partial: 0, manual: 0 };
  for (const { id, status, checks, review } of records) {
    assert.match(id, /^UI-\d{3}$/);
    assert.ok(Object.hasOwn(count, status));
    if (status !== "automated") {
      assert.ok(typeof review === "string" && review.trim(), id + " の手動確認範囲がありません");
    }
    count[status]++;
    assert.equal(checks.length === 0, status === "manual", id);
    for (const [file, marker] of checks) {
      assert.match(file, /^platform\/(?:(?:scripts|packages|docs)\/|stylelint\.config\.mjs$)/);
      assert.ok(!file.split("/").includes(".."));
      assert.ok(marker && load(file).includes(marker), id + " の検査が見つかりません: " + file);
    }
  }
  return count;
}

// 同数の別規約で置き換えても既存の検査が消えれば失敗にする。
export function retainChecks(before, after) {
  const priority = ["manual", "partial", "automated"];
  const next = new Map(after.map((item) => [item.id, item]));
  for (const item of before) {
    const current = next.get(item.id);
    assert.ok(current, item.id + " が削除されました");
    assert.equal(current.requirement, item.requirement, item.id + " の規約と検査の対応が変わりました");
    assert.ok(priority.indexOf(current.status) >= priority.indexOf(item.status), item.id + " の検査範囲が減っています");
    for (const [file, marker] of item.checks) {
      assert.ok(current.checks.some(([path, name]) => path === file && name === marker), item.id + " の検査が外れました");
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file = "platform/docs/design-system/ui-checklist.json";
  const records = JSON.parse(read(file));
  const base = process.env.BASE_SHA;
  if (base) {
    assert.match(base, /^[a-f0-9]{40}$/);
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    if (git("ls-tree", "--name-only", base, "--", file).trim()) {
      retainChecks(JSON.parse(git("show", base + ":" + file)), records);
    }
  }
  const sources = ["platform/docs/design-system", "platform/docs/ux-contracts"].flatMap((dir) =>
    readdirSync(resolve(root, dir), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".md"))
      .map((name) => read(dir + "/" + name))
  );
  console.log(checkContracts(records, sources.join("\n")));
  for (const contract of ["page-contract", "accessibility-contract"]) {
    assert.ok(read("platform/packages/ui/e2e/" + contract + ".ts").includes("await page.evaluate(inspectThemeParity, undefined)"), contract);
  }
  const notifications = read("nl2sql/frontend/tests/e2e/toast-pause.spec.ts");
  for (const call of [
    "expect(source).toBeFocused()", "expect(icons.size).toBe(4)", 'region.getByRole(label === "エラー通知" ? "alert" : "status")',
    'expect(close).toHaveCSS("cursor", "pointer")', "el.getAnimations()", ".getComputedTiming().duration) > 1).length)).toBe(0)", "expect(box?.width).toBeGreaterThanOrEqual(44)",
    "expect(box?.height).toBeGreaterThanOrEqual(44)",
  ]) assert.ok(notifications.includes(call), "通知の検査がありません " + call);
  const loading = read("nl2sql/frontend/tests/e2e/button-loading-focus.spec.ts");
  for (const call of [
    "const idle = await save.evaluate(loadingButtonBox, false)",
    "expect(await save.evaluate(loadingButtonBox, true)).toEqual(idle)",
    "expect(await save.evaluate(loadingButtonBox, false)).toEqual(idle)",
    'await page.keyboard.press("Space")', 'await save.click({ force: true })',
    'await page.getByLabel("名前").press("Enter")', 'await expect(submits).toHaveText("1")',
  ]) assert.ok(loading.includes(call), "処理中のボタンの検査がありません " + call);
  for (const dir of ["agent/frontend/e2e", "rag/frontend/e2e", "nl2sql/frontend/tests/e2e"]) {
    const spec = read(dir + "/a11y.nightly.spec.ts");
    assert.ok(spec.includes("expect(await page.evaluate(inspectInteraction, name)).toEqual([])"), dir);
    const product = { agent: "Agent", rag: "RAG", nl2sql: "NL2SQL" }[dir.split("/")[0]];
    assert.ok(spec.includes(`await checkPageContract(page, name, "${product}", isMobile)`), dir);
    for (const call of ["checkFieldLayout(page)", "checkAccountTabs(page)", 'checkMedia(page, name, theme, "")',
      "checkMedia(page, name, theme, menu)", "page.evaluate(menuSurface)"]) {
      assert.ok(spec.includes("await " + call), dir + " の検査がありません " + call);
    }
    assert.ok(spec.includes("await checkKeyboard(page, name)"), dir);
    assert.ok(spec.includes('await expect(page.getByRole("alertdialog")).toHaveCount(0)'), dir);
    assert.ok(spec.includes('expect.poll(() => page.evaluate(inspectButtonContract, name === "dialog")).toEqual([])'), dir);
  }
}
