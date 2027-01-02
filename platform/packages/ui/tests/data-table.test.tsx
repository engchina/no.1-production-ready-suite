// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  DataTable,
  measureVisibleRowsHeight,
  resolveVisibleRows,
  shouldRemeasureOnResize,
  type DataTableColumn,
} from "../src/components/data/data-table";
import { stabilizeMeasuredSize } from "../src/lib/measured-size";
import { roomToBottom } from "../src/lib/room-to-bottom";

type Row = { id: string; name: string; count: number };

const rows: Row[] = [
  { id: "a", name: "ALPHA", count: 1 },
  { id: "b", name: "BRAVO", count: 2 },
];

const columns: DataTableColumn<Row>[] = [
  { key: "name", header: "名前", sortable: true },
  { key: "count", header: "件数", align: "right" },
];

describe("DataTable の表頭の帯（#7667）", () => {
  const scrollerClass = (props: Partial<Parameters<typeof DataTable<Row>>[0]>) =>
    renderToStaticMarkup(
      <DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} scrollAriaLabel="一覧" {...props} />
    ).match(/^<div[^>]*>/)?.[0] ?? "";

  it("縦にスクロールして表頭を固定する表だけ、スクロール領域の上端に帯を塗る", () => {
    expect(scrollerClass({ stickyHeader: true })).toContain("--table-header-height");
    // 固定しない表頭は内容と一緒に動く。親がスクロールする表は溝を持たない。
    expect(scrollerClass({})).not.toContain("--table-header-height");
    expect(scrollerClass({ stickyHeader: true, scrollWithinParent: true })).not.toContain("--table-header-height");
  });
});

describe("DataTable の既定出力", () => {
  it("新しい props を渡さなければ、スクロール領域・選択・sticky の属性を出さない", () => {
    const html = renderToStaticMarkup(<DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} />);
    // relative: 行の中の sr-only（absolute）のラベルを表のスクロール領域の中に閉じ込める（#1116）。
    // 外枠と角丸を持つ白い箱（灰色の地・ほかの箱の上で表の範囲が分かるように。#6241）。
    // data-data-table: e2e の共通の検査（findNarrowTableViolations）が表を見つける印（#6297）。畳む列が無ければ見せ方の印は付けない。
    expect(html).toMatch(/^<div class="relative rounded-md border border-border bg-surface overflow-x-auto" data-data-table="">/);
    expect(html).not.toContain("data-narrow-layout");
    expect(html).not.toContain('role="region"');
    expect(html).not.toContain("data-selected");
    expect(html).not.toContain("aria-current");
    expect(html).not.toContain("sticky");
    expect(html).not.toContain("style=");
    expect(html).toContain('class="min-w-full text-left text-xs divide-y divide-border"');
  });

  it("並べ替え列は th に aria-sort を持ち、ボタンは折り返さず sm ボタン高（タッチ 44px）を当たり判定にする", () => {
    const html = renderToStaticMarkup(
      <DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} sort={{ key: "name", direction: "desc" }} onSortChange={() => undefined} />
    );
    expect(html).toMatch(/<th scope="col" aria-sort="descending"[^>]*><button type="button" class="[^"]*min-h-\[var\(--button-height-sm\)\][^"]*whitespace-nowrap/);
    expect(html).toMatch(/<th scope="col" class="[^"]*whitespace-nowrap[^"]*">件数<\/th>/);
  });
});

