// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startVisibleInterval } from "../src";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  setVisibility("visible");
  vi.useRealTimers();
});

describe("startVisibleInterval（#7994）", () => {
  it("裏のタブでは止まり、表に戻るとすぐ呼んで、間隔を数え直す", () => {
    const callback = vi.fn();
    const stop = startVisibleInterval(callback, 1000);
    vi.advanceTimersByTime(2000);
    expect(callback).toHaveBeenCalledTimes(2);

    setVisibility("hidden");
    vi.advanceTimersByTime(10_000);
    expect(callback).toHaveBeenCalledTimes(2);

    setVisibility("visible");
    expect(callback).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(999);
    expect(callback).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(4);

    stop();
    setVisibility("hidden");
    setVisibility("visible");
    vi.advanceTimersByTime(5000);
    expect(callback).toHaveBeenCalledTimes(4);
  });

  it("裏で始めたら、表に出るまで呼ばない", () => {
    setVisibility("hidden");
    const callback = vi.fn();
    const stop = startVisibleInterval(callback, 1000);
    vi.advanceTimersByTime(5000);
    expect(callback).not.toHaveBeenCalled();
    setVisibility("visible");
    expect(callback).toHaveBeenCalledTimes(1);
    stop();
  });
});
