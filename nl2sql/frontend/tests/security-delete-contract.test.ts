import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const apiSource = readFileSync(
  new URL("../../../platform/packages/system-settings/src/security-api.ts", import.meta.url),
  "utf8"
);
const usersPageSource = readFileSync(
  new URL("../../../platform/packages/system-settings/src/users-roles/UserManagementPage.tsx", import.meta.url),
  "utf8"
);
const rolesPageSource = readFileSync(
  new URL("../../../platform/packages/system-settings/src/users-roles/RoleManagementPage.tsx", import.meta.url),
  "utf8"
);

test("ユーザーとロールの削除 API は現在 version を strong If-Match で送る", () => {
  // 送る header の値は platform の tests/security-api.test.ts と tests/security-api-request.test.ts で確かめる（#7779）。
  assert.match(apiSource, /deleteUser: [^\n]*deleteRequest\(user\.version\)/u);
  assert.match(apiSource, /deleteRole: [^\n]*deleteRequest\(role\.version\)/u);
});

test("削除は状態条件付き EntityAction と不可逆確認を一覧・詳細・編集の画面で共有する", () => {
  assert.match(
    usersPageSource,
    /user\.status === "DISABLED"[\s\S]*!user\.is_bootstrap_admin/u
  );
  assert.match(rolesPageSource, /!role\.is_built_in && role\.archived/u);
  for (const source of [usersPageSource, rolesPageSource]) {
    assert.match(source, /id: "delete"[\s\S]*tone: "danger"/u);
    assert.match(source, /dismissOnOverlay: false/u);
  }
  // エディタの対象への操作は、行のメニューと同じ EntityAction を最初のカードの見出しの ObjectActionBar に渡す（#618 / #4635）。
  assert.match(usersPageSource, /const accountActions = \(user: SecurityUser\): EntityAction\[\]/u);
  assert.match(usersPageSource, /<ObjectActionBar\s+actions=\{accountActions\(editingUser\)\}/u);
  assert.match(rolesPageSource, /const stateActions = \(role: R\): EntityAction\[\]/u);
  assert.match(rolesPageSource, /<ObjectActionBar\s+actions=\{stateActions\(editingRole\)\}/u);
});
