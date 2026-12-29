import { expect, it } from "vitest";
import samples from "../../backend_core/tests/text_match_samples.json";
import { normalizeForMatch } from "../src/lib/text-match";

it("表記をそろえた形が backend と同じになる", () => {
  for (const [text, key] of Object.entries(samples.keys)) {
    expect(normalizeForMatch(text)).toBe(key);
  }
});
