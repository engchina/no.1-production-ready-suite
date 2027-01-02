import { evidenceLabels, type EvidenceChip, type EvidenceListItem } from "@production-ready/ui";
import { MessageSquareText, Paperclip } from "lucide-react";

import type { RetrievedChunk } from "../rag-screens/lib/api";
import type { Artifact } from "./api";
import { evidenceLocation } from "./rag-evidence";
import { t } from "./messages";

/**
 * 回答の根拠（成果物 kind=`answer_evidence`。#2328）。backend の `answer_evidence.answer_evidence` が回答の確定の
 * ときに作る（AI に渡した根拠・回答で引用した根拠・根拠の ID の印・段落ごとの根拠）。画面は RAG 検索と同じ
 * 共有の部品（`AnswerEvidence`・`AnswerSections`）で出す。読めない項目は無いものとして扱う。
 */

export const ANSWER_EVIDENCE_KIND = "answer_evidence";

/** 根拠の文言（3 製品で共通）。 */
export const EVIDENCE_LABELS = evidenceLabels();

export interface AnswerEvidenceEntry {
  item: EvidenceListItem;
  documentId: string;
  chunkId: string;
  /** 根拠の行の場所（頁があれば頁、無ければ節）。 */
  citationLocation: string;
  /** 会話の添付の根拠か（#2554）。RAG の文書ではないので、原文のプレビューを開かない。 */
  attachment: boolean;
  /** 利用者が選んだ登録済みQ&Aの根拠か（#5136）。RAG の文書ではないので、原文のプレビューを開かない。 */
  approvedFaq: boolean;
  /** RAG 検索の回答の部品に渡す形（#7758）。 */
  source: RetrievedChunk;
}

/** RAG の回答の根拠の行と、その行が指す根拠（本文に出る順。#7758）。 */
export interface RagAnswerLine {
  text: string;
  /** 指す根拠。空は今の権限で見られない根拠だけを指す行、null は保存していない根拠だけを指す行。 */
  chunkIds: string[] | null;
  /** `chunkIds` のうち、位置が確定していない候補。 */
  unresolvedChunkIds: string[];
}

/** RAG の回答をそのまま出した回答（#5342）の書式の語と、根拠の行。 */
export interface RagAnswer {
  format: Record<string, unknown>;
  lines: RagAnswerLine[];
}

export interface AnswerEvidenceMarker {
  text: string;
  chunkIds: string[];
}

/** 「参考情報」の根拠（根拠の原文と chunk。#2707）。 */
export interface AnswerEvidenceReference {
  quote: string;
  chunkIds: string[];
}

export interface AnswerEvidenceData {
  entries: AnswerEvidenceEntry[];
  markers: AnswerEvidenceMarker[];
  references: AnswerEvidenceReference[];
  /** 根拠に結び付いた出典の行（本文には出さず「参考情報」の根拠の行で示す）。 */
  citationLines: string[];
  /** RAG の回答をそのまま出した回答なら、RAG 検索と同じ部品で描くための記録（#7758）。Agent が書いた回答は null。 */
  rag: RagAnswer | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record).filter((item): item is Record<string, unknown> => item !== null) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : [];
}

/** 頁の表示（「p.3」「p.3–5」。印刷の頁番号があれば添える）。無ければ空。 */
function pageLabel(locator: Record<string, unknown> | null): string {
  const start = positiveInteger(locator?.page_start);
  if (start == null) return "";
  const end = positiveInteger(locator?.page_end);
  const page = end != null && end !== start ? t("evidence.pageRange", { start, end }) : t("evidence.page", { page: start });
  const printed = text(locator?.page_label_start).trim();
  return printed && printed !== String(start) ? t("evidence.pageWithLabel", { page, label: printed }) : page;
}

function chips(item: Record<string, unknown>): EvidenceChip[] {
  const locator = record(item.locator);
  const result: EvidenceChip[] = [];
  const sheet = locator && text(locator.sheet_name).trim() ? evidenceLocation(locator) : null;
  if (sheet) result.push({ id: "sheet", label: t("evidence.chip.sheet"), value: sheet });
  const page = pageLabel(locator);
  if (page) result.push({ id: "page", label: t("evidence.chip.page"), value: page });
  const section = text(item.section_title).trim();
  if (section) result.push({ id: "section_title", label: t("evidence.chip.section"), value: section });
  const path = strings(locator?.section_path);
  if (path.length) result.push({ id: "section_path", label: t("evidence.chip.sectionPath"), value: path.join(" > ") });
  return result;
}