describe("DataTable の一覧向け機能", () => {
  it("stickyHeader は thead を固定し、罫線を th の内側に持たせる", () => {
    const html = renderToStaticMarkup(<DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} stickyHeader />);
    expect(html).toMatch(/<thead class="bg-surface-sunken text-fg-muted sticky top-0 z-10">/);
    expect(html).toContain("shadow-[inset_0_-1px_0_var(--color-border)]");
    expect(html).toContain('class="min-w-full text-left text-xs"');
  });

  it("scrollAriaLabel はスクロール領域を Tab で到達できる region にする", () => {
    const html = renderToStaticMarkup(
      <DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} scrollAriaLabel="一覧。スクロールできます。" scrollTestId="list-scroll" />
    );
    expect(html).toMatch(/^<div role="region" aria-label="一覧。スクロールできます。" tabindex="0" data-testid="list-scroll" class="[^"]*overflow-auto[^"]*focus-visible:outline-focus-ring/);
  });

  it("selectedRowKey は該当行だけに aria-current・選択背景・左バー・淡アクセント面の文字スコープを付け、全行に data-selected を出す", () => {
    const html = renderToStaticMarkup(
      <DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} selectedRowKey="b" onRowClick={() => undefined} />
    );
    // ホバー中だけ灰色の地を塗る行は、その間だけ副次の文字を深くする印を持つ（#4639）。
    expect(html).toMatch(/<tr data-row-kind="data" data-selected="false" data-surface-tint-hover="neutral" class="transition-colors cursor-pointer hover:bg-surface-hover">/);
    expect(html).toMatch(
      /<tr data-row-kind="data" data-selected="true" data-surface-tint="accent" aria-current="true" class="transition-colors cursor-pointer bg-accent-subtle \[&amp;&gt;:first-child\]:shadow-\[inset_0\.25rem_0_0_var\(--color-accent-fg\)\]">/
    );
    expect(html.match(/data-surface-tint=/g)).toHaveLength(1);
    expect(html.match(/data-surface-tint-hover=/g)).toHaveLength(1);
  });

  it("isRowSelected は背景と左バーだけを付け、aria-current は付けない（状態はチェックボックスが伝える）", () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        isRowSelected={(row) => row.id === "a"}
        renderRowDetail={() => <p>補足</p>}
      />
    );
    expect(html).toMatch(/<tr data-row-kind="data" data-selected="true" data-surface-tint="accent" class="transition-colors bg-accent-subtle \[&amp;&gt;:first-child\]:shadow-/);
    // 詳細行は選択行の続きとして同じ面・左バー・文字スコープを持つ。非選択行の詳細行は持たない。
    expect(html).toMatch(/<tr data-row-kind="detail" data-surface-tint="accent" class="bg-accent-subtle \[&amp;&gt;:first-child\]:shadow-/);
    expect(html).toMatch(/<tr data-row-kind="detail"><td/);
    expect(html).not.toContain("aria-current");
  });

  it("rowProps・rowHeader・renderRowDetail・tableClassName を反映する", () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={[{ ...columns[0], sortable: false, rowHeader: true }, columns[1]]}
        rows={rows}
        getRowKey={(row) => row.id}
        tableClassName="table-fixed min-w-[40rem]"
        rowProps={(row) => ({ className: "h-[3.5rem]", "aria-label": `${row.name} を表示`, "data-testid": `row-${row.id}` })}
        renderRowDetail={(row) => (row.id === "a" ? <p>補足</p> : null)}
      />
    );
    expect(html).toContain('class="text-left text-xs divide-y divide-border table-fixed min-w-[40rem]"');
    expect(html).toMatch(/<tr data-row-kind="data" aria-label="ALPHA を表示" data-testid="row-a" class="h-\[3.5rem\]"><th scope="row" class="h-\[var\(--table-row-height\)\] px-frame py-text text-left font-normal">ALPHA<\/th>/);
    expect(html).toMatch(/<tr data-row-kind="detail"><td colSpan="2" class="px-frame py-action"><p>補足<\/p><\/td><\/tr>/i);
    expect(html.match(/data-row-kind="detail"/g)).toHaveLength(1);
  });

  it("rowHeaderLabel は行見出しに元の値の読み上げ名を付ける（<wbr> の空白を避ける。#6299）", () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={[{ ...columns[0], sortable: false, rowHeader: true, rowHeaderLabel: (row) => `X_${row.name}` }, columns[1]]}
        rows={rows}
        getRowKey={(row) => row.id}
      />
    );
    expect(html).toContain('<th scope="row" aria-label="X_ALPHA"');
  });

  it("高さの決め方を data-table-height に出す（主な一覧の表の e2e の検査が読む。#7055）", () => {
    const height = (props: { visibleRows?: number; growToViewport?: boolean }) =>
      /data-table-height="([^"]*)"/.exec(
        renderToStaticMarkup(<DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} {...props} />)
      )?.[1];
    expect(height({ visibleRows: 8 })).toBe("rows");
    expect(height({ visibleRows: 8, growToViewport: true })).toBe("viewport");
    // 表示行数の無い表（長いセルの bounded）も伸びる（#7462）。
    expect(height({ growToViewport: true })).toBe("viewport");
    expect(height({})).toBeUndefined();
  });

  it("SideSheet の中では、表の後ろの内容を残して本文の下端（footer の直上）まで伸ばす（#7430）", () => {
    // 本文は 100〜700px（footer はその下）。表は 200〜300px、後ろのページ送りの下端は 340px。
    const box = (top: number, bottom: number) => new DOMRect(0, top, 100, bottom - top);
    const build = (scrollTop: number) => {
      const body = document.createElement("div");
      body.dataset.sideSheetBody = "";
      body.style.paddingBottom = "10px";
      body.innerHTML = "<div><div></div><nav></nav></div>";
      const list = body.firstElementChild!;
      const scroller = list.firstElementChild!;
      Object.defineProperty(body, "clientHeight", { value: 600 });
      body.scrollTop = scrollTop;
      body.getBoundingClientRect = () => box(100, 700);
      list.getBoundingClientRect = () => box(110 - scrollTop, 340 - scrollTop);
      scroller.getBoundingClientRect = () => box(200 - scrollTop, 300 - scrollTop);
      scroller.nextElementSibling!.getBoundingClientRect = () => box(308 - scrollTop, 340 - scrollTop);
      document.body.append(body);
      return scroller;
    };
    expect(roomToBottom(build(0))).toBe(700 - 10 - 200 - 40);
    // 本文を下へ送った後に測り直しても変わらない。
    expect(roomToBottom(build(50))).toBe(700 - 10 - 200 - 40);
    document.body.innerHTML = "";
  });

  it("読込中は loadingRows 行のスケルトンを出す", () => {
    const html = renderToStaticMarkup(<DataTable columns={columns} rows={[]} getRowKey={(row) => row.id} loading loadingRows={5} />);
    expect(html.match(/data-row-kind="skeleton"/g)).toHaveLength(5);
  });
});

