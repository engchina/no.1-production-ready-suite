import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { ApiError, settingsRequest } from "../src/lib/api";
import { listOntologyBuildJobs } from "../src/features/nl2sql/ontology/api";

// #7961: 成功の応答の読めない本文（途中で切れた JSON・proxy の HTML）を、空の成功にしない。
const originals = { fetch: globalThis.fetch, window: globalThis.window };
afterEach(() => {
  Object.assign(globalThis, originals);
});

function stub(status: number, body: string | null) {
  Object.assign(globalThis, {
    window: { dispatchEvent: () => true },
    fetch: async () => new Response(body, { status }),
  });
}

const calls = {
  設定: () => settingsRequest("/api/settings/model"),
  オントロジー: () => listOntologyBuildJobs("p1"),
};

for (const [name, call] of Object.entries(calls)) {
  for (const body of ['{"data":{"items":[', "<html>maintenance</html>", '{"status":"maintenance"}']) {
    test(`${name}: 200 の ${body} は失敗にする`, async () => {
      stub(200, body);
      await assert.rejects(call(), SyntaxError);
    });
  }

  test(`${name}: 失敗の応答の HTML は状態コードの失敗のまま`, async () => {
    stub(500, "<html>500</html>");
    await assert.rejects(call(), (cause: { status?: number }) => cause.status === 500);
  });
}

test("設定: 本文が無い応答は今までどおり成功にする", async () => {
  stub(204, null);
  assert.equal(await settingsRequest("/api/settings/model"), null);
});

test("設定: 失敗の応答の HTML は製品の ApiError", async () => {
  stub(500, "<html>500</html>");
  await assert.rejects(settingsRequest("/api/settings/model"), ApiError);
});
