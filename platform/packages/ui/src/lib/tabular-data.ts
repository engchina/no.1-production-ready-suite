/**
 * 表の形のデータの判定（#1158）。ツールの結果の JSON・回答の本文の Markdown の表から、結果の表の部品
 * （`ResultTable`。#1154 / #1178）へ渡す列と行を作る。製品に依存しない（NL2SQL の MCP の出力・Agent のツールの結果・
 * LLM の Markdown の表を同じ規則で扱う）。表とみなさない値は null を返し、画面は今の表示（JSON・本文）のまま出す。
 */

import type { ResultTableColumn } from "../components/data/result-table";

/** セルの値。null は「値が無い」（NULL）で、空の文字列と区別する。 */
export type TabularCellValue = string | number | boolean | null;

/** 列（`ResultTable` の列。`name` を表頭に出し、`type` が number 等なら右寄せ）。 */
export type TabularColumn = ResultTableColumn;

export interface TabularData {
  columns: TabularColumn[];
  /** 列の順の値の配列。 */
  rows: TabularCellValue[][];
  /** 取得の上限で打ち切った（さらに行がある）。 */
  truncated: boolean;
  /** 全体の行数（分かるときだけ）。 */
  totalRowCount: number | null;
  /** 取得にかかった時間（分かるときだけ）。 */
  elapsedMs: number | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCellValue(value: unknown): value is TabularCellValue {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function nonNegativeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** 列の指定の 1 つ（行の値の key・表頭の名前・型）。 */
interface SourceColumn {
  key: string;
  column: TabularColumn;
}

/** 列の指定（列名の文字列か `{ name, label?, type? }`）。1 つでも読めなければ null。 */
function readDeclaredColumns(value: unknown): SourceColumn[] | null {
  if (!Array.isArray(value)) return null;
  const columns: SourceColumn[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      columns.push({ key: item, column: { name: item } });
      continue;
    }
    if (isPlainObject(item) && typeof item.name === "string") {
      const label = typeof item.label === "string" && item.label.trim() ? item.label : item.name;
      const column: TabularColumn = { name: label };
      if (typeof item.type === "string" && item.type) column.type = item.type;
      columns.push({ key: item.name, column });
      continue;
    }
    return null;
  }
  return columns;
}

/** オブジェクトの行の列（出てきた順の key の和集合）。 */
function columnsFromRecords(rows: Record<string, unknown>[]): SourceColumn[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
  }
  return keys.map((key) => ({ key, column: { name: key } }));
}

/**
 * 行の値を読むオブジェクト。出どころの位置つきの行（`{ row_number, cell_range, values: { 列名: 値 } }`。
 * Agent の添付の表を読むツール。#2591）は、直下に列の key が無く `values` に入っているので `values` から読む。
 */
function rowCells(raw: Record<string, unknown>, columns: SourceColumn[]): Record<string, unknown> {
  if (isPlainObject(raw.values) && !columns.some(({ key }) => Object.hasOwn(raw, key))) return raw.values;
  return raw;
}

/**
 * 行を列の順の値の配列にする。セルが入れ子のオブジェクト・配列なら表にしない（null）。
 * 行に無い列（オブジェクトに key が無い・配列が短い）は null（値が無い）にする。
 */
function buildRows(rawRows: unknown[], columns: SourceColumn[]): TabularCellValue[][] | null {
  const rows: TabularCellValue[][] = [];
  for (const raw of rawRows) {
    let values: unknown[];
    if (Array.isArray(raw)) {
      values = columns.map((_, index) => (index < raw.length ? raw[index] : null));
    } else if (isPlainObject(raw)) {
      const cells = rowCells(raw, columns);
      values = columns.map(({ key }) => (Object.hasOwn(cells, key) ? cells[key] : null));
    } else {
      return null;
    }
    const row: TabularCellValue[] = [];
    for (const value of values) {
      if (!isCellValue(value)) return null;
      row.push(value);
    }
    rows.push(row);
  }
  return rows;
}

/** 列の情報（`column_metadata`。NL2SQL の MCP の出力）にある型を、型の無い列に足す。 */
function addColumnDataTypes(columns: SourceColumn[], metadata: unknown): void {
  if (!Array.isArray(metadata)) return;
  for (const item of metadata) {
    if (!isPlainObject(item) || typeof item.data_type !== "string" || !item.data_type) continue;
    const column = columns.find(({ key }) => key === item.name)?.column;
    if (column) column.type ??= item.data_type;
  }
}

function tabularFromRows(
  rawRows: unknown[],
  rawColumns: unknown,
  meta: Record<string, unknown>
): TabularData | null {
  const declared = rawColumns === undefined ? null : readDeclaredColumns(rawColumns);
  if (rawColumns !== undefined && declared === null) return null;
  let columns = declared;
  if (!columns || columns.length === 0) {
    // 列の指定が無いときは、オブジェクトの行の key から列を作る（行が無ければ列も分からないので表にしない）。
    if (rawRows.length === 0 || !rawRows.every(isPlainObject)) return null;
    columns = columnsFromRecords(rawRows as Record<string, unknown>[]);
  }
  if (columns.length === 0) return null;
  addColumnDataTypes(columns, meta.column_metadata);
  const rows = buildRows(rawRows, columns);
  if (!rows) return null;
  return {
    columns: columns.map(({ column }) => column),
    rows,
    truncated: meta.truncated === true || meta.has_more === true,
    totalRowCount:
      nonNegativeNumber(meta.total) ?? nonNegativeNumber(meta.total_row_count) ?? nonNegativeNumber(meta.row_count),
    elapsedMs: nonNegativeNumber(meta.elapsed_ms),
  };
}