describe("表示行数の計算", () => {
  it("{ base, md } は md 以上で md を使う", () => {
    expect(resolveVisibleRows(undefined, true)).toBeUndefined();
    expect(resolveVisibleRows(8, false)).toBe(8);
    expect(resolveVisibleRows({ base: 5, md: 8 }, false)).toBe(5);
    expect(resolveVisibleRows({ base: 5, md: 8 }, true)).toBe(8);
    expect(resolveVisibleRows({ base: 5 }, true)).toBe(5);
  });

  it("表頭 + 先頭 N 行の実測下端 + 枠で高さを決める（2 行セルで行高が変わっても N 行ちょうど）", () => {
    // 表頭 33px、1 行目 49px、2 行目以降 51px（2 行セル）
    const bottoms = [82, 133, 184, 235, 286, 337, 388, 439, 490];
    expect(measureVisibleRowsHeight({ tableTop: 0, headerBottom: 33, rowBottoms: bottoms, rows: 8, chrome: 2, fill: false })).toBe(441);
    expect(measureVisibleRowsHeight({ tableTop: 100, headerBottom: 133, rowBottoms: bottoms.map((b) => b + 100), rows: 5, chrome: 2, fill: false })).toBe(288);
  });

  it("行が N 未満なら max-height は全行分、fill では最後の行高で N 行分を確保する", () => {
    const bottoms = [82, 131];
    expect(measureVisibleRowsHeight({ tableTop: 0, headerBottom: 33, rowBottoms: bottoms, rows: 5, chrome: 2, fill: false })).toBe(133);
    expect(measureVisibleRowsHeight({ tableTop: 0, headerBottom: 33, rowBottoms: bottoms, rows: 5, chrome: 2, fill: true })).toBe(133 + 49 * 3);
    expect(measureVisibleRowsHeight({ tableTop: 0, headerBottom: 33, rowBottoms: [82], rows: 5, chrome: 0, fill: true })).toBe(82 + 49 * 4);
    expect(measureVisibleRowsHeight({ tableTop: 0, headerBottom: 33, rowBottoms: [], rows: 5, chrome: 0, fill: true })).toBeUndefined();
  });

  it("測り直しが 1px を往復しても高さを変えない（拡大 125% の丸めで揺れない。#1222）", () => {
    // 159 → 158 → 159 → 158 … と測れても、最初に大きい方へ寄せた後は動かない。
    let height = stabilizeMeasuredSize(undefined, 158, { prefer: "larger" });
    for (const measured of [159, 158, 159, 158]) height = stabilizeMeasuredSize(height, measured, { prefer: "larger" });
    expect(height).toBe(159);
    // 2px 以上の変化（行の追加・幅の変化による折り返し）はそのまま反映する。
    expect(stabilizeMeasuredSize(159, 210, { prefer: "larger" })).toBe(210);
    expect(stabilizeMeasuredSize(210, 159, { prefer: "larger" })).toBe(159);
    // 未測定・測れないときは測定値に従う。
    expect(stabilizeMeasuredSize(undefined, 133, { prefer: "larger" })).toBe(133);
    expect(stabilizeMeasuredSize(133, undefined, { prefer: "larger" })).toBeUndefined();
  });

  it("スクロール領域の高さだけの変化（自分で書いた max-height）では測り直さない（#1232）", () => {
    const scroller = { id: "scroller" };
    const table = { id: "table" };
    const widths: { scroller?: number } = {};
    const entry = (target: unknown, width: number) => ({ target, contentRect: { width } });
    // observe の最初の通知（幅が未知）は測り直す。
    expect(shouldRemeasureOnResize([entry(table, 640), entry(scroller, 640)], scroller, widths)).toBe(true);
    expect(widths.scroller).toBe(640);
    // 測った高さを max-height に書いた後の通知は、スクロール領域の幅が同じなので測り直さない（循環を断つ）。
    expect(shouldRemeasureOnResize([entry(scroller, 640)], scroller, widths)).toBe(false);
    expect(shouldRemeasureOnResize([entry(scroller, 640)], scroller, widths)).toBe(false);
    // 幅の変化（横スクロールバーの出入り・分割ペインのドラッグ）は測り直し、次の比較の基準も更新する。
    expect(shouldRemeasureOnResize([entry(scroller, 626.4)], scroller, widths)).toBe(true);
    expect(widths.scroller).toBe(626.4);
    expect(shouldRemeasureOnResize([entry(scroller, 626.4)], scroller, widths)).toBe(false);
    // 表（内容）の変化は幅が同じでも測り直す（行の追加・折り返し）。
    expect(shouldRemeasureOnResize([entry(table, 626.4)], scroller, widths)).toBe(true);
    expect(shouldRemeasureOnResize([entry(scroller, 626.4), entry(table, 626.4)], scroller, widths)).toBe(true);
    expect(shouldRemeasureOnResize([], scroller, widths)).toBe(false);
  });
});

