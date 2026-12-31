import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { IDENTIFIER_WRAP_DELIMITERS, IdentifierList, IdentifierText, identifierWrapSegments } from "../src";

// #6299: 等幅の識別子の表示は共有の IdentifierText 1 つ。区切りの位置でだけ折るか、1 行に収めて省略する。

describe("identifierWrapSegments", () => {
  it("区切りの並びの直後で分け、連結すると元の値に戻る", () => {
    expect(identifierWrapSegments("ADMIN.DENPYO_ACTIVITY_LOG")).toEqual(["ADMIN.", "DENPYO_", "ACTIVITY_", "LOG"]);
    expect(identifierWrapSegments("SYS$TAB#1")).toEqual(["SYS$", "TAB#", "1"]);
    expect(identifierWrapSegments("server__tool_name")).toEqual(["server__", "tool_", "name"]);
    expect(identifierWrapSegments("vendor.model-70b-instruct")).toEqual(["vendor.", "model-", "70b-", "instruct"]);
    expect(identifierWrapSegments("tool:path/to/name")).toEqual(["tool:", "path/", "to/", "name"]);
    expect(identifierWrapSegments("ORDERS")).toEqual(["ORDERS"]);
    expect(identifierWrapSegments("A__B.")).toEqual(["A__", "B."]);
    expect(identifierWrapSegments("")).toEqual([""]);
    for (const value of ["ADMIN.DENPYO_ACTIVITY_LOG", "_LEADING", "TRAILING_", "A..B__C", "a-b/c:d"]) {
      expect(identifierWrapSegments(value).join("")).toBe(value);
    }
  });

  it("分ける位置は公開の区切りの一覧と同じ", () => {
    for (const delimiter of IDENTIFIER_WRAP_DELIMITERS) {
      expect(identifierWrapSegments(`a${delimiter}b`)).toEqual([`a${delimiter}`, "b"]);
    }
    expect(identifierWrapSegments("a b,c")).toEqual(["a b,c"]);
  });

  it("区切りの無い長い値・区切りの長い連続でも時間内に終わる（#1646）", () => {
    expect(identifierWrapSegments('"'.repeat(200_000))).toEqual(['"'.repeat(200_000)]);
    expect(identifierWrapSegments(`A${".".repeat(200_000)}B`)).toEqual([`A${".".repeat(200_000)}`, "B"]);
  });
});

describe("IdentifierText", () => {
  it("既定は等幅で、区切りの直後に <wbr> を挟む（列の最小の幅を縮めない break-word）", () => {
    const html = renderToStaticMarkup(<IdentifierText value="server__tool_name" className="text-fg-muted" />);
    expect(html).toBe(
      '<span data-identifier="wrap" class="font-mono [overflow-wrap:break-word] text-fg-muted">server__<wbr/>tool_<wbr/>name</span>'
    );
  });

  it("truncate は 1 行に収め、全体を title に入れる（<wbr> は挟まない）", () => {
    const html = renderToStaticMarkup(<IdentifierText value="run_0123456789abcdef" truncate data-testid="run-id" />);
    expect(html).toBe(
      '<span data-identifier="truncate" data-testid="run-id" title="run_0123456789abcdef" class="block w-0 min-w-full truncate font-mono">run_0123456789abcdef</span>'
    );
  });

  it("className で書体・大きさ・色を上書きできる", () => {
    const html = renderToStaticMarkup(<IdentifierText value="PROFILE_NAME" className="font-sans" />);
    expect(html).toContain('class="[overflow-wrap:break-word] font-sans"');
    const truncated = renderToStaticMarkup(<IdentifierText value="vendor.model" truncate className="text-xs text-fg" />);
    expect(truncated).toContain('class="block w-0 min-w-full truncate font-mono text-xs text-fg"');
  });

  it("copy を渡すと、値をコピーする行内のボタンを後ろに置く", () => {
    const html = renderToStaticMarkup(
      <IdentifierText
        value="run_0123456789abcdef"
        truncate
        copy={{ label: "実行 ID をコピー", copiedMessage: "実行 ID をコピーしました。", failedMessage: "実行 ID をコピーできませんでした。" }}
      />
    );
    expect(html).toMatch(/^<span class="flex min-w-0 items-center gap-text" data-identifier-row="">/);
    expect(html).toContain('title="run_0123456789abcdef" class="w-0 min-w-0 flex-1 truncate font-mono"');
    expect(html).toMatch(/<button[^>]*aria-label="実行 ID をコピー"/);
    expect(html).toMatch(/<button[^>]*data-copy-inline=""/);
    expect(html).toMatch(/<button[^>]*type="button"/);
  });
});

describe("名前を持つ要素の中の識別子（inAccessibleName。#6353）", () => {
  // Chromium は <wbr> の位置ごとに読み上げ名へ空白を入れる（`server__ tool_ name`）。見た目の識別子を読み上げから外し、
  // 元の値を sr-only で残す（実ブラウザの読み上げ名は NL2SQL の security-rbac.spec.ts が CDP の AX tree で確かめる）。
  it("IdentifierText は見た目の識別子を aria-hidden にし、元の値を sr-only で残す", () => {
    const html = renderToStaticMarkup(<IdentifierText value="OWNER.TABLE_NAME" inAccessibleName className="block" />);
    expect(html).toBe(
      '<span data-identifier="wrap" class="font-mono [overflow-wrap:break-word] relative block">' +
        '<span aria-hidden="true">OWNER.<wbr/>TABLE_<wbr/>NAME</span>' +
        '<span class="sr-only select-none" data-identifier-label="">OWNER.TABLE_NAME</span>' +
        "</span>"
    );
  });

  it("truncate は <wbr> を挟まないので、指定しても見せ方を変えない", () => {
    const plain = renderToStaticMarkup(<IdentifierText value="run_0123" truncate />);
    expect(renderToStaticMarkup(<IdentifierText value="run_0123" truncate inAccessibleName />)).toBe(plain);
  });

  it("IdentifierList は並びを aria-hidden にし、元の値を「, 」でつないだ 1 つの文を sr-only で残す", () => {
    const html = renderToStaticMarkup(<IdentifierList values={["rag__search", "echo"]} inAccessibleName />);
    expect(html).toBe(
      '<span class="flex min-w-0 flex-wrap gap-x-action font-mono relative">' +
        '<span class="min-w-0" aria-hidden="true"><span data-identifier="wrap" class="font-mono [overflow-wrap:break-word]">rag__<wbr/>search</span>,</span>' +
        '<span class="min-w-0" aria-hidden="true"><span data-identifier="wrap" class="font-mono [overflow-wrap:break-word]">echo</span></span>' +
        '<span class="sr-only select-none" data-identifier-label="">rag__search, echo</span>' +
        "</span>"
    );
  });
});

describe("IdentifierList", () => {
  it("識別子ごとに分け、区切りの「,」を直前の識別子から離さない", () => {
    const html = renderToStaticMarkup(<IdentifierList values={["rag__search", "echo"]} className="text-fg-muted" />);
    expect(html).toBe(
      '<span class="flex min-w-0 flex-wrap gap-x-action font-mono text-fg-muted">' +
        '<span class="min-w-0"><span data-identifier="wrap" class="font-mono [overflow-wrap:break-word]">rag__<wbr/>search</span>,</span>' +
        '<span class="min-w-0"><span data-identifier="wrap" class="font-mono [overflow-wrap:break-word]">echo</span></span>' +
        "</span>"
    );
  });
});
