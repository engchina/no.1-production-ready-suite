// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { sortTableRows, type DataTableColumn } from "../src/components/data/data-table";
import { PagedDataTable, type PaginationLabels } from "../src/components/data/paged-data-table";
import { INFORMATION_LIST_SCROLL_CLASS, INFORMATION_TABLE_ROW_CLASS } from "../src/lib/list-density";

type Row = { id: string; name: string };

const rows: Row[] = Array.from({ length: 203 }, (_, index) => ({ id: `r${index + 1}`, name: `ROW-${index + 1}` }));

const labels: Partial<PaginationLabels> = {
  summary: ({ start, end, total }) => `${start}–${end} / ${total} 件`,
  pageIndicator: (page, totalPages) => `${page} / ${totalPages} ページ`,
  prev: "前へ",
  next: "次へ",
  ariaLabel: "ページ送り",
};

function render(props: Partial<Parameters<typeof PagedDataTable<Row>>[0]> = {}) {
  return renderToStaticMarkup(
    <PagedDataTable<Row>
      rows={rows}
      columns={[{ key: "name", header: "名前" }]}
      getRowKey={(row) => row.id}
      paginationLabels={labels}
      {...props}
    />
  );
}

describe("PagedDataTable", () => {
  it("既定は 100 件/ページで、表頭の固定・行の最小高さと、直下の Pagination を出す", () => {
    const html = render({ paginationTestId: "pager" });
    expect(html).toContain("ROW-1<");
    expect(html).toContain("ROW-100<");
    expect(html).not.toContain("ROW-101<");
    expect(html).toContain("sticky");
    expect(html).toContain(INFORMATION_TABLE_ROW_CLASS);
    expect(html).toContain('data-testid="pager"');
    expect(html).toContain("1–100 / 203 件");
    expect(html).toContain("1 / 3 ページ");
    expect(html).toContain('aria-label="ページ送り"');
  });

  it("制御式の page で保持したページを出し、一覧ごとの aria-label で上書きできる", () => {
    const html = render({ page: 3, onPageChange: () => undefined, paginationAriaLabel: "Run のページ" });
    expect(html).toContain("ROW-201<");
    expect(html).toContain("ROW-203<");
    expect(html).not.toContain("ROW-200<");
    expect(html).toContain("201–203 / 203 件");
    expect(html).toContain('aria-label="Run のページ"');
  });

  it("1 ページでも Pagination を出し、0 件では出さない（D-7513）。行の className は最小高さと合わせる", () => {
    const html = render({
      rows: rows.slice(0, 4),
      paginationTestId: "pager",
      rowProps: () => ({ className: "align-top" }),
    });
    expect(html).toContain('data-testid="pager"');
    expect(html).toContain("1–4 / 4 件");
    expect(render({ rows: [], paginationTestId: "pager" })).not.toContain('data-testid="pager"');
    expect(render({ rows: [], paginationTestId: "pager", showPaginationWhenEmpty: true })).toContain('data-testid="pager"');
    expect(html).toContain(`${INFORMATION_TABLE_ROW_CLASS} align-top`);
  });
  it("長いセルの表は共通の高さ上限でも表頭とページ送りを保つ", () => {
    const html = render({ viewport: "bounded", scrollAriaLabel: "内容の一覧" });
    for (const cls of INFORMATION_LIST_SCROLL_CLASS.split(" ")) expect(html).toContain(cls);
    expect(html).toContain("sticky");
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("1–100 / 203 件");
    expect(html).not.toContain("overflow-visible");
  });

});

// #7461: 列見出しでの並べ替え。
describe("列見出しでの並べ替え", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  type Item = { id: string; name: string; size: number | null };
  const columns: DataTableColumn<Item>[] = [
    { key: "name", header: "名前", sortable: true, sortValue: (row) => row.name },
    { key: "size", header: "件数", sortable: true, sortValue: (row) => row.size },
    { key: "note", header: "説明" },
  ];
  const ids = (items: readonly Item[]) => items.map((item) => item.id).join("");

  it("数は大きさ、文字は名前の順で並べ、値の無い行はどちらの向きでも末尾に置く", () => {
    const items: Item[] = [
      { id: "a", name: "型10", size: null },
      { id: "b", name: "型2", size: 100 },
      { id: "c", name: "", size: 0 },
      { id: "d", name: "型1", size: 9 },
      { id: "e", name: "型3", size: Number.NaN },
    ];
    expect(ids(sortTableRows(items, columns, { key: "size", direction: "asc" }))).toBe("cdbae");
    expect(ids(sortTableRows(items, columns, { key: "size", direction: "desc" }))).toBe("bdcae");
    expect(ids(sortTableRows(items, columns, { key: "name", direction: "asc" }))).toBe("dbeac");
    expect(ids(sortTableRows(items, columns, { key: "name", direction: "desc" }))).toBe("aebdc");
    expect(sortTableRows(items, columns, null)).toBe(items);
    expect(sortTableRows(items, columns, { key: "note", direction: "asc" })).toBe(items);
    expect(ids(items)).toBe("abcde");
  });

  it("全件を並べてからページに分け、1 ページ目へ戻す。既定の並びに戻すと元の順になる", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    // 先頭の「標準」は、名前の順ではなく元の並びで先頭にある。
    const items: Item[] = [
      { id: "x", name: "標準", size: 50 },
      ...Array.from({ length: 24 }, (_, index) => ({ id: `r${index}`, name: `型${index}`, size: index })),
    ];
    act(() =>
      root.render(
        <PagedDataTable
          rows={items}
          columns={columns}
          getRowKey={(row) => row.id}
          pageSize={10}
          defaultSort={{ key: "name", direction: "asc" }}
          paginationLabels={labels}
        />
      )
    );
    const names = () => [...container.querySelectorAll("tbody tr")].map((row) => row.querySelector("td")?.textContent);
    const header = (text: string) =>
      [...container.querySelectorAll("th")].find((cell) => cell.textContent === text) as HTMLElement;
    const press = (element: Element | null | undefined) => act(() => (element as HTMLElement).click());
    const nextPage = () => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes("次へ"));

    expect(header("名前").getAttribute("aria-sort")).toBe("ascending");
    expect(header("説明").querySelector("button")).toBeNull();
    expect(names()[0]).toBe("標準");
    press(nextPage());
    expect(names()[0]).toBe("型9");

    press(header("件数").querySelector("button"));
    expect(header("件数").getAttribute("aria-sort")).toBe("ascending");
    expect(names().slice(0, 2)).toEqual(["型0", "型1"]);
    press(header("件数").querySelector("button"));
    expect(names().slice(0, 2)).toEqual(["標準", "型23"]);

    press(header("名前").querySelector("button"));
    expect(names()[0]).toBe("標準");
    press(header("名前").querySelector("button"));
    expect(header("名前").getAttribute("aria-sort")).toBe("descending");
    expect(names()[0]).toBe("標準");
    expect(names()[1]).toBe("型23");
    act(() => root.unmount());
    container.remove();
  });
});