/** 成果物「回答の根拠」の内容を、共有の部品に渡す形にする。 */
export function answerEvidenceData(content: Record<string, unknown> | null | undefined): AnswerEvidenceData {
  const entries = records(content?.items).flatMap((item): AnswerEvidenceEntry[] => {
    const documentId = text(item.document_id);
    const chunkId = text(item.chunk_id);
    if (!documentId || !chunkId) return [];
    const locator = record(item.locator);
    const cited = item.cited === true;
    const answerUse = item.answer_use === "confirmed" || item.answer_use === "reference" ? item.answer_use : null;
    const fileName = text(item.file_name) || documentId;
    const page = pageLabel(locator);
    // 会話の添付の根拠（backend の `chat_attachment_id` の印。#2554）。資料の根拠と同じ扱い。
    const attachment = text(item.chat_attachment_id) !== "";
    // 利用者が選んだ登録済みQ&A（backend の `approved_faq_id` の印。#5136）。
    const approvedFaq = text(item.approved_faq_id) !== "";
    return [
      {
        documentId,
        chunkId,
        citationLocation:
          page ||
          text(item.section_title).trim() ||
          strings(locator?.section_path).join(" > ") ||
          (attachment ? (evidenceLocation(locator) ?? "") : ""),
        attachment,
        approvedFaq,
        source: {
          document_id: documentId,
          chunk_id: chunkId,
          file_name: fileName,
          text: text(item.excerpt),
          score: finite(item.score) ?? 0,
          rerank_score: null,
          category_name: null,
          metadata: {},
        },
        item: {
          key: chunkId,
          fileName,
          text: text(item.excerpt),
          usedInAnswer: cited,
          answerUse: cited ? answerUse : null,
          superseded: item.superseded === true,
          // AI に渡した箇所の印（RAG の「Evidence」と同じ）。検索の順位は MCP の根拠に無いので出さない。
          routeBadges: [EVIDENCE_LABELS.evidenceBadge],
          score: finite(item.score),
          rerankScore: finite(item.rerank_score),
          chips: chips(item),
          tags: attachment
            ? [{ id: "attachment", value: t("chat.attachments.evidenceSource"), icon: Paperclip }]
            : approvedFaq
              ? [{ id: "approved_faq", value: t("evidence.approvedFaqSource"), icon: MessageSquareText }]
              : [],
          sourceUnavailable: attachment || approvedFaq,
        },
      },
    ];
  });
  const pairs = (value: unknown) =>
    records(value).flatMap((item) => {
      const body = text(item.text);
      const chunkIds = strings(item.chunk_ids);
      return body && chunkIds.length ? [{ text: body, chunkIds }] : [];
    });
  const references = records(content?.references).flatMap((item) => {
    const quote = text(item.quote).trim();
    const chunkIds = strings(item.chunk_ids);
    return quote && chunkIds.length ? [{ quote, chunkIds }] : [];
  });
  const format = record(content?.answer_format);
  return {
    entries,
    markers: pairs(content?.markers),
    references,
    citationLines: strings(content?.citation_lines),
    rag: format && {
      format,
      lines: records(content?.passages).map((item) => ({
        text: text(item.text),
        chunkIds: Array.isArray(item.chunk_ids) ? strings(item.chunk_ids) : null,
        unresolvedChunkIds: strings(item.unresolved_chunk_ids),
      })),
    },
  };
}

/**
 * RAG の回答の本文と根拠を、RAG 検索の `AnswerText` に渡す形にする（#7758）。
 *
 * 根拠の行は、RAG が決めて保存した組で結ぶ（同じ文字の行は出る順に対応する）。今の権限で見られない根拠だけを指す行は、
 * 資料の名前を含むので除く（ダウンロードと同じ）。行の番号は、除いた後の本文で付け直す。
 */
export function ragAnswerView(
  answer: string,
  { format, lines }: RagAnswer,
  entries: readonly AnswerEvidenceEntry[]
): { text: string; citations: RetrievedChunk[] } {
  const rest = [...lines];
  const prefix = text(format.citation_prefix);
  const exact = new Map<string, number[]>();
  const unresolved = new Map<string, number[]>();
  let ordinal = 0;
  const kept = answer.split("\n").filter((raw) => {
    const line = raw.trim();
    if (!prefix || !line.startsWith(prefix)) return true;
    const at = rest.findIndex((item) => item.text === line);
    const found = at < 0 ? null : rest.splice(at, 1)[0];
    if (found?.chunkIds?.length === 0) return false;
    ordinal += 1;
    for (const chunkId of found?.chunkIds ?? []) {
      const numbers = found?.unresolvedChunkIds.includes(chunkId) ? unresolved : exact;
      numbers.set(chunkId, [...(numbers.get(chunkId) ?? []), ordinal]);
    }
    return true;
  });
  return {
    text: kept.join("\n"),
    citations: entries.map(({ source, chunkId }) => ({
      ...source,
      metadata: {
        answer_citation_provenance: "child",
        answer_citation_lines: exact.get(chunkId) ?? [],
        answer_citation_candidate_lines: unresolved.get(chunkId) ?? [],
        answer_citation_candidate_open_lines: unresolved.get(chunkId) ?? [],
      },
    })),
  };
}

/** Run の成果物から回答の根拠を取り出す（無ければ null）。 */
export function runAnswerEvidence(artifacts: readonly Artifact[]): AnswerEvidenceData | null {
  for (const artifact of [...artifacts].reverse()) {
    if (artifact.kind === ANSWER_EVIDENCE_KIND) {
      const data = answerEvidenceData(artifact.content);
      // 根拠が全部見られなくなった RAG の回答も、その根拠の行を本文から除くために返す（#7758）。
      return data.entries.length || data.rag?.lines.some((line) => line.chunkIds?.length === 0) ? data : null;
    }
  }
  return null;
}

/**
 * 成果物「検索の根拠」（`rag_search` の出力。kind=`rag_evidence`）の根拠を、共有の部品に渡す形にする（実行の詳細）。
 * 回答で引用 = RAG の回答が引用した根拠（`used_in_answer`）。
 */
export function ragArtifactEvidence(content: Record<string, unknown>): AnswerEvidenceData | null {
  const items = records(content.evidence).map((item) => ({
    ...item,
    cited: item.used_in_answer === true,
    section_title: text(record(item.section)?.title),
  }));
  const data = answerEvidenceData({ items });
  return data.entries.length ? data : null;
}

/** 根拠の行の文（「根拠：文書 A.pdf p.3」）。 */
export function citationLabel(entry: AnswerEvidenceEntry): string {
  return EVIDENCE_LABELS.citation(entry.item.fileName, entry.citationLocation);
}
