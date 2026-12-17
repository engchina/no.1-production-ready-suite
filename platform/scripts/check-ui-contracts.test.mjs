import { test } from "node:test";
import assert from "node:assert/strict";
import { checkContracts, retainChecks } from "./check-ui-contracts.mjs";

const example = { id: "UI-001", status: "partial", requirement: "操作", checks: [["platform/scripts/example", "inspect"]] };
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