/**
 * JSON の値が表の形なら列と行にする。表とみなす形:
 * - `{ columns, rows }`（`columns` は列名の文字列か `{ name, label?, type? }` の配列、`rows` はオブジェクトか
 *   配列の配列。列の指定があれば 0 行も表。値を `values` に入れた出どころの位置つきの行も読む）
 * - `{ rows }`（オブジェクトの配列。1 行以上）
 * - オブジェクトの配列（1 行以上）
 * セルは文字列・数値・真偽値・null だけ。入れ子のオブジェクト・配列を持つ値は表にしない（null）。
 * `truncated` / `has_more`（打ち切り）・`total` / `row_count`（全体の行数）・`elapsed_ms`（所要時間）があれば添える。
 */
export function toTabularData(value: unknown): TabularData | null {
  if (Array.isArray(value)) return tabularFromRows(value, undefined, {});
  if (!isPlainObject(value) || !Array.isArray(value.rows)) return null;
  return tabularFromRows(value.rows, value.columns, value);
}

export type MarkdownTableSegment =
  | { kind: "text"; text: string }
  | {
      kind: "table";
      data: TabularData;
      /** 原文の行のセル（区切りの行があれば先頭が表頭。列の番号・足りないセルを足さず、多いセルも捨てない）。 */
      sourceRows: string[][];
    };

export interface SplitMarkdownTablesOptions {
  /**
   * 区切りの行の無い `| A | B |` の行の並び（両端が `|` の 2 行以上で、セルが 2 つ以上の行を含む）も表にする
   * （#4734。文書の表から行を切り出した本文）。どの行が表頭か分からないのですべて本文の行にし、列の名前は番号に
   * する（Markdown の表の空の表頭と同じ）。判定は行の形だけで、語を見ない。
   */
  headerlessRows?: boolean;
}

