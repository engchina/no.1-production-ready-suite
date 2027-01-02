// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ChatResultTable,
  ResultTable,
  ResultCell,
  resultSummaryText,
  isNumericResultColumn,
  readableResultDates,
  resultRowsToCsv,
  type ResultTableColumn,
} from "../src/components/data/result-table";
import { WithoutDownloads } from "../src/components/data/download-scope";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const columns: ResultTableColumn[] = [
  { name: "ID" },
  { name: "NAME" },
  { name: "AMOUNT", type: "number" },
  { name: "NOTE" },
];

function rows(count: number) {
  return Array.from({ length: count }, (_, index) => [
    index + 1,
    `名前 ${index + 1}`,
    (index + 1) * 100,
    index === 0 ? null : "x".repeat(300),
  ]);
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);

describe("resultSummaryText", () => {
  it("行数・列数・所要時間を 1 行にし、打ち切り・総件数・0 行を区別する", () => {
    expect(resultSummaryText({ rowCount: 12, columnCount: 5, elapsedMs: 800 })).toBe("12 行・5 列・0.8 秒");
    expect(resultSummaryText({ rowCount: 1000, columnCount: 8, truncated: true, elapsedMs: 1200 })).toBe(
      "先頭の 1,000 行を取得しました（さらに行があります）・8 列・1.2 秒"
    );
    expect(resultSummaryText({ rowCount: 1000, columnCount: 8, truncated: true, totalRowCount: 1234 })).toBe(
      "先頭の 1,000 行を取得しました（全 1,234 行）・8 列"
    );
    expect(resultSummaryText({ rowCount: 0, columnCount: 3, elapsedMs: 300 })).toBe(
      "該当する行はありません・3 列・0.3 秒"
    );
  });
});

describe("isNumericResultColumn / resultRowsToCsv", () => {
  it("型の指定、または NULL を除く値がすべて数値の列を右寄せの対象にする", () => {
    const data = [
      [1, "1", null],
      [null, "x", null],
    ];
    expect(isNumericResultColumn(data, 0)).toBe(true);
    expect(isNumericResultColumn(data, 1)).toBe(false);
    expect(isNumericResultColumn(data, 2)).toBe(false);
    expect(isNumericResultColumn(data, 1, "NUMBER")).toBe(true);
  });

  it("CSV は BOM・CRLF・RFC 4180 のエスケープ・式の無害化で、NULL は空の欄", () => {
    const csv = resultRowsToCsv(
      [{ name: "A" }, { name: "B" }, { name: "C" }],
      [
        ['x, "y"', "=1+1", null],
        ["改行\nあり", -5, { k: 1 }],
      ]
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.slice(1)).toBe(['A,B,C', '"x, ""y""",\'=1+1,', '"改行\nあり",-5,"{""k"":1}"', ""].join("\r\n"));
  });
});

