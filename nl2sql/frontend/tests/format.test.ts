import assert from "node:assert/strict";
import test from "node:test";

import { setDisplayTimeZone } from "@production-ready/ui";

import { formatDateTime } from "@production-ready/system-settings/sql-screens/lib/format";

test("formatDateTime は年を含む日本語形式で日時を表示する", () => {
  const formatted = formatDateTime("2026-07-19T00:00:00Z");

  assert.match(formatted, /^2026\/07\/19 \d{2}:\d{2}$/);
});

test("日時は端末ではなくシステムの設定の時間帯で書く（#3265）", () => {
  try {
    // 既定は UTC（#3274）。
    assert.equal(formatDateTime("2026-07-18T15:30:00Z"), "2026/07/18 15:30");
    setDisplayTimeZone("Asia/Tokyo");
    assert.equal(formatDateTime("2026-07-18T15:30:00Z"), "2026/07/19 00:30");
  } finally {
    setDisplayTimeZone(null);
  }
});

test("formatDateTime は未設定または不正な日時をダッシュで表示する", () => {
  assert.equal(formatDateTime(null), "—");
  assert.equal(formatDateTime("not-a-date"), "—");
});
