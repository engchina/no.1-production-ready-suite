import { openWithOnePermission } from "../../../platform/packages/ui/e2e/menu-only-screen";
import { NAV_ITEMS, navItemPermissions } from "../src/components/layout/nav-config";
import { expect, test } from "./fixtures/test";
import responses from "./fixtures/screen-responses.json" with { type: "json" };

/**
 * ナビの画面を、その画面の権限だけを持つ利用者で開いても、権限なしの画面へ移らない（#7652。Agent の先例は #1113）。
 *
 * 画面はナビの定義から作るので、画面を足すと対象に入る（除いた画面は無い。Agent の API を読む「チャット」は、Agent の
 * 権限の一覧で確かめる）。画面を開ける権限が複数ある画面は、権限ごとに開く。403 の判定と失敗の文は
 * `platform/packages/ui/e2e/menu-only-screen.ts`。
 */
test.describe.configure({ mode: "parallel" });

for (const item of NAV_ITEMS) {
  for (const permission of navItemPermissions(item)) {
    test(`${permission} だけの利用者は ${item.href} を開ける (desktop)`, async ({ page }) => {
      expect(await openWithOnePermission(page, { product: "rag", permission, path: item.href, responses })).toEqual([]);
    });
  }
}
