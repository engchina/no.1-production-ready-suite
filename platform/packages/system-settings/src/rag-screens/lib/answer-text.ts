import { normalizeForMatch } from "@production-ready/ui";
import type { RetrievedChunk } from "./api";
import { integerMetadataValue } from "./table-cell-focus";

/**
 * 回答本文の構成（#651）。回答エンジン（rag_engine の `grounded.render()`）は本文を決まった書式で組み立てる:
 * 要約の段落、節の見出し（「資料により確認できた事項」「操作手順（機能名）」など）、「・」か「N. 」で始まる説明、
 * 説明の直後の「根拠：ファイル名 p.N」の行。画面はこの書式で節・説明・根拠に分けて出す。
 * 書式の見出しが 1 つも無い本文（根拠不足の案内など）は null（そのままの文字列で出す）。
 */

export type AnswerTextEntry =
  /** `citationLines` は各根拠の行が本文の何番目（1 始まり）の「根拠：」の行か（#1330）。 */
  /**
   * `reasoning` は「資料をもとに導いた結論」の項目の説明（「当てはめ：」の後ろから最初の根拠の行の前まで。#4393）。
   * 説明は Markdown（段落・箇条書き・コードの囲み）を含むことがあるので、行の書式で分けずに原文の改行のまま持つ。
   */
  | { kind: "item"; text: string; citations: string[]; citationLines: number[]; details?: string[]; reasoning?: string }
  | { kind: "text"; text: string; citations?: string[]; citationLines?: number[] };

export type AnswerTextBlock =
  /**
   * 節の前の段落。`citations` は段落の直後の「根拠：」の行（全文の回答の段落の出典行と、回答エンジンが冒頭の回答の
   * 表の下に出す行ごとの出典行。#4812）と、その本文の何番目の行か（`citationLines`）。画面はこの行に回答全体の通し番号を
   * 付ける（#5489）。
   */
  | { kind: "paragraph"; text: string; citations?: string[]; citationLines?: number[] }
  | { kind: "section"; title: string; ordered: boolean; entries: AnswerTextEntry[] };

