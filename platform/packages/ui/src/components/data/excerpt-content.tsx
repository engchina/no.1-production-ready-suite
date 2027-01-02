import { useMemo } from "react";
import { sourceTableHighlightLabels } from "../document-preview/labels";
import { CodepointHighlight } from "../document-preview/codepoint-highlight";

import { resolveContentLang } from "../../lib/content-lang";
import { cn } from "../../lib/utils";
import { parseExcerpt, type ExcerptBlock, type ExcerptTableCell } from "../../lib/excerpt-text";
import { DataTable, type DataTableColumn } from "./data-table";

const highlightLabels = sourceTableHighlightLabels();

export interface ExcerptContentProps {
  /** 抜粋・chunk の本文（HTML の表・`<br>`・Markdown の表を含んでよい。HTML として注入しない）。 */
  text: string;
  /** 元文字列のcodepoint範囲。対応するセル全体を強調する。 */
  highlights?: readonly [number, number][];
  /** 解析済みの表だけ縦線表現も読み取る。 */
  contentKind?: "text" | "table";
  /** 外枠の追加 class（文字の大きさ・色は呼び出し側）。 */
  className?: string;
  /** 表の読み上げの名前。 */
  tableLabel?: string;
  /** 本文の言語（#3335。`resolveContentLang`）。渡さなければ本文から判定し、`null` なら `lang` を付けない。 */
  lang?: string | null;
  testId?: string;
}

/**
 * 抜粋の全文の表示（#2387）。本文は改行を保って出し、文書の表（HTML の `<table>` と Markdown の表。#7682）は
 * 共通の `DataTable` で表にする。強調する範囲（`highlights`）があるときは、文字の位置を保つため Markdown の表を読まない
 * （`contentKind="table"` の本文は除く）。3 行に畳む表示は {@link excerptDisplayText}（表は「セル / セル」の行）を使う。本文の言語の `lang`（#3335）は本文の段落・
 * 表の題・セルにだけ付け、表の読み上げの名前（`tableLabel`。部品の文言）は画面の言語のまま（#3349）。
 */
export function ExcerptContent({ text, highlights, contentKind, className, tableLabel = "抜粋の表", lang, testId }: ExcerptContentProps) {
  const validHighlights = useMemo(() => {
    const length = Array.from(text).length;
    return highlights?.filter(([start,end]) => Number.isInteger(start) && Number.isInteger(end) && 0 <= start && start < end && end <= length);
  }, [text, highlights]);
  const blocks = useMemo(() => {
    const parsed=parseExcerpt(text, {trackSourceRanges:Boolean(validHighlights?.length),tableText:contentKind==="table",markdownTables:contentKind!=="table" && !validHighlights?.length});
    return contentKind==="table" && !parsed.some(block=>block.kind==="table") ? [{kind:"text" as const,text}] : parsed;
  }, [text, validHighlights, contentKind]);
  const table = blocks.some(block=>block.kind==="table");
  const contentLang = useMemo(() => resolveContentLang(lang, text), [lang, text]);
  return (
    <div className={cn("min-w-0 space-y-action", className)} data-testid={testId}>
      {contentKind==="table" && validHighlights?.length ? <p className="text-xs text-fg-muted">{table ? highlightLabels.cells : highlightLabels.text}</p> : null}
      {blocks.map((block, index) =>
        block.kind === "text" ? (
          <p key={index} className="whitespace-pre-wrap break-words" lang={contentLang}>
            {contentKind==="table" && block.text===text ? <CodepointHighlight text={block.text} ranges={validHighlights ?? []}/> : block.text}
          </p>
        ) : (
          <ExcerptTable key={index} block={block} label={tableLabel} lang={contentLang} highlights={validHighlights} />
        )
      )}
    </div>
  );
}

function highlightedText(text: string, sourceRanges: readonly [number, number][] | undefined, highlights: readonly [number, number][] | undefined) {
  const marked = text && sourceRanges?.some(([a,b]) => highlights?.some(([start,end]) => Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && Math.max(a,start) < Math.min(b,end)));
  return marked ? <CodepointHighlight text={text} ranges={[[0,Array.from(text).length]]}/> : text;
}

type TableRow = { key: number; cells: ExcerptTableCell[] };

function ExcerptTable({
  block,
  label,
  lang,
  highlights,
}: {
  block: Extract<ExcerptBlock, { kind: "table" }>;
  label: string;
  lang: string | undefined;
  highlights?: readonly [number, number][];
}) {
  const [head, ...body] = block.rows;
  // 1 行だけの表は見出しと区別できないので、行の文字にする。
  if (!head || body.length === 0) {
    return (
      <p className="whitespace-pre-wrap break-words" lang={lang}>
        {block.caption ? <>{highlightedText(block.caption,block.captionSourceRanges,highlights)}{head?.length ? "\n" : null}</> : null}
        {head?.map((cell,index)=><span key={index}>{index ? " / " : ""}{highlightedText(cell.text,cell.sourceRanges,highlights)}</span>)}
      </p>
    );
  }
  // 見出しの行（`<th>`・`<thead>`）が無い表も、文書の表は先頭の行が項目名のことが多いので先頭の行を見出しにする。
  const columns: DataTableColumn<TableRow>[] = head.map((cell, column) => ({
    key: `c${column}`,
    header: <span lang={lang}>{highlightedText(cell.text,cell.sourceRanges,highlights)}</span>,
    render: (row) => <span lang={lang}>{highlightedText(row.cells[column]?.text ?? "",row.cells[column]?.sourceRanges,highlights)}</span>,
    className: "min-w-24 whitespace-pre-wrap break-words align-top",
    headerClassName: "min-w-24 whitespace-pre-wrap break-words align-bottom",
  }));
  const rows: TableRow[] = body.map((cells, index) => ({ key: index, cells }));
  return (
    <figure className="min-w-0 space-y-text" data-testid="excerpt-table">
      {block.caption ? (
        <figcaption className="text-xs text-fg-muted" lang={lang}>
          {highlightedText(block.caption,block.captionSourceRanges,highlights)}
        </figcaption>
      ) : null}
      <DataTable columns={columns} rows={rows} getRowKey={(row) => row.key} dense horizontalScroll ariaLabel={block.caption || label} />
    </figure>
  );
}