describe("行クリックの対象判定", () => {
  // vitest は DOM を持たないため、closest / contains だけを持つ最小の Element で判定ロジックを確かめる。
  class FakeElement {
    constructor(
      readonly tag: string,
      readonly parent: FakeElement | null = null
    ) {}
    closest(selector: string): FakeElement | null {
      const tags = selector.split(",").filter((part) => /^[a-z]+$/.test(part));
      for (let node: FakeElement | null = this; node; node = node.parent) if (tags.includes(node.tag)) return node;
      return null;
    }
    contains(other: FakeElement) {
      for (let node: FakeElement | null = other; node; node = node.parent) if (node === this) return true;
      return false;
    }
  }

  it("行の地は行クリック、行内の button と portal（行の DOM の外）は行クリックにしない", async () => {
    const original = (globalThis as { Element?: unknown }).Element;
    (globalThis as { Element?: unknown }).Element = FakeElement;
    try {
      const { isInteractiveRowTarget } = await import("../src/components/data/data-table");
      const row = new FakeElement("tr");
      const cell = new FakeElement("td", row);
      const button = new FakeElement("button", cell);
      const label = new FakeElement("span", button);
      const portalItem = new FakeElement("div", new FakeElement("body"));
      const asRow = row as unknown as Element;
      expect(isInteractiveRowTarget(cell as unknown as EventTarget, asRow)).toBe(false);
      expect(isInteractiveRowTarget(label as unknown as EventTarget, asRow)).toBe(true);
      expect(isInteractiveRowTarget(portalItem as unknown as EventTarget, asRow)).toBe(true);
      expect(isInteractiveRowTarget(null, asRow)).toBe(false);
    } finally {
      (globalThis as { Element?: unknown }).Element = original;
    }
  });
});

