import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

describe("回答の工程の名前", () => {
  it("backend の時間切れの文言の名前（ANSWER_STEP_DISPLAY_NAMES）と同じ名前にする", async () => {
    const { answerStepDisplayName } = await import("@production-ready/system-settings/rag-screens/lib/answer-process");
    const source = readFileSync(resolve(__dirname, "../../../backend/app/rag/span_display.py"), "utf-8");
    const block = source.slice(source.indexOf("ANSWER_STEP_DISPLAY_NAMES"), source.indexOf("_STEP_ATTEMPT ="));
    const pairs = [...block.matchAll(/"([^"]+)": "([^"]+)"/g)].map((match) => [match[1], match[2]]);
    expect(pairs.length).toBeGreaterThan(10);
    for (const [name, label] of pairs) expect(answerStepDisplayName(name), name).toBe(label);
  });
});
