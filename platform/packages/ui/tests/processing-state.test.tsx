import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  PageLoadingState,
  ProcessingIndicator,
  TimedLoadingState,
  elapsedMsBetween,
  formatElapsedClock,
  operationTimestampMs,
} from "../src";

describe("operation timing", () => {
  it("1 時間未満は mm:ss、以上は h:mm:ss に固定桁で整形する", () => {
    expect(formatElapsedClock(59_000)).toBe("00:59");
    expect(formatElapsedClock(60_000)).toBe("01:00");
    expect(formatElapsedClock(3_723_000)).toBe("1:02:03");
    expect(formatElapsedClock(-1)).toBe("00:00");
  });

  it("サーバーの時刻から経過時間を求め、読めない時刻は null にする", () => {
    expect(operationTimestampMs("invalid")).toBeNull();
    expect(operationTimestampMs(Number.NaN)).toBeNull();
    expect(elapsedMsBetween("2026-07-29T00:00:00.000Z", "2026-07-29T00:00:01.250Z")).toBe(1250);
    expect(elapsedMsBetween(null, null)).toBeNull();
  });
});

describe("ProcessingIndicator", () => {
  it("実行中は既定の日本語の見出しで経過時間を出し、timer を読み上げない", () => {
    const html = renderToStaticMarkup(<ProcessingIndicator active label="取得しています" testId="p" />);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-processing-placement="panel"');
    expect(html).toContain('role="timer"');
    expect(html).toContain('aria-live="off"');
    expect(html).toContain("経過時間");
    expect(html).toContain("取得しています");
  });

  it("完了後は所要時間と完了の文言を出し、labels で文言を差し替えられる", () => {
    const html = renderToStaticMarkup(
      <ProcessingIndicator
        active={false}
        label="取得しています"
        elapsedMs={65_000}
        labels={{ duration: "Duration", completed: "Done" }}
      />
    );
    expect(html).toContain("Duration");
    expect(html).toContain("Done");
    expect(html).toContain("01:05");
    expect(html).not.toContain('aria-busy="true"');
  });

  it("D-7341: 長く続いても、時間がかかっていることの案内を出さない", () => {
    const startedAt = new Date(Date.now() - 600_000).toISOString();
    const html = renderToStaticMarkup(<ProcessingIndicator active label="x" testId="p" startedAt={startedAt} />);
    expect(html).toContain("10:00");
    expect(html).not.toContain("時間がかか");
    // 読み上げの status は処理の名前の 1 つだけ。
    expect(html.match(/role="status"/g)).toHaveLength(1);
  });

  it("狭い領域では「経過時間」の文字だけを省き、読み上げ名には残す（#7341）", () => {
    const html = renderToStaticMarkup(<ProcessingIndicator active label="x" />);
    expect(html).toContain('<span class="hidden @md/processing:inline">経過時間</span>');
    expect(html).toContain('aria-label="経過時間 00:00"');
  });

  it("activityIcon=none では動くスピナーを出さない", () => {
    const html = renderToStaticMarkup(<ProcessingIndicator active label="x" activityIcon="none" />);
    expect(html).toContain('data-processing-activity-icon="none"');
    expect(html).not.toContain("animate-spin");
  });
});

describe("TimedLoadingState", () => {
  it("result の配置では既定でスピナーを出さず、子要素で寸法を保つ", () => {
    const html = renderToStaticMarkup(
      <TimedLoadingState label="生成しています" placement="result" testId="t">
        <div data-skeleton="" />
      </TimedLoadingState>
    );
    expect(html).toContain('aria-label="生成しています"');
    expect(html).toContain('data-processing-activity-icon="none"');
    expect(html).toContain("data-skeleton");
  });

  it("panel の配置では既定でスピナーを出す", () => {
    const html = renderToStaticMarkup(<TimedLoadingState label="読み込んでいます" />);
    expect(html).toContain('data-processing-activity-icon="spinner"');
    expect(html).toContain("animate-spin");
  });

  it("常に灰色の枠で全幅を使い、中の処理中の表示に枠を重ねない（#4649）", () => {
    const html = renderToStaticMarkup(<TimedLoadingState label="読み込んでいます" testId="t" />);
    const root = html.match(/<section class="([^"]*)"/u)?.[1] ?? "";
    expect(root).toContain("bg-surface-sunken");
    expect(root).toContain("border-border");
    expect(root).toContain("w-full");
    expect(html).toContain('data-processing-surface="plain"');
    expect(html.match(/bg-surface-sunken/gu)).toHaveLength(1);
  });
});

describe("ProcessingIndicator の面（#4649）", () => {
  it("既定は灰色の枠、plain は枠なし", () => {
    const framed = renderToStaticMarkup(<ProcessingIndicator active label="保存しています" placement="action" />);
    expect(framed).toContain('data-processing-surface="framed"');
    expect(framed).toContain("bg-surface-sunken");
    const plain = renderToStaticMarkup(<ProcessingIndicator active label="保存しています" surface="plain" />);
    expect(plain).toContain('data-processing-surface="plain"');
    expect(plain).not.toContain("bg-surface-sunken");
  });

  it("折り返しは置かれた領域の幅（container query）で決め、画面の幅の sm: を使わない", () => {
    const html = renderToStaticMarkup(<ProcessingIndicator active label="読み込んでいます" onCancel={() => {}} />);
    expect(html).toContain("@container/processing");
    expect(html).toContain("@md/processing:inline");
    expect(html).not.toMatch(/\bsm:/u);
  });
});

describe("PageLoadingState", () => {
  it("3 製品の画面と同じく全幅で出し、本文の最大幅で絞らない（#3311）", () => {
    const html = renderToStaticMarkup(<PageLoadingState label="読み込んでいます" testId="page-loading" />);
    expect(html).toContain("max-w-none");
    expect(html).not.toContain("max-w-[var(--content-max-width)]");
  });
});