describe("ResultTable", () => {
  it("要約・先頭の行のプレビュー（表頭固定・表の中のスクロール）・NULL・右寄せ・省略を出す", () => {
    act(() =>
      root.render(<ResultTable columns={columns} rows={rows(60)} elapsedMs={800} testId="result" />)
    );
    expect($('[data-testid="result-summary"]')?.textContent).toBe("60 行・4 列・0.8 秒");
    const table = $('[data-testid="result-table"]')!;
    expect(table.querySelectorAll("tbody tr")).toHaveLength(50);
    expect(table.querySelector("thead")?.className).toContain("sticky");
    expect($('[data-testid="result-preview-note"]')?.textContent).toContain("先頭の 50 行");
    const firstRow = table.querySelector("tbody tr")!;
    expect(firstRow.querySelectorAll("td")[3].textContent).toBe("NULL");
    expect(firstRow.querySelectorAll("td")[3].querySelector("span")?.className).toContain("italic");
    expect(firstRow.querySelectorAll("td")[2].className).toContain("text-right");
    const longCell = table.querySelectorAll("tbody tr")[1].querySelectorAll("td")[3].querySelector("span")!;
    expect(longCell.className).toContain("truncate");
    expect(longCell.getAttribute("title")).toBe("x".repeat(300));
    // 打ち切っていないときは案内を出さない。
    expect($('[data-testid="result-truncated"]')).toBeNull();
  });

  it("打ち切ったら要約と案内で明示し、全件の導線を出す", () => {
    act(() =>
      root.render(
        <ResultTable
          columns={columns}
          rows={rows(1000)}
          truncated
          rowLimit={1000}
          cellsTruncated
          maxCellChars={2000}
          fullResult={{ href: "/direct-sql", label: "SELECT SQL を実行で開く", hint: "すべての行は別の画面で。" }}
          testId="result"
        />
      )
    );
    expect($('[data-testid="result-summary"]')?.textContent).toBe(
      "先頭の 1,000 行を取得しました（さらに行があります）・4 列"
    );
    const notice = $('[data-testid="result-truncated"]')!;
    expect(notice.textContent).toContain("1 回に取得するのは先頭の 1,000 行までです。表示と CSV は取得した行だけです。");
    expect(notice.textContent).toContain("すべての行は別の画面で。");
    expect(notice.querySelector('a[href="/direct-sql"]')?.textContent).toContain("SELECT SQL を実行で開く");
    expect($('[data-testid="result-cells-truncated"]')?.textContent).toContain("2,000 文字");
  });

  it("0 行は要約だけで、表・すべての行・CSV を出さない", () => {
    act(() => root.render(<ResultTable columns={columns} rows={[]} elapsedMs={300} testId="result" />));
    expect($('[data-testid="result-summary"]')?.textContent).toBe("該当する行はありません・4 列・0.3 秒");
    expect($('[data-testid="result-table"]')).toBeNull();
    expect($('[data-testid="result-view-all"]')).toBeNull();
    expect($('[data-testid="result-csv"]')).toBeNull();
  });

  it("ダウンロードを出さない区画では、上と全件のシートの CSV を出さない（D-7303）", () => {
    act(() =>
      root.render(
        <WithoutDownloads>
          <ResultTable columns={columns} rows={rows(3)} testId="result" />
        </WithoutDownloads>,
      ),
    );
    act(() => $('[data-testid="result-view-all"]')!.click());
    expect($('[data-testid="result-all-table"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid$="csv"]')).toHaveLength(0);
  });

  it("「すべての行を見る」は広いシートでページを送り、CSV は取得したすべての行を渡す", () => {
    const onDownloadCsv = vi.fn();
    const onCsvDownloaded = vi.fn();
    act(() =>
      root.render(
        <ResultTable
          columns={columns}
          rows={rows(210)}
          csvFilename="out.csv"
          onDownloadCsv={onDownloadCsv}
          onCsvDownloaded={onCsvDownloaded}
          testId="result"
        />
      )
    );
    const sheet = $('[data-testid="result-sheet"]')!;
    expect(sheet.hasAttribute("inert")).toBe(true);
    // 閉じている間は全行の表を描かない。
    expect($('[data-testid="result-all-table"]')).toBeNull();
    act(() => $('[data-testid="result-view-all"]')!.click());
    expect(sheet.hasAttribute("inert")).toBe(false);
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(sheet.className).toContain("sm:w-[64rem]");
    expect($('[data-testid="result-all-table"]')!.querySelectorAll("tbody tr")).toHaveLength(100);
    expect($('[data-testid="result-all-pagination"]')?.textContent).toContain("1–100 / 210 件");
    expect($('[data-testid="result-all-scroll"]')!.className).toContain("overflow-auto");
    expect($('[data-testid="result-all-scroll"]')!.style.maxHeight).toBe("");
    // 全行の表は折り返して全文を出す。
    const fullCell = $('[data-testid="result-all-table"]')!.querySelectorAll("tbody tr")[1].querySelectorAll("td")[3];
    expect(fullCell.querySelector("span")?.className).toContain("whitespace-pre-wrap");
    expect(fullCell.querySelector("span")?.className).toContain("line-clamp-6");
    expect(fullCell.querySelector("span")?.hasAttribute("title")).toBe(false);

    // シートの見出しの CSV は別の testid（同じ testid を 2 つ出さない。#1178）。
    expect(document.querySelectorAll('[data-testid="result-csv"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="result-all-csv"]')).toHaveLength(1);
    act(() => $('[data-testid="result-csv"]')!.click());
    expect(onDownloadCsv).toHaveBeenCalledTimes(1);
    const [csv, filename] = onDownloadCsv.mock.calls[0];
    expect(filename).toBe("out.csv");
    expect((csv as string).trimEnd().split("\r\n")).toHaveLength(211);
    expect(onCsvDownloaded).toHaveBeenCalledTimes(1);
  });

  it.each([14, 100, 101, 210])("%i 行でもページ送りを表の下に出す", (count) => {
    act(() => root.render(<ResultTable columns={columns} rows={rows(count)} testId="result" />));
    act(() => $('[data-testid="result-view-all"]')!.click());
    const table = $('[data-testid="result-all-table"]')!;
    const pagination = $('[data-testid="result-all-pagination"]')!;
    expect(pagination).not.toBeNull();
    expect(pagination.textContent).toContain(`1–${Math.min(count, 100)} / ${count} 件`);
    expect(table.querySelectorAll("tbody tr")).toHaveLength(Math.min(count, 100));
    expect(pagination.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    const next = Array.from(pagination.querySelectorAll("button")).find((button) => button.textContent?.includes("次へ"))!;
    expect(next.disabled).toBe(count <= 100);
    if (count > 100) {
      act(() => next.click());
      expect(pagination.textContent).toContain(`101–${Math.min(count, 200)} / ${count} 件`);
    }
  });

  it("文言は製品から上書きできる", () => {
    act(() =>
      root.render(
        <ResultTable
          columns={columns}
          rows={rows(2)}
          labels={{ rows: (count) => `${count} rows`, columns: (count) => `${count} cols`, separator: " / " }}
          testId="result"
        />
      )
    );
    expect($('[data-testid="result-summary"]')?.textContent).toBe("2 rows / 4 cols");
  });

  it("要約の右に画面固有の補足（meta）を置き、0 行でも出す（#1178）", () => {
    act(() =>
      root.render(
        <ResultTable
          columns={columns}
          rows={[]}
          meta={<span data-testid="result-meta">管理接続</span>}
          testId="result"
        />
      )
    );
    const meta = $('[data-testid="result-meta"]')!;
    expect(meta.textContent).toBe("管理接続");
    // 要約の文と同じ行（要約の親）に置く。
    expect(meta.parentElement).toBe($('[data-testid="result-summary"]')!.parentElement);
  });

  it("以前の名前 ChatResultTable は ResultTable の別名（#1178）", () => {
    expect(ChatResultTable).toBe(ResultTable);
  });
});

describe("ResultTable のセルの省略と描き方（#4812・#4822）", () => {
  const long = "長い値の文章です。".repeat(20);

  it("先頭のプレビューは長い値を 1 行で省略し、すべての行のシートを出す（表示は 1 つだけで、全文を折り返すモードは無い）", () => {
    act(() => root.render(<ResultTable columns={[{ name: "項目" }, { name: "説明" }]} rows={[["項目 1", long]]} testId="t" />));
    expect($('[data-testid="t-view-all"]')).not.toBeNull();
    const cell = document.querySelector<HTMLElement>('[data-testid="t-table"] tbody td:nth-child(2) span')!;
    expect(cell.className).toContain("truncate");
    expect(cell.getAttribute("title")).toBe(long);
  });

  it("全行の表は、短い値を折り返さず、短くない値に最小幅を持たせる（狭い画面で列が潰れない。#4822）", () => {
    act(() => root.render(<ResultTable columns={[{ name: "a" }, { name: "b" }]} rows={[["短い値", "短くない値の文章です"]]} testId="t" />));
    act(() => $('[data-testid="t-view-all"]')!.click());
    const cells = document.querySelectorAll<HTMLElement>('[data-testid="t-all-table"] tbody td span');
    expect(cells[0].className).toContain("whitespace-pre");
    expect(cells[0].className).not.toContain("whitespace-pre-wrap");
    expect(cells[1].className).toContain("whitespace-pre-wrap");
    expect(cells[1].className).toContain("min-w-[8rem]");
  });

  it("renderCell が返したセルはその描き方、undefined は既定の描き方にし、CSV は値のまま", () => {
    let csv = "";
    act(() =>
      root.render(
        <ResultTable
          columns={[{ name: "項目" }, { name: "印" }]}
          rows={[["A", "[1]"]]}
          renderCell={(value, _row, column) => (column === 1 ? <b data-testid="custom">{String(value)}</b> : undefined)}
          onDownloadCsv={(text) => {
            csv = text;
          }}
          testId="t"
        />
      )
    );
    expect($('[data-testid="custom"]')?.textContent).toBe("[1]");
    expect(document.querySelector('[data-testid="t-table"] tbody td:first-child span')?.textContent).toBe("A");
    act(() => $('[data-testid="t-csv"]')!.click());
    expect(csv).toContain("A,[1]");
  });
});


describe("ResultCell の全文の開閉（#4826）", () => {
  afterEach(() => vi.restoreAllMocks());

  it("実際に省略された値だけ開閉でき、値が変われば閉じた状態へ戻る", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(320);
    const text = "合成の長い値。".repeat(80);
    act(() => root.render(<ResultCell value={text} expandLabel="開く" collapseLabel="閉じる" />));
    const button = container.querySelector("button")!;
    expect(button.textContent).toBe("開く");
    const content = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(content.textContent).toBe(text);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(content.className).not.toContain("line-clamp-6");
    expect(button.textContent).toBe("閉じる");
    act(() => button.click());
    expect(content.className).toContain("line-clamp-6");
    act(() => button.click());
    act(() => root.render(<ResultCell value={text + "変更"} />));
    expect(container.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("収まる長い値・短い値・NULL・プレビューには開閉の操作を出さない", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(120);
    for (const value of ["収まる値".repeat(12), "短い値", null]) {
      act(() => root.render(<ResultCell value={value} />));
      expect(container.querySelector("button")).toBeNull();
    }
    act(() => root.render(<ResultCell value={"長い値".repeat(100)} variant="preview" />));
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector("span")?.className).toContain("truncate");
  });
});

describe("日付・日時の列（D-7694）", () => {
  const types: ResultTableColumn[] = [
    { name: "D", type: "DATE" },
    { name: "TS", type: "TIMESTAMP" },
    { name: "TZ", type: "TIMESTAMP WITH TIME ZONE" },
    { name: "TEXT" },
  ];
  const source = [
    ["2026-11-05T00:00:00", "2026-11-05T00:00:00", "2026-11-05T00:00:00+09:00", "2026-11-05T00:00:00"],
    ["2026-11-06T00:00:00", "2026-11-05T13:45:00.120000", "2026-11-05T13:45:00-05:00", "2026-11-05T13:45:00"],
    [null, null, null, null],
  ];

  it("全部の値が 0 時の列は日付だけ、ほかは日時にし、時差と秒未満は残す。型の無い列は変えない", () => {
    expect(readableResultDates(types, source)).toEqual([
      ["2026-11-05", "2026-11-05 00:00:00", "2026-11-05 00:00:00+09:00", "2026-11-05T00:00:00"],
      ["2026-11-06", "2026-11-05 13:45:00.12", "2026-11-05 13:45:00-05:00", "2026-11-05T13:45:00"],
      [null, null, null, null],
    ]);
    expect(types.map((column, index) => isNumericResultColumn(source, index, column.type))).toEqual([false, false, false, false]);
  });

  it("画面と CSV が同じ形になる", () => {
    const onDownloadCsv = vi.fn();
    act(() => root.render(<ResultTable columns={types} rows={source} onDownloadCsv={onDownloadCsv} testId="dates" />));
    const cells = [...container.querySelectorAll("tbody tr")[1].querySelectorAll("td")].map((cell) => cell.textContent);
    expect(cells).toEqual(["2026-11-06", "2026-11-05 13:45:00.12", "2026-11-05 13:45:00-05:00", "2026-11-05T13:45:00"]);
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="dates-csv"]')!.click());
    expect(onDownloadCsv.mock.calls[0][0]).toContain("2026-11-06,2026-11-05 13:45:00.12,2026-11-05 13:45:00-05:00,2026-11-05T13:45:00");
  });
});
