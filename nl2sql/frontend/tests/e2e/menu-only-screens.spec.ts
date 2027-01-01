import { openWithOnePermission } from "../../../../platform/packages/ui/e2e/menu-only-screen";
import { NAV_SECTIONS } from "../../src/components/layout/nav-config";
import responses from "./_helpers/screen-responses.json" with { type: "json" };
import { expect, test } from "./_helpers/test";

/**
 * ナビの画面を、その画面の権限だけを持つ利用者で開いても、権限なしの画面へ移らない（#7652。Agent の先例は #1113）。
 *
 * 画面はナビの定義から作るので、画面を足すと対象に入る（除いた画面は無い。Agent の API を読む「チャット」は、Agent の
 * 権限の一覧で確かめる）。403 の判定と失敗の文は `platform/packages/ui/e2e/menu-only-screen.ts`。
 */
for (const { href, permission } of NAV_SECTIONS.flatMap((section) => section.items)) {
  test(`${permission} だけの利用者は ${href} を開ける (desktop)`, async ({ page }) => {
    expect(await openWithOnePermission(page, { product: "nl2sql", permission, path: href, responses })).toEqual([]);
  });
}
