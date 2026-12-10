// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FixedSplitPane } from "../src/components/app-shell/fixed-split-pane";
import { GraphCanvasControls, GraphCanvasProvider } from "../src/components/graph/graph-canvas";
import { DEFAULT_GRAPH_MULTI_SELECT_LABELS, GraphExplorer, type GraphExplorerLabels } from "../src/components/graph/graph-explorer";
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

  it("Cytoscape の図（GraphExplorer）の操作の行に移動のボタンと、先頭に複数選択の切り替えがある", () => {
    const html = renderToStaticMarkup(<GraphExplorer nodes={[]} edges={[]} nodeKinds={[]} edgeKinds={[]} testId="explorer" labels={EXPLORER_LABELS} />);
    expect(html).toContain('data-testid="explorer-pan"');
    for (const direction of ["left", "up", "down", "right"] as const) {
      expect(html).toContain(`aria-label="${DEFAULT_GRAPH_PAN_LABELS[direction]}"`);
    }
    // 範囲選択（ドラッグ）と修飾キーのクリックの代わり（#6317）。狭い画面で横にスクロールしなくても届く行の先頭。
    expect(html).toMatch(new RegExp(`^.*?<button[^>]*aria-pressed="false"[^>]*aria-label="${DEFAULT_GRAPH_MULTI_SELECT_LABELS.toggle}"[^>]*data-testid="explorer-multi-select"`));
    expect(html.indexOf('data-testid="explorer-multi-select"')).toBeLessThan(html.indexOf(`aria-label="${EXPLORER_LABELS.zoomIn}"`));
  });
});

const EXPLORER_LABELS: GraphExplorerLabels = {
  canvas: "図", keyboardHint: "案内", nodeKinds: "種類", edgeKinds: "関係", selectKindHint: (kind) => `${kind}を選ぶ`,
  zoomIn: "拡大", zoomOut: "縮小", fit: "全体表示", focus: "選択を中心", previous: "前の表示", relayout: "配置し直す",
  menu: "メニュー", expand: "展開", expandByKind: "種類で展開", collapse: "畳む", details: "詳細", remove: "外す",
  removeSelected: (count) => `${count} 件を外す`, keepSelected: "残す", connectSelected: "つなぐ", center: "中心",
  announce: (text) => `${text}を選択しました`, expandableState: "展開できる", expandedState: "展開済み", selectedCount: (count) => `${count} 件`,
};

interface ProbeCy {
  selectionType(): string;
  getElementById(id: string): { position(p: { x: number; y: number }): void; selected(): boolean; hasClass(name: string): boolean };
  elements(selector: string): { map<T>(f: (element: { id(): string }) => T): T[] };
}

/*
 * happy-dom には canvas の描画が無いので、Cytoscape が画布を作れるだけの代わりを置く（描画は呼ばない）。
 * 選択・キーボード・メニューは Cytoscape の状態と DOM で確かめ、実際のクリック・タップは各製品の e2e で確かめる。
 */
function stubCanvas() {
  const context: object = new Proxy({}, {
    get: (_target, key) => (key === "measureText" ? () => ({ width: 10 }) : () => undefined),
    set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => context) as never);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  const computed = window.getComputedStyle.bind(window);
  vi.stubGlobal("getComputedStyle", (element: Element) => {
    const style = computed(element);
    return new Proxy(style, {
      get: (target, key) => (key === "getPropertyValue"
        ? (name: string) => target.getPropertyValue(name) || (name.startsWith("padding") ? "0px" : "")
        : Reflect.get(target, key)),
    });
  });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  // 色のトークンは happy-dom では解けない（空の色の警告を出さない）。
  vi.spyOn(console, "warn").mockImplementation(() => {});
}

