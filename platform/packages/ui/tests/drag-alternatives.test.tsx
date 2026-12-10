// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FixedSplitPane } from "../src/components/app-shell/fixed-split-pane";
import { GraphCanvasControls, GraphCanvasProvider } from "../src/components/graph/graph-canvas";
import { GraphExplorer } from "../src/components/graph/graph-explorer";
import { DEFAULT_GRAPH_PAN_LABELS, GraphPanButtons } from "../src/components/graph/graph-pan-buttons";
import { GRAPH_PAN_STEP_RATIO, graphPanOffset } from "../src/lib/graph-viewport";

/*
 * ドラッグで動かす共有の部品には、ドラッグしない 1 回の押下で同じことをする手段がある（WCAG 2.2 の 2.5.7。#6303）。
 * 部品を足す・変えるときは、ここに代わりの操作の確認を足す（components-layout.md「ドラッグの代わりの操作」）。
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // 横並びの幅（1280px 以上）。Tooltip はタッチ端末の扱い（出さない）にする。
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("1280px") || query.includes("pointer: coarse"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  window.localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;

describe("ドラッグの代わりの操作（2.5.7）", () => {
  it("FixedSplitPane の divider はクリックで表示比率を切り替え、動かした押下の後の click では切り替えない", () => {
    act(() => root.render(<FixedSplitPane splitId="probe" left={<p>左</p>} right={<p>右</p>} />));
    const divider = $('[data-testid="fixed-split-pane-probe-divider"]');
    const root$ = $('[data-testid="fixed-split-pane-probe"]');
    expect(root$.dataset.splitRatio).toBe("equal");
    expect(divider.getAttribute("aria-describedby")).toBeTruthy();
    act(() => divider.click());
    expect(root$.dataset.splitRatio).not.toBe("equal");
    const afterClick = root$.dataset.splitRatio;
    // ダブルクリックの 2 回目（detail 2）は比率を進めない。
    act(() => {
      divider.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    });
    expect(root$.dataset.splitRatio).toBe(afterClick);
    act(() => {
      divider.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: 102, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent("pointerup", { clientX: 102, pointerId: 1 }));
    });
    // 動きが小さい（遊びの中）押下はクリックのまま。
    act(() => divider.click());
    expect(root$.dataset.splitRatio).not.toBe(afterClick);
  });

  it("図の移動のボタンは 4 方向の名前を持ち、押すと方向を渡す", () => {
    const onPan = vi.fn();
    act(() => root.render(<GraphPanButtons onPan={onPan} testId="pan" />));
    expect($('[data-testid="pan"]').getAttribute("role")).toBe("group");
    expect($('[data-testid="pan"]').getAttribute("aria-label")).toBe(DEFAULT_GRAPH_PAN_LABELS.group);
    for (const direction of ["left", "up", "down", "right"] as const) {
      const button = $(`[data-testid="pan-${direction}"]`);
      expect(button.getAttribute("aria-label")).toBe(DEFAULT_GRAPH_PAN_LABELS[direction]);
      act(() => button.click());
      expect(onPan).toHaveBeenLastCalledWith(direction);
    }
  });

  it("移動の量は画布の大きさの割合で、上へは図を下へずらす", () => {
    const frame = { width: 800, height: 400 };
    expect(graphPanOffset("left", frame)).toEqual({ x: 800 * GRAPH_PAN_STEP_RATIO, y: 0 });
    expect(graphPanOffset("right", frame)).toEqual({ x: -800 * GRAPH_PAN_STEP_RATIO, y: 0 });
    expect(graphPanOffset("up", frame)).toEqual({ x: 0, y: 400 * GRAPH_PAN_STEP_RATIO });
    expect(graphPanOffset("down", frame)).toEqual({ x: 0, y: -400 * GRAPH_PAN_STEP_RATIO });
    expect(graphPanOffset("up", { width: 0, height: -10 })).toEqual({ x: 0, y: 0 });
  });

  it("React Flow の図の操作の行（GraphCanvasControls）に移動のボタンがある", () => {
    const html = renderToStaticMarkup(
      <GraphCanvasProvider>
        <GraphCanvasControls labels={{ zoomIn: "拡大", zoomOut: "縮小", fit: "全体表示", reset: "配置を戻す" }} />
      </GraphCanvasProvider>
    );
    for (const direction of ["left", "up", "down", "right"] as const) {
      expect(html).toContain(`aria-label="${DEFAULT_GRAPH_PAN_LABELS[direction]}"`);
    }
  });

  it("Cytoscape の図（GraphExplorer）の操作の行に移動のボタンがある", () => {
    const text = (value: string) => value;
    const html = renderToStaticMarkup(
      <GraphExplorer
        nodes={[]}
        edges={[]}
        nodeKinds={[]}
        edgeKinds={[]}
        testId="explorer"
        labels={{
          canvas: "図", keyboardHint: "案内", nodeKinds: "種類", edgeKinds: "関係", selectKindHint: text,
          zoomIn: "拡大", zoomOut: "縮小", fit: "全体表示", focus: "選択を中心", previous: "前の表示", relayout: "配置し直す",
          menu: "メニュー", expand: "展開", expandByKind: "種類で展開", collapse: "畳む", details: "詳細", remove: "外す",
          removeSelected: (count) => `${count} 件を外す`, keepSelected: "残す", connectSelected: "つなぐ", center: "中心",
          announce: text, expandableState: "展開できる", expandedState: "展開済み", selectedCount: (count) => `${count} 件`,
        }}
      />
    );
    expect(html).toContain('data-testid="explorer-pan"');
    for (const direction of ["left", "up", "down", "right"] as const) {
      expect(html).toContain(`aria-label="${DEFAULT_GRAPH_PAN_LABELS[direction]}"`);
    }
  });
});