describe("狭い画面の列の見せ方（narrow。#6297）", () => {
  type Item = { id: string; name: string; owner: string; size: number; status: string };
  const items: Item[] = [{ id: "a", name: "合成の名前", owner: "利用者 A", size: 3, status: "有効" }];
  const narrowColumns: DataTableColumn<Item>[] = [
    { key: "name", header: "名前", rowHeader: true },
    { key: "owner", header: "所有者", narrow: "summary" },
    { key: "size", header: "件数", narrow: "summary", summaryLabel: true, wideFrom: "lg" },
    { key: "status", header: "状態" },
    { key: "note", header: "メモ", narrow: "hidden", render: () => "隠すだけ" },
  ];
  const render = (columns: DataTableColumn<Item>[], props: { horizontalScroll?: boolean } = {}) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <DataTable columns={columns} rows={items} getRowKey={(item) => item.id} {...props} />
    );
    return host;
  };

  it("畳む列は見出しとセルを出し始める幅まで隠し、表に data-narrow-layout=collapse を付ける", () => {
    const host = render(narrowColumns);
    expect(host.querySelector("[data-data-table]")?.getAttribute("data-narrow-layout")).toBe("collapse");
    const headers = Array.from(host.querySelectorAll("thead th"));
    expect(headers.map((th) => th.className.includes("hidden"))).toEqual([false, true, true, false, true]);
    expect(headers[1].className).toContain("md:table-cell");
    expect(headers[2].className).toContain("lg:table-cell");
    const cells = Array.from(host.querySelectorAll("tbody tr")[0].children);
    expect(cells[1].className).toContain("hidden md:table-cell");
    expect(cells[3].className).not.toContain("hidden");
  });

  it("summary の列は主な列の下の補足に並べ、出し始める幅の広い列を先に置く。hidden の列は補足に出さない", () => {
    const host = render(narrowColumns);
    const summary = host.querySelector("tbody th[scope='row'] [data-table-narrow-summary]");
    expect(summary).not.toBeNull();
    // 補足は最も広い幅（lg）で隠す。項目は自分の列が見える幅で隠す。
    expect(summary?.className).toContain("lg:hidden");
    const itemsInSummary = Array.from(summary!.querySelectorAll("[data-table-narrow-summary-item]"));
    expect(itemsInSummary.map((item) => item.getAttribute("data-table-narrow-summary-item"))).toEqual(["size", "owner"]);
    expect(itemsInSummary[0].className).toBe("lg:hidden");
    expect(itemsInSummary[1].className).toBe("md:hidden");
    // 見出しつきの項目と、区切り（読み上げない）を持つ 2 つ目以降の項目。
    expect(summary?.textContent).toBe("件数 3 · 利用者 A");
    expect(itemsInSummary[1].querySelector('[aria-hidden="true"]')?.textContent).toBe(" · ");
    expect(summary?.textContent).not.toContain("隠すだけ");
  });

  it("3xl の列は 104rem 未満で補足に畳む（#7668）", () => {
    let width = 1663;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: width >= Number(/([\d.]+)rem/.exec(query)![1]) * 16,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const columns = narrowColumns.map((column) => (column.key === "size" ? { ...column, wideFrom: "3xl" as const } : column));
    const host = document.createElement("div");
    const root = createRoot(host);
    const draw = () => act(() => root.render(<DataTable columns={[...columns]} rows={items} getRowKey={(item) => item.id} />));
    try {
      draw();
      expect(host.querySelector("[data-table-narrow-summary]")?.textContent).toBe("件数 3");
      width = 1664;
      draw();
      expect(host.querySelectorAll("thead th")).toHaveLength(5);
      expect(host.querySelector("[data-table-narrow-summary]")).toBeNull();
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it("renderSummary があれば補足はそれを使い、空の値は補足に出さない", () => {
    const host = render([
      { key: "name", header: "名前" },
      { key: "owner", header: "所有者", narrow: "summary", renderSummary: () => null },
      { key: "size", header: "件数", narrow: "summary", renderSummary: (item) => `${item.size} 件` },
    ]);
    // rowHeader が無ければ、畳まない最初の列に補足を出す。
    const firstCell = host.querySelector("tbody td");
    expect(firstCell?.querySelector("[data-table-narrow-summary]")?.textContent).toBe("3 件");
  });

  it("画面の幅が分かると、隠す側を描かない（狭い幅は補足だけ、広い幅は列だけ）", () => {
    let width = 375;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: width >= Number(/([\d.]+)rem/.exec(query)![1]) * 16,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      act(() => root.render(<DataTable columns={narrowColumns} rows={items} getRowKey={(item) => item.id} />));
      expect(Array.from(host.querySelectorAll("thead th")).map((th) => th.textContent)).toEqual(["名前", "状態"]);
      expect(host.querySelector("[data-table-narrow-summary]")?.textContent).toBe("件数 3 · 利用者 A");
      expect(host.textContent).not.toContain("隠すだけ");
      // md 以上 lg 未満: 所有者・メモは列、件数（lg から）は補足。
      width = 900;
      act(() => root.render(<DataTable columns={[...narrowColumns]} rows={items} getRowKey={(item) => item.id} />));
      expect(Array.from(host.querySelectorAll("thead th")).map((th) => th.textContent)).toEqual(["名前", "所有者", "状態", "メモ"]);
      expect(host.querySelector("[data-table-narrow-summary]")?.textContent).toBe("件数 3");
      width = 1440;
      act(() => root.render(<DataTable columns={[...narrowColumns]} rows={items} getRowKey={(item) => item.id} />));
      expect(host.querySelectorAll("thead th")).toHaveLength(5);
      expect(host.querySelector("[data-table-narrow-summary]")).toBeNull();
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it("並べ替えできる列を畳んだ幅でも並べ替えの選択を出さず、補足の項目に向きの印を付ける（#7461）", () => {
    let width = 375;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: width >= Number(/([\d.]+)rem/.exec(query)![1]) * 16,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const sortable: DataTableColumn<Item>[] = [
      { key: "name", header: "名前", rowHeader: true, sortable: true },
      { key: "size", header: "件数", narrow: "summary", summaryLabel: true, sortable: true },
      { key: "status", header: "状態" },
    ];
    const changes: unknown[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const draw = () =>
      act(() =>
        root.render(
          <DataTable
            columns={[...sortable]}
            rows={items}
            getRowKey={(item) => item.id}
            sort={{ key: "size", direction: "desc" }}
            onSortChange={(next) => changes.push(next)}
          />
        )
      );
    try {
      draw();
      expect(host.querySelector("[role='combobox'], select")).toBeNull();
      // 見えている列は見出しで並べ替える。
      expect(Array.from(host.querySelectorAll("th button")).map((button) => button.textContent)).toEqual(["名前"]);
      expect(host.querySelector("[data-table-narrow-summary-item='size'] [data-table-narrow-sort-mark]")?.getAttribute("data-table-narrow-sort-mark")).toBe("desc");
      // 見出しが無い列の並びは、補足の中で読み上げる。
      expect(host.querySelector("[data-table-narrow-summary-item='size'] .sr-only")?.textContent).toBe("（降順）");
      act(() => (host.querySelector("th button") as HTMLButtonElement).click());
      expect(changes).toEqual([{ key: "name", direction: "asc" }]);
      width = 1440;
      draw();
      expect(host.querySelectorAll("th button")).toHaveLength(2);
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  });

  it("畳む列が無い表は印を付けず、horizontalScroll の表は scroll の印を付ける", () => {
    expect(render([{ key: "name", header: "名前" }]).querySelector("[data-data-table]")?.hasAttribute("data-narrow-layout")).toBe(false);
    expect(
      render([{ key: "name", header: "名前" }], { horizontalScroll: true })
        .querySelector("[data-data-table]")
        ?.getAttribute("data-narrow-layout")
    ).toBe("scroll");
  });
});