describe("GraphExplorer の複数選択のモード（範囲選択と修飾キーの代わり。2.5.7。#6317）", () => {
  afterEach(() => vi.restoreAllMocks());

  function mount(handlers: { onConnect?: (ids: readonly string[]) => void } = {}) {
    stubCanvas();
    const kinds = [
      { id: "x", label: "種類 X", color: "--color-graph-1", lineColor: "--color-graph-1", size: 40 },
      { id: "y", label: "種類 Y", color: "--color-graph-2", lineColor: "--color-graph-2", size: 40 },
    ];
    // 「外す」は製品と同じく図からノードを消す（選択も空になる）。
    function Harness() {
      const [nodes, setNodes] = useState([{ id: "a", label: "ノード A", kind: "x" }, { id: "b", label: "ノード B", kind: "y" }, { id: "c", label: "ノード C", kind: "y" }]);
      return (
        <GraphExplorer
          nodes={nodes}
          edges={[]}
          nodeKinds={kinds}
          edgeKinds={[]}
          labels={EXPLORER_LABELS}
          onConnect={handlers.onConnect}
          onRemove={(ids) => setNodes((old) => old.filter((node) => !ids.includes(node.id)))}
          testId="g"
        />
      );
    }
    act(() => root.render(<Harness />));
    const cy = ($("[data-graph-explorer] > div") as unknown as { _cyreg: { cy: ProbeCy } })._cyreg.cy;
    // 左から A・B・C（矢印キーの移り先を決める）。
    act(() => {
      cy.getElementById("a").position({ x: 0, y: 0 });
      cy.getElementById("b").position({ x: 200, y: 0 });
      cy.getElementById("c").position({ x: 400, y: 0 });
    });
    return cy;
  }
  const canvas = () => $('[data-testid="g-canvas"]');
  const press = (key: string, init: KeyboardEventInit = {}) => act(() => {
    canvas().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
  const selected = (cy: ProbeCy) => cy.elements(":selected").map((element) => element.id()).sort();
  const flush = () => act(async () => { await Promise.resolve(); });

  it("切り替えると押す（タップ）たびに選択に加える・外す選び方になり、戻しても今の選択は残す", async () => {
    const cy = mount();
    const toggle = $('[data-testid="g-multi-select"]');
    expect(toggle.getAttribute("aria-label")).toBe(DEFAULT_GRAPH_MULTI_SELECT_LABELS.toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(cy.selectionType()).toBe("single");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    // Cytoscape の additive: 修飾キーなしのクリック・タップで、押したノードの選択を切り替える（ほかは外さない）。
    expect(cy.selectionType()).toBe("additive");
    // 凡例（種類をまとめて選ぶ）は、オンの間は今の選択に加える。
    act(() => $('[data-testid="g-kind-x"]').click());
    act(() => $('[data-testid="g-kind-y"]').click());
    await flush();
    expect(selected(cy)).toEqual(["a", "b", "c"]);
    expect($('[data-testid="g-selected-count"]').textContent).toBe("3 件");
    act(() => toggle.click());
    expect(cy.selectionType()).toBe("single");
    expect(selected(cy)).toEqual(["a", "b", "c"]);
    // オフの凡例は今までどおり、その種類だけに置き換える。
    act(() => $('[data-testid="g-kind-x"]').click());
    await flush();
    expect(selected(cy)).toEqual(["a"]);
  });

  it("オンの間は矢印キーで移っても選択を変えず、Space で加える・外し、違う種類の 2 つの間の関係をメニューから出せる", async () => {
    const onConnect = vi.fn();
    const cy = mount({ onConnect });
    act(() => $('[data-testid="g-multi-select"]').click());
    act(() => canvas().focus());
    // いまのノード（A）に破線の外枠が付く（選択とは別に、キーボードの位置を見せる）。
    expect(cy.getElementById("a").hasClass("active")).toBe(true);
    press(" ");
    await flush();
    expect(selected(cy)).toEqual(["a"]);
    expect($('[data-testid="g-announcement"]').textContent).toContain("を選択しました");
    press("ArrowRight");
    press("ArrowRight");
    await flush();
    expect(cy.getElementById("c").hasClass("active")).toBe(true);
    expect(cy.getElementById("a").hasClass("active")).toBe(false);
    expect(selected(cy)).toEqual(["a"]);
    press(" ");
    await flush();
    expect(selected(cy)).toEqual(["a", "c"]);
    expect($('[data-testid="g-selected-count"]').textContent).toBe("2 件");
    // ノードのメニュー（右クリック・ContextMenu・Shift＋F10）は、選んだ 2 つをまとめて操作する。
    press("F10", { shiftKey: true });
    const items = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="g-menu"] [role=menuitem]')];
    expect(items.map((item) => item.textContent)).toEqual(expect.arrayContaining(["2 件を外す", "つなぐ"]));
    act(() => items.find((item) => item.textContent === "つなぐ")!.click());
    expect(onConnect).toHaveBeenCalledWith(expect.arrayContaining(["a", "c"]));
    // もう一度 Space で外す。
    act(() => canvas().focus());
    press(" ");
    await flush();
    expect(selected(cy)).toEqual(["a"]);
    expect($('[data-testid="g-announcement"]').textContent).toBe(DEFAULT_GRAPH_MULTI_SELECT_LABELS.removed("種類 Y、ノード C"));
  });

  it("選択があるときは操作の行のボタンで、右クリックと同じメニューを開ける（2 本指のタップの代わり。2.5.1。#6331）", async () => {
    const onConnect = vi.fn();
    const cy = mount({ onConnect });
    const button = $('[data-testid="g-selection-menu"]') as HTMLButtonElement;
    expect(button.getAttribute("aria-label")).toBe(DEFAULT_GRAPH_MULTI_SELECT_LABELS.menu);
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    // 何も選んでいない間は押せない。
    expect(button.disabled).toBe(true);
    act(() => $('[data-testid="g-multi-select"]').click());
    act(() => $('[data-testid="g-kind-y"]').click());
    act(() => $('[data-testid="g-kind-x"]').click());
    await flush();
    expect(selected(cy)).toEqual(["a", "b", "c"]);
    expect(button.disabled).toBe(false);
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const menu = $('[data-testid="g-menu"]');
    expect(menu.getAttribute("role")).toBe("menu");
    const items = [...menu.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
    expect(items.map((item) => item.textContent)).toEqual(expect.arrayContaining(["中心", "3 件を外す", "つなぐ"]));
    // 開くと先頭の項目へフォーカスが移り、Escape で閉じるとボタンへ戻る。
    expect(document.activeElement).toBe(items[0]);
    act(() => { menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(document.querySelector('[data-testid="g-menu"]')).toBeNull();
    expect(document.activeElement).toBe(button);
    act(() => button.click());
    act(() => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="g-menu"] [role=menuitem]')].find((item) => item.textContent === "つなぐ")!.click());
    expect(onConnect).toHaveBeenCalledWith(expect.arrayContaining(["a", "b", "c"]));
  });

  it("ボタンから開いたメニューで選択をすべて外しても、フォーカスはボタンに残る（disabled で body へ外さない）", async () => {
    const cy = mount();
    act(() => $('[data-testid="g-multi-select"]').click());
    act(() => $('[data-testid="g-kind-y"]').click());
    await flush();
    expect(selected(cy)).toEqual(["b", "c"]);
    const button = $('[data-testid="g-selection-menu"]') as HTMLButtonElement;
    act(() => button.focus());
    act(() => button.click());
    act(() => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="g-menu"] [role=menuitem]')].find((item) => item.textContent === "2 件を外す")!.click());
    await flush();
    expect(selected(cy)).toEqual([]);
    expect(document.activeElement).toBe(button);
    expect(document.activeElement).not.toBe(document.body);
    // 押せない状態は aria-disabled で示し、押しても何も開かない。離れたらネイティブの disabled に戻る。
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    act(() => button.click());
    expect(document.querySelector('[data-testid="g-menu"]')).toBeNull();
    act(() => button.blur());
    expect(button.disabled).toBe(true);
  });

  it("オンの間の ContextMenu・Shift＋F10 は、右クリックと同じく、いまのノードを選択に加えてから開く", async () => {
    const cy = mount();
    act(() => $('[data-testid="g-multi-select"]').click());
    act(() => $('[data-testid="g-kind-y"]').click());
    await flush();
    expect(selected(cy)).toEqual(["b", "c"]);
    // 画布に入ると A（選んでいない）がいまのノード。
    act(() => canvas().focus());
    press("F10", { shiftKey: true });
    await flush();
    expect(selected(cy)).toEqual(["a", "b", "c"]);
    const items = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="g-menu"] [role=menuitem]')];
    expect(items.map((item) => item.textContent)).toContain("3 件を外す");
  });

  it("オフのときは矢印キーで移ると、そのノードだけを選ぶ（今までどおり）", async () => {
    const cy = mount();
    act(() => canvas().focus());
    // 画布に入ると A がいまのノード。右へ 2 回で C。
    press("ArrowRight");
    press("ArrowRight");
    await flush();
    expect(selected(cy)).toEqual(["c"]);
    expect(cy.getElementById("c").hasClass("active")).toBe(false);
    press(" ");
    await flush();
    expect(selected(cy)).toEqual(["c"]);
  });
});
