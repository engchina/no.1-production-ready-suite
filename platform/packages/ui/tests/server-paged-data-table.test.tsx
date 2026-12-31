import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ServerPagedDataTable } from "../src/components/data/server-paged-data-table";
import { INFORMATION_TABLE_ROW_CLASS } from "../src/lib/list-density";

type Row = { id: string };

function render(items: Row[], total: number, offset = 0, stale = false) {
  return renderToStaticMarkup(
    <ServerPagedDataTable<Row>
      page={{ items, total, limit: 100, offset }}
      onPageChange={() => undefined}
      onPageSizeChange={() => undefined}
      stale={stale}
      columns={[{ key: "id", header: "名前", render: (row) => row.id }]}
      getRowKey={(row) => row.id}
      rowProps={() => ({ className: "align-top" })}
      empty={<p>ありません</p>}
      paginationTestId="pager"
    />
  );
}

describe("ServerPagedDataTable（D-7513）", () => {
  it("1 ページでも表の下にページ送りを出し、行の最小の高さと表頭の固定を付ける", () => {
    const html = render([{ id: "row-1" }], 1);
    expect(html.indexOf("row-1")).toBeLessThan(html.indexOf('data-testid="pager"'));
    expect(html).toContain("1–1 / 1 件");
    expect(html).toContain(`${INFORMATION_TABLE_ROW_CLASS} align-top`);
    expect(html).toContain("sticky");
    expect(html).not.toContain("aria-busy");
  });

  it("0 件は案内だけ、範囲外のページから戻る間は案内を出さない", () => {
    const empty = render([], 0);
    expect(empty).toContain("ありません");
    expect(empty).not.toContain('data-testid="pager"');
    expect(render([], 120, 200)).not.toContain("ありません");
  });

  it("取り直している間は aria-busy にし、ページを移らせない", () => {
    const html = render([{ id: "row-101" }], 250, 100, true);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("2 / 3 ページ");
    expect(html.match(/<button[^>]*aria-label="最後のページ"[^>]*disabled=""/g)).toHaveLength(1);
  });
});
