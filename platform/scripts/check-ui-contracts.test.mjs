import { test } from "node:test";
import assert from "node:assert/strict";
import { checkContracts, retainChecks } from "./check-ui-contracts.mjs";

const example = { id: "UI-001", status: "partial", review: "業務上の判断", requirement: "操作", checks: [["platform/scripts/example", "inspect"]] };
const source = "- [ ] 操作";
test("規約と実装の対応がある", () => {
  assert.equal(checkContracts([example], source, () => "inspect()").partial, 1);
});
test("抜け・重複・変更・検査先の消失を拒否", () => {
  assert.throws(() => checkContracts([], source));
  assert.throws(() => checkContracts([example, example], source + "\n" + source, () => "inspect"));
  assert.throws(() => checkContracts([example], "- [ ] 変更後", () => "inspect"));
  assert.throws(() => checkContracts([example], source, () => "removed"));
  assert.throws(() => checkContracts([{ ...example, checks: [] }], source));
});

test("同じ件数でも既存の検査を解除・降格できない", () => {
  retainChecks([example], [{ ...example, status: "automated" }]);
  assert.throws(() => retainChecks([example], [{ ...example, id: "UI-002" }]));
  assert.throws(() => retainChecks([example], [{ ...example, status: "manual", checks: [] }]));
  assert.throws(() => retainChecks([example], [{ ...example, checks: [["platform/scripts/example", "other"]] }]));
});

test("規約の総数と検査を保ったまま手動の項目と入れ替えても拒否する", () => {
  const manual = { id: "UI-002", status: "manual", requirement: "配置", checks: [] };
  const swapped = [{ ...example, requirement: manual.requirement }, { ...manual, requirement: example.requirement }];
  assert.throws(() => retainChecks([example, manual], swapped), /UI-001/);
});

test("ボタンの大きさと連結したクラスの上書きを検出し、配置は許す", async () => {
  const { default: plugin } = await import("../docs/design-system/button-contract.mjs");
  const found = [];
  const rule = plugin.rules.appearance.create({ report: ({ data }) => found.push(data.value) });
  rule.JSXOpeningElement({
    name: { name: "Button" },
    attributes: [{
      type: "JSXAttribute", name: { name: "className" },
      value: { type: "JSXExpressionContainer", expression: {
        type: "BinaryExpression", operator: "+", left: { type: "Literal", value: "ml-auto sm:size-10! bg-red-500 " },
        right: { type: "Identifier", name: "suffix" },
      } },
    }],
  });
  assert.deepEqual(found, ["sm:size-10!", "bg-red-500"]);
});

test("部分検査と手動検査には確認範囲が必要", () => {
  assert.throws(() => checkContracts([{ ...example, review: " " }], source));
  assert.throws(() => checkContracts([{ ...example, status: "manual", checks: [], review: undefined }], source));
});