// rag_engine の grounded.py の RULES_SECTION_TITLE / QUOTE_ONLY_LABEL / GAPS_SECTION_TITLE /
// UNVERIFIED_SECTION_TITLE / CONFIRMATIONS_SECTION_TITLE と手順の見出し。「参考情報」の直下の
// 固定の説明（QUOTE_ONLY_NOTE）は箇条でないので、節の中の文として出す。
// 後ろの 3 つは #2040 より前に保存した回答の見出し（見出しが読めないと、参考の原文が手順の節に混ざって見えるため）。
const SECTION_TITLE = new RegExp(
  "^(?:" +
    [
      "資料により確認できた事項",
      "資料をもとに導いた結論",
      "質問の条件への当てはめ",
      "業務ガイドの案内",
      "質問.{1,12}?：.+",
      "参考情報",
      "資料から確認できなかった事項",
      "資料の読み込みに関する補足",
      "回答に未反映の関連章節",
      "回答時間の上限により省略した処理",
      "回答を確定するために確認すること",
      "(?:操作|確認)手順(?:（.+）)?",
      "確認できる内容",
      "資料の記載（今回への適用は未確認）",
      "資料からは確認できない点",
    ].join("|") +
    ")$",
);
const CITATION = /^根拠：/;
// rag_engine の applications.py の REASONING_LABEL（結論の説明の行の先頭）。
export const REASONING_LABEL = "当てはめ：";
const BULLET = /^・/;
const NUMBERED = /^\d+\.\s/;
const FENCE = /^(?:```|~~~)/;

export type AnswerFormat = Readonly<Record<string, string>>;

/** 生成時に保存した表示形式。現在の言語設定は参照しない。 */
export function answerFormat(diagnostics: unknown): AnswerFormat | undefined {
  if (!diagnostics || typeof diagnostics !== "object") return undefined;
  const value = (diagnostics as Record<string, unknown>).answer_format;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function escapePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function templatePattern(template: string, values: Record<string, string>): string {
  return template.split(/(\{\w+\})/).map((part) =>
    part.startsWith("{") && part.endsWith("}")
      ? (values[part.slice(1, -1)] ?? ".+?")
      : escapePattern(part)
  ).join("");
}

/** 回答エンジンの節の見出しの行か。 */
function sectionTitle(line: string, format?: AnswerFormat): boolean {
  if (SECTION_TITLE.test(line)) return true;
  if (!format) return false;
  if (Object.entries(format).some(([key, value]) => key.endsWith("_section") && value === line)) return true;
  return [format.operation_steps_heading, format.confirmation_steps_heading].some((heading) =>
    heading && (line === heading || new RegExp("^" + templatePattern(
      format.steps_heading_template ?? "{heading}（{title}）", { heading: escapePattern(heading), title: ".+" }
    ) + "$").test(line))
  ) || Boolean(format.subquestion_heading_template && new RegExp("^" + templatePattern(
    format.subquestion_heading_template, { label: ".+?", text: ".+" }
  ) + "$").test(line));
}

/** 段落の行に共通する字下げと前後の空行を除く（入れ子の箇条書き・コードの字下げの差は残す）。 */
function dedent(lines: readonly string[]): string {
  const widths = lines.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length);
  const width = Math.min(...widths);
  return lines.map((line) => line.slice(width)).join("\n").trim();
}

function nextNonEmptyLine(lines: readonly string[], start: number): string | undefined {
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line) return line;
  }
  return undefined;
}

export function parseAnswerText(text: string, format?: AnswerFormat): AnswerTextBlock[] | null {
  const lines = text.split("\n");
  const citation = format?.citation_prefix ? new RegExp("^" + escapePattern(format.citation_prefix)) : CITATION;
  const bullet = format?.item_bullet ? new RegExp("^" + escapePattern(format.item_bullet)) : BULLET;
  if (!lines.some((line) => sectionTitle(line.trim(), format) || citation.test(line.trim()))) return null;
  const blocks: AnswerTextBlock[] = [];
  let section: Extract<AnswerTextBlock, { kind: "section" }> | null = null;
  let paragraph: string[] = [];
  // 通常の段落（表の直後、節の箇条書きに属さない文、単独の根拠の行も含む）に付く根拠。
  let paragraphCitations: { line: string; ordinal: number }[] = [];
  // 本文の「根拠：」の行の順番（1 始まり）。回答エンジンが出典行ごとの根拠に付ける番号と同じ数え方（#1330）。
  let citationOrdinal = 0;
  const isApplication = () => Boolean(section && [format?.applications_section, "資料をもとに導いた結論", "質問の条件への当てはめ"].includes(section.title));
  const flushParagraph = () => {
    const joined = dedent(paragraph);
    const cited = paragraphCitations;
    paragraph = [];
    paragraphCitations = [];
    if (!joined && !cited.length) return;
    const sources = cited.length ? {
      citations: cited.map((entry) => entry.line),
      citationLines: cited.map((entry) => entry.ordinal),
    } : {};
    const last = section?.entries[section.entries.length - 1];
    if (isApplication() && last?.kind === "item") (last.details ??= []).push(joined);
    else if (section) section.entries.push({ kind: "text", text: joined, ...sources });
    else blocks.push({ kind: "paragraph", text: joined, ...sources });
  };
  // 結論の説明（#4393）を集めている項目。根拠の行（回答エンジンは説明の後に必ず根拠の行を置く）か節の見出しで閉じる。
  let reasoning: { entry: Extract<AnswerTextEntry, { kind: "item" }>; lines: string[] } | null = null;
  // 本文の続きの行を受ける項目（#4632）。回答エンジンは項目の文の改行（隣り合う表の行をまとめた引用など）をそのまま
  // 出すので、項目の直後の行は空行（後ろが表の行のときを除く。#4734）・箇条書き・節の見出し・根拠の行で区切られるまで
  // 項目の本文の続きにする。
  // 区切りは書式の印だけで決める。結論の節の項目は説明の行を details に分けるので受けない。
  let continued: Extract<AnswerTextEntry, { kind: "item" }> | null = null;
  const closeReasoning = () => {
    if (!reasoning) return;
    const value = reasoning.lines.join("\n").trim();
    if (value) reasoning.entry.reasoning = value;
    reasoning = null;
  };
  // 節の前の本文のコードの囲みの中か。中の空行・箇条書き・根拠の行の形の行では区切らない（#7758）。
  let fenced = false;
  for (const [lineIndex, raw] of lines.entries()) {
    const line = raw.trim();
    const fence = !section && FENCE.test(line);
    if (fenced || (fence && lines.slice(lineIndex + 1).some((next) => FENCE.test(next.trim())))) {
      if (paragraphCitations.length) flushParagraph();
      if (fence) fenced = !fenced;
      // 番号は backend と同じく、本文のすべての根拠の行で数える。
      if (citation.test(line)) citationOrdinal += 1;
      paragraph.push(raw.trimEnd());
      continue;
    }
    const item: Extract<AnswerTextEntry, { kind: "item" }> | null = continued;
    continued = null;
    if (item && !line && nextNonEmptyLine(lines, lineIndex + 1)?.startsWith("|")) {
      // 項目の直後の空行の後ろが表の行なら、表も項目の続きにする（#4734。後ろの根拠の行を項目に残す）。判定は行の形だけ。
      continued = item;
      continue;
    }
    if (reasoning) {
      if (!citation.test(line) && !sectionTitle(line, format)) {
        reasoning.lines.push(raw.trimEnd());
        continue;
      }
      closeReasoning();
    }
    const current = section?.entries[section.entries.length - 1];
    if (isApplication() && current?.kind === "item" && line.startsWith(REASONING_LABEL)) {
      flushParagraph();
      reasoning = { entry: current, lines: [line.slice(REASONING_LABEL.length)] };
      continue;
    }
    if (!line) {
      flushParagraph();
      continue;
    }
    if (citation.test(line)) citationOrdinal += 1;
    if (sectionTitle(line, format)) {
      flushParagraph();
      section = { kind: "section", title: line, ordered: true, entries: [] };
      blocks.push(section);
      continue;
    }
    if (section && (bullet.test(line) || NUMBERED.test(line))) {
      flushParagraph();
      if (!NUMBERED.test(line)) section.ordered = false;
      const entry: Extract<AnswerTextEntry, { kind: "item" }> = {
        kind: "item",
        text: line.replace(bullet, "").replace(NUMBERED, ""),
        citations: [],
        citationLines: [],
      };
      section.entries.push(entry);
      if (!isApplication()) continued = entry;
      continue;
    }
    if (item && !citation.test(line)) {
      item.text += "\n" + line;
      continued = item;
      continue;
    }
    if (citation.test(line)) {
      if (isApplication() && current?.kind === "item") flushParagraph();
      if (current?.kind === "item" && paragraph.length === 0) {
        current.citations.push(line);
        current.citationLines.push(citationOrdinal);
      } else {
        paragraphCitations.push({ line, ordinal: citationOrdinal });
      }
      continue;
    }
    if (paragraphCitations.length) flushParagraph();
    // 入れ子の箇条書きの字下げを残す（節の中の文は、行の中の Markdown だけを描くので要らない）。
    paragraph.push(section ? line : raw.trimEnd());
  }
  closeReasoning();
  flushParagraph();
  for (const block of blocks) {
    if (block.kind === "section" && !block.entries.some((entry) => entry.kind === "item")) {
      block.ordered = false;
    }
  }
  return blocks;
}

/**
 * 根拠の行（「根拠：ファイル名 p.N」、表計算は「根拠：ファイル名 シート「名前」A3:D6」。rag_engine の
 * grounded.py の `_citation`）のファイル名と頁・シート・行（#657 / #1224）。
 */
export interface AnswerCitationRef {
  fileName: string;
  page: number | null;
  pageEnd?: number;
  pageRanges?: readonly (readonly [number, number])[];
  /** 表計算のシート名（#1224）。頁の根拠では null。 */
  sheet?: string | null;
  /** シートの行の範囲（セル範囲から読む）。 */
  rowStart?: number | null;
  rowEnd?: number | null;
}

const CITATION_LINE = /^根拠：(.+?)(?:\s+p\.([0-9]*(?:[-–][0-9]+)?(?:\s*,\s*[0-9]+(?:[-–][0-9]+)?)*)?)?$/;
const SHEET_CITATION_LINE = /^根拠：(.+?)\s+シート「(.+)」(?:[A-Z]+(\d+):[A-Z]+(\d+))?$/;

/**
 * 根拠の行のファイル名の後ろの位置（「p.3」「シート「名前」A3:D6」）。押せる根拠の行で長いファイル名を省略しても、
 * 位置は省略せずに出すのに使う（#3353）。ファイル名が読めない・位置が無いときは undefined。
 */
export function citationLocation(line: string, fileName: string | null | undefined): string | undefined {
  if (!fileName) return undefined;
  const value = line.trim();
  const at = value.lastIndexOf(fileName);
  if (at < 0) return undefined;
  return value.slice(at + fileName.length).trim() || undefined;
}

export function parseCitationLine(line: string, format?: AnswerFormat): AnswerCitationRef | null {
  if (format?.citation_prefix) {
    const value = line.trim();
    if (!value.startsWith(format.citation_prefix)) return null;
    const body = value.slice(format.citation_prefix.length);
    const sheetPattern = templatePattern(format.sheet_location ?? 'シート「{sheet}」{cell_range}', {
      sheet: "(?<sheet>.+)", cell_range: "(?<cells>[A-Z]+[0-9]+:[A-Z]+[0-9]+)?",
    });
    const sheet = new RegExp("^(?<file>.+?)\\s+" + sheetPattern + "$").exec(body)?.groups;
    if (sheet) {
      const rows = sheet.cells?.match(/[0-9]+/g);
      return { fileName: sheet.file.trim(), page: null, sheet: sheet.sheet,
        rowStart: rows?.[0] ? Number(rows[0]) : null, rowEnd: rows?.[1] ? Number(rows[1]) : null };
    }
    const pagePattern = templatePattern(format.page_location ?? "p.{page}", { page: "(?<page>[0-9]*(?:[-–][0-9]+)?(?:\\s*,\\s*[0-9]+(?:[-–][0-9]+)?)*)" });
    const page = new RegExp("^(?<file>.+?)\\s+" + pagePattern + "$").exec(body)?.groups;
    if (page) return { fileName: page.file.trim(), ...parseCitationPages(page.page ?? "") };
    // 頁の無い原本の場所（最下位の見出しと原本の行の範囲。backend の answer_labels.lines。#5450）。
    const section = templatePattern(format.section_location ?? "「{title}」", { title: ".+" });
    const lines = templatePattern(format.line_location ?? "{lines} 行目", {
      lines: "(?:" + templatePattern(format.line_range ?? "{start}〜{end}", { start: "[0-9]+", end: "[0-9]+" }) + "|[0-9]+)",
    });
    const located = new RegExp("^(?<file>.+?)\\s+(?:(?:" + section + ")(?:" + lines + ")?|" + lines + ")$").exec(body)?.groups;
    if (located) return { fileName: located.file.trim(), page: null };
    return body.trim() ? { fileName: body.trim(), page: null } : null;
  }
  const trimmed = line.trim();
  const sheet = SHEET_CITATION_LINE.exec(trimmed);
  if (sheet) {
    const fileName = sheet[1].trim();
    if (!fileName) return null;
    return {
      fileName,
      page: null,
      sheet: sheet[2],
      rowStart: sheet[3] ? Number(sheet[3]) : null,
      rowEnd: sheet[4] ? Number(sheet[4]) : null,
    };
  }
  const match = CITATION_LINE.exec(trimmed);
  if (!match) return null;
  const fileName = match[1].trim();
  if (!fileName) return null;
  return { fileName, ...parseCitationPages(match[2] ?? "") };
}

function parseCitationPages(value: string): Pick<AnswerCitationRef, "page" | "pageEnd" | "pageRanges"> {
  if (!value) return { page: null };
  const ranges: [number, number][] = [];
  for (const part of value.split(/\s*,\s*/)) {
    const [start, end = start] = part.split(/[-–]/).map(Number);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end < start) return { page: null };
    ranges.push([start, end]);
  }
  return { page: ranges[0][0],
    ...(ranges.length === 1 && ranges[0][1] > ranges[0][0] ? { pageEnd: ranges[0][1] } : {}),
    ...(ranges.length > 1 ? { pageRanges: ranges } : {}),
  };
}

/** 保存済み本文は書き換えず、結び付いた根拠の確定範囲を引用ラベルに表示する。 */
export function displayCitationLine(
  line: string, ref: AnswerCitationRef | null, chunk: RetrievedChunk, ordinal?: number, format?: AnswerFormat,
): string {
  if (!ref || ref.page == null || ref.sheet || normalizedFileName(ref.fileName) !== normalizedFileName(chunk.file_name ?? "")) return line;
  const [chunkStart, chunkEnd] = chunkPages(chunk);
  const stored = chunk.metadata.answer_citation_page_ranges;
  let ranges: (readonly [number, number])[] = Array.isArray(stored) ? stored.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item) || item.line !== ordinal) return [];
    const start = integerMetadataValue(item.page_start), end = integerMetadataValue(item.page_end);
    return start != null && end != null && start > 0 && start <= end && start <= chunkEnd && end >= chunkStart
      ? [[Math.max(start, chunkStart), Math.min(end, chunkEnd)] as const] : [];
  }) : [];
  if (!ranges.length) {
    // 終頁を持たない旧本文の先頭頁は、引用した子全体の先頭であり単頁確定とは限らない。
    ranges = ref.pageRanges ? [...ref.pageRanges] : [[ref.page,
      ref.pageEnd ?? (ref.page === chunkStart && chunk.metadata.answer_citation_provenance === PROVENANCE_CHILD ? chunkEnd : ref.page)]];
  }
  const regions = chunk.metadata.display_regions;
  const pages = Array.isArray(regions) ? [...new Set(regions.flatMap((region) => {
    const page = region && typeof region === "object" && !Array.isArray(region) ? integerMetadataValue(region.page) : null;
    return page != null && ranges.some(([start, end]) => start <= page && page <= end) ? [page] : [];
  }))].sort((a, b) => a - b) : [];
  if (pages.length) {
    ranges = [];
    for (const page of pages) {
      const previous = ranges[ranges.length - 1];
      if (previous && previous[1] + 1 === page) ranges[ranges.length - 1] = [previous[0], page];
      else ranges.push([page, page]);
    }
  }
  const display = ranges.map(([start, end]) => start === end ? String(start) : `${start}-${end}`).join(",");
  const location = (format?.page_location ?? "p.{page}").replace("{page}", display);
  const at = line.lastIndexOf(ref.fileName);
  return at < 0 ? line : `${line.slice(0, at + ref.fileName.length)} ${location}`;
}

function normalizedFileName(value: string): string {
  return normalizeForMatch(value);
}

function chunkPages(chunk: RetrievedChunk): [number, number] {
  // backend の _stored_child と同じ頁（page_start、無ければ page_number、どちらも無ければ 1）。
  const start =
    integerMetadataValue(chunk.metadata.page_start) ??
    integerMetadataValue(chunk.metadata.page_number) ??
    1;
  const end = integerMetadataValue(chunk.metadata.page_end) ?? start;
  return [start, Math.max(start, end)];
}

/**
 * 根拠の行に当たる引用の位置（#657）。同じファイルのうち、頁の範囲に入る引用を順位の順に選び、無ければ
 * 頁の近い引用にする。同じファイルの引用が無ければ -1（押せる見た目にしない）。
 */
export function matchCitation(ref: AnswerCitationRef, citations: readonly RetrievedChunk[]): number {
  const target = normalizedFileName(ref.fileName);
  const candidates = citations
    .map((chunk, index) => ({ chunk, index }))
    .filter(({ chunk }) => normalizedFileName(chunk.file_name ?? "") === target);
  if (!candidates.length) return -1;
  if (ref.sheet) return matchSheetCitation(ref, candidates);
  const page = ref.page;
  if (page == null) return candidates[0].index;
  let best = candidates[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const [start, end] = chunkPages(candidate.chunk);
    const ranges = ref.pageRanges ?? [[page, ref.pageEnd ?? page]];
    const distance = Math.min(...ranges.map(([first, last]) => last < start ? start - last : first > end ? first - end : 0));
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best.index;
}

/** 表計算の根拠の行に当たる引用（同じシートで、行の範囲が重なる引用を順位の順に。#1224）。 */
function matchSheetCitation(
  ref: AnswerCitationRef,
  candidates: { chunk: RetrievedChunk; index: number }[]
): number {
  const sameSheet = candidates.filter(({ chunk }) => chunk.metadata.sheet_name === ref.sheet);
  if (!sameSheet.length) return candidates[0].index;
  const start = ref.rowStart ?? null;
  const end = ref.rowEnd ?? start;
  if (start == null || end == null) return sameSheet[0].index;
  const overlapping = sameSheet.find(({ chunk }) => {
    const chunkStart = integerMetadataValue(chunk.metadata.row_start);
    const chunkEnd = integerMetadataValue(chunk.metadata.row_end) ?? chunkStart;
    return chunkStart != null && chunkEnd != null && chunkStart <= end && start <= chunkEnd;
  });
  return (overlapping ?? sameSheet[0]).index;
}

/**
 * 本文の根拠の行が開く引用の位置の決まり方（#2710）。`exact` は行の主張を支える箇所と確定した引用。
 * `unresolved` は確定できない引用で、`candidates` は候補の引用の位置（引用の並び順）。`reason` は
 * `candidates`（回答エンジンが候補として残した）か `legacy`（行と箇所の対応を持たない・以前の回答の記録で、
 * 同じ文書・頁の箇所が複数ある）。
 */
export type CitationPosition =
  | { kind: "exact" }
  | { kind: "unresolved"; reason: "candidates" | "legacy"; candidates: number[] };

export interface CitationTarget {
  /** 開く引用の位置（`citations` の index）。 */
  index: number;
  position: CitationPosition;
}

// 回答エンジンが出典行の主張を支える子と確定した番号の印（backend の ANSWER_CITATION_PROVENANCE_CHILD。#2710）。
const PROVENANCE_CHILD = "child";

function lineNumbers(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((item): item is number => typeof item === "number") : [];
}

/**
 * 同じ文書・同じ頁に重なる引用の位置（自分を含む。表計算の行の引用は行で決まるので自分だけ）。以前の回答の
 * 番号・文書名と頁の対応で選んだ引用が、同じ頁の別の箇所と取り違えうるかを見る（#2710）。
 */
function samePlaceCitations(index: number, citations: readonly RetrievedChunk[]): number[] {
  const target = citations[index];
  if (typeof target.metadata.sheet_name === "string" && target.metadata.sheet_name) return [index];
  const name = normalizedFileName(target.file_name ?? "");
  const [start, end] = chunkPages(target);
  return citations.flatMap((chunk, position) => {
    if (normalizedFileName(chunk.file_name ?? "") !== name) return [];
    if (typeof chunk.metadata.sheet_name === "string" && chunk.metadata.sheet_name) return [];
    const [chunkStart, chunkEnd] = chunkPages(chunk);
    return chunkStart <= end && start <= chunkEnd ? [position] : [];
  });
}

function fromMatch(index: number, citations: readonly RetrievedChunk[]): CitationTarget {
  const candidates = samePlaceCitations(index, citations);
  return candidates.length > 1
    ? { index, position: { kind: "unresolved", reason: "legacy", candidates } }
    : { index, position: { kind: "exact" } };
}

/**
 * 本文の n 番目（1 始まり）の根拠の行が開く引用（#1330・#2710）。
 *
 * 回答エンジンが行の主張を支える箇所と確定した引用（`answer_citation_lines` と印 `answer_citation_provenance`）が
 * あれば、それを正確な位置として開く。確定できなかった行は、候補（`answer_citation_candidate_lines`）の先頭を開き、
 * 位置は未確定とする（別の箇所を正しい位置として強調しない）。印の無い番号（以前の回答の記録）と、番号の無い
 * 回答のファイル名と頁による対応は、同じ文書・頁に別の箇所があれば未確定とする（保存した対応は書き換えない）。
 * 当たる引用が無ければ null。
 */
export function resolveCitationLine(
  ordinal: number | undefined,
  ref: AnswerCitationRef | null,
  citations: readonly RetrievedChunk[],
): CitationTarget | null {
  if (ordinal != null) {
    const index = citations.findIndex((chunk) => lineNumbers(chunk.metadata.answer_citation_lines).includes(ordinal));
    if (index >= 0) {
      return citations[index].metadata.answer_citation_provenance === PROVENANCE_CHILD
        ? { index, position: { kind: "exact" } }
        : fromMatch(index, citations);
    }
    const candidates = citations.flatMap((chunk, position) =>
      lineNumbers(chunk.metadata.answer_citation_candidate_lines).includes(ordinal) ? [position] : [],
    );
    if (candidates.length) {
      return { index: candidates[0], position: { kind: "unresolved", reason: "candidates", candidates } };
    }
  }
  if (!ref) return null;
  const index = matchCitation(ref, citations);
  return index < 0 ? null : fromMatch(index, citations);
}

/** 一つの出典行が持つ全確定箇所と、別に残る未確定の候補を返す。旧本文の項目は再配置しない。 */
export function resolveCitationLineTargets(
  ordinal: number | undefined,
  ref: AnswerCitationRef | null,
  citations: readonly RetrievedChunk[],
): CitationTarget[] {
  const seen = new Set<string>();
  const exact = ordinal == null ? [] : citations.flatMap((chunk, index): CitationTarget[] => {
    if (chunk.metadata.answer_citation_provenance !== PROVENANCE_CHILD
      || !lineNumbers(chunk.metadata.answer_citation_lines).includes(ordinal)) return [];
    const key = chunk.chunk_id ? `${chunk.document_id}:${chunk.chunk_id}` : String(index);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ index, position: { kind: "exact" } }];
  });
  const confirmed = new Set(exact.map((target) => target.index));
  const candidates = citations.flatMap((chunk, index) =>
    !confirmed.has(index) && ordinal != null
      && lineNumbers(chunk.metadata.answer_citation_candidate_lines).includes(ordinal) ? [index] : [],
  );
  // 1 行にまとめた根拠のうち位置が決まらなかったものは、根拠ごとに 1 つ開く（#7260）。印の無い以前の回答は先頭だけ。
  const marked = candidates.filter((index) =>
    ordinal != null && lineNumbers(citations[index].metadata.answer_citation_candidate_open_lines).includes(ordinal));
  if (!exact.length && !marked.length) {
    const fallback = resolveCitationLine(ordinal, ref, citations);
    return fallback ? [fallback] : [];
  }
  return [
    ...exact,
    ...(marked.length ? marked : candidates.slice(0, 1)).map((index): CitationTarget => ({
      index,
      position: { kind: "unresolved", reason: "candidates", candidates },
    })),
  ];
}

/** {@link resolveCitationLine} の開く引用の位置だけ（当たる引用が無ければ -1）。 */
export function matchCitationLine(
  ordinal: number | undefined,
  ref: AnswerCitationRef | null,
  citations: readonly RetrievedChunk[],
): number {
  return resolveCitationLine(ordinal, ref, citations)?.index ?? -1;
}