const FENCE = /^\s*(```|~~~)/;
const SEPARATOR_CELL = /^\s*:?-+:?\s*$/;

/** Markdown の表の行のセル（先頭・末尾の `|` を除き、`\|` 以外の `|` で分ける）。 */
function sourceTableRow(line: string): { text: string; range: [number, number] }[] {
  let first = line.length - line.trimStart().length;
  let end = line.trimEnd().length;
  if (line[first] === "|") first++;
  if (line[end - 1] === "|" && line[end - 2] !== "\\") end--;
  const points: number[] = [0];
  let unit = 0, point = 0;
  for (const character of line) { unit += character.length; points[unit] = ++point; }
  const cells: { text: string; range: [number, number] }[] = [];
  const body = line.slice(first,end);
  const separator = /(?<!\\)\|/g;
  let start = 0;
  const append = (stop: number) => {
    const raw = body.slice(start,stop);
    const left = raw.length - raw.trimStart().length;
    const right = Math.max(left,raw.trimEnd().length);
    cells.push({text:cleanMarkdownCell(raw),range:[points[first+start+left],points[first+start+right]]});
  };
  for (let match = separator.exec(body); match; match = separator.exec(body)) {
    append(match.index); start = match.index + 1;
  }
  append(body.length);
  return cells;
}

function splitTableRow(line: string): string[] {
  return sourceTableRow(line).map(cell => cell.text);
}

/** 解析器が表と宣言した本文だけを読み、元文字列のcodepoint範囲を保持する。曖昧な断片は表にしない。 */
export function sourcePipeTable(text: string): {text:string; range:[number,number]}[][] | null {
  let offset=0;
  const lines=text.split("\n").map(line=>{const item={line,offset};offset+=Array.from(line).length+1;return item;});
  while(lines.length && !lines[0].line.trim()) lines.shift();
  while(lines.length && !lines.at(-1)!.line.trim()) lines.pop();
  if(lines.length<2 || lines.some(item=>FENCE.test(item.line))) return null;
  const width=splitTableRow(lines[0].line).length;
  const separated=isSeparatorRow(lines[1].line,width);
  if(!separated && !lines.every(item=>isHeaderlessRow(item.line))) return null;
  if(width<1 || lines.some(item=>!isTableRowLine(item.line))) return null;
  const rows=lines.filter((_,i)=>!separated || i!==1).map(({line,offset})=>sourceTableRow(line).map(cell=>({text:cell.text,range:[cell.range[0]+offset,cell.range[1]+offset] as [number,number]})));
  return rows.length>=2 && rows.every(row=>row.length===width) ? rows : null;
}

/** セルの強調・コードの記号を除く（表の値として読む）。 */
function cleanMarkdownCell(cell: string): string {
  return cell
    .trim()
    .replace(/\\\|/g, "|")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}

function isSeparatorRow(line: string, columnCount: number): boolean {
  if (!line.includes("-")) return false;
  const cells = splitTableRow(line);
  return cells.length === columnCount && cells.every((cell) => SEPARATOR_CELL.test(cell));
}

const NUMERIC_TEXT = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;

function isNumericTextColumn(rows: TabularCellValue[][], index: number): boolean {
  let seen = false;
  for (const row of rows) {
    const value = row[index];
    if (value === "" || value === null) continue;
    if (typeof value !== "string" || !NUMERIC_TEXT.test(value)) return false;
    seen = true;
  }
  return seen;
}

function isTableRowLine(line: string): boolean {
  return line.trim() !== "" && line.includes("|") && !FENCE.test(line);
}

function isSeparatorLike(cells: string[]): boolean {
  return cells.every((cell) => SEPARATOR_CELL.test(cell));
}

/** 区切りの行の無い表の行（両端が `|` の行）。区切りの形の行は表の行にしない。 */
function isHeaderlessRow(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 2 || !trimmed.startsWith("|") || !trimmed.endsWith("|") || trimmed.endsWith("\\|")) return false;
  return !isSeparatorLike(splitTableRow(trimmed));
}

/** `start` の行から続く区切りの行の無い表の行（表にならなければ null）。次の行が区切りの行なら、そこは Markdown の表の表頭なので含めない。 */
function headerlessRowsAt(lines: string[], start: number): { rows: string[][]; width: number; end: number } | null {
  const rows: string[][] = [];
  let cursor = start;
  while (cursor < lines.length && isHeaderlessRow(lines[cursor])) {
    const cells = splitTableRow(lines[cursor]);
    const next = lines[cursor + 1];
    if (next !== undefined && isSeparatorRow(next, cells.length)) break;
    rows.push(cells);
    cursor += 1;
  }
  const width = Math.max(0, ...rows.map((row) => row.length));
  return rows.length >= 2 && width >= 2 ? { rows, width, end: cursor } : null;
}

function tableSegment(header: string[], rows: TabularCellValue[][], sourceRows: string[][]): MarkdownTableSegment {
  return {
    kind: "table",
    sourceRows,
    data: {
      columns: header.map((name, cellIndex) => {
        const column: TabularColumn = { name: name || String(cellIndex + 1) };
        // Markdown のセルは文字列。値がすべて数（桁区切り・小数・% を含む）の列は数値の列として右寄せにする。
        if (isNumericTextColumn(rows, cellIndex)) column.type = "number";
        return column;
      }),
      rows,
      truncated: false,
      totalRowCount: null,
      elapsedMs: null,
    },
  };
}

/**
 * 本文を Markdown の表（GFM: 表頭の行・区切りの行・本文の行）とそれ以外の文に分ける。
 * コードブロック（``` / ~~~）の中の表は表にしない。表が無ければ本文 1 つの配列を返す。
 * 表の本文の行でセルが足りない列は空の文字列（Markdown の表に NULL は無い）、多いセルは捨てる。
 */
export function splitMarkdownTables(text: string, options: SplitMarkdownTablesOptions = {}): MarkdownTableSegment[] {
  const lines = text.split("\n");
  const segments: MarkdownTableSegment[] = [];
  let buffer: string[] = [];
  let inFence = false;
  const flushText = () => {
    const joined = buffer.join("\n");
    buffer = [];
    if (joined.trim()) segments.push({ kind: "text", text: joined });
  };
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (FENCE.test(line)) {
      inFence = !inFence;
      buffer.push(line);
      index += 1;
      continue;
    }
    const next = lines[index + 1];
    if (!inFence && next !== undefined && isTableRowLine(line)) {
      const header = splitTableRow(line);
      if (isSeparatorRow(next, header.length)) {
        const sourceRows = [header];
        let cursor = index + 2;
        while (cursor < lines.length && isTableRowLine(lines[cursor])) {
          sourceRows.push(splitTableRow(lines[cursor]));
          cursor += 1;
        }
        const rows = sourceRows.slice(1).map((cells) => header.map((_, cellIndex) => cells[cellIndex] ?? ""));
        flushText();
        segments.push(tableSegment(header, rows, sourceRows));
        index = cursor;
        continue;
      }
    }
    if (!inFence && options.headerlessRows) {
      const found = headerlessRowsAt(lines, index);
      if (found) {
        const rows = found.rows.map((cells) => Array.from({ length: found.width }, (_, cell) => cells[cell] ?? ""));
        flushText();
        segments.push(tableSegment(Array.from({ length: found.width }, () => ""), rows, found.rows));
        index = found.end;
        continue;
      }
    }
    buffer.push(line);
    index += 1;
  }
  flushText();
  return segments;
}

/** 本文に表（`splitMarkdownTables` の表）があるか。 */
export function hasMarkdownTable(text: string, options?: SplitMarkdownTablesOptions): boolean {
  return text.includes("|") && splitMarkdownTables(text, options).some((segment) => segment.kind === "table");
}
