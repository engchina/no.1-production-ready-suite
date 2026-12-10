// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MetricTile } from "../src";

// #6319: 集計の指標のタイル。ラベルを切らず、補足が無くても 1 行分の高さを取る。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("MetricTile", () => {
  it("ラベルは truncate で切らず、title にも逃がさない（折り返す）", () => {
    act(() => root.render(<MetricTile label="解決しなかった・再回答なし" value="10" detail="前回と同じ" testId="tile" />));
    const tile = host.querySelector<HTMLElement>('[data-testid="tile"]')!;
    expect(tile.hasAttribute("data-metric-tile")).toBe(true);
    const label = tile.querySelector<HTMLElement>("[data-metric-label]")!;
    expect(label.textContent).toBe("解決しなかった・再回答なし");
    expect(label.className.split(/\s+/)).not.toContain("truncate");
    expect(label.hasAttribute("title")).toBe(false);
    expect(tile.textContent).toBe("解決しなかった・再回答なし10前回と同じ");
  });

  it("補足が無くても 1 行分の高さを取り、2 行目の補足は渡したときだけ出す", () => {
    act(() => root.render(<MetricTile label="合格率" value="20%" testId="tile" />));
    const tile = host.querySelector<HTMLElement>('[data-testid="tile"]')!;
    const lines = tile.querySelectorAll("p");
    expect(lines).toHaveLength(3);
    expect(lines[2].textContent).toBe(" ");
    expect(lines[2].className.split(/\s+/)).toContain("min-h-4");

    act(() => root.render(<MetricTile label="合格率" value="20%" detail="95% 区間" secondaryDetail="前回から +2pt" testId="tile" />));
    expect(host.querySelectorAll('[data-testid="tile"] p')).toHaveLength(4);
  });
});
