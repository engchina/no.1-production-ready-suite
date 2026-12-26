import { evidenceLabels, type EvidenceListItem, type EvidenceTag } from "@production-ready/ui";
import { FileLock2, Layers, Paperclip } from "lucide-react";

import type { RetrievedChunk } from "@/lib/api";
import {
  citationAnswerUse,
  citationMetadataChips,
  citationModelUsed,
  citationParentUsed,
  citationSourceUrl,
  type CitationMetadataChip,
} from "@/lib/chunk-metadata";
import { t } from "@/lib/i18n";
import { integerMetadataValue } from "@/lib/table-cell-focus";

/** 根拠の文言（3 製品で共通。#2328）。 */
export const EVIDENCE_LABELS = evidenceLabels();

/** Wiki で選んだ原文から答えたときの根拠の出所。文書の先頭は検索の結果ではなく、文書の背景として足す（#7056）。 */
const WIKI_HANDOFF_ORIGINS = [
  { id: "selected", label: "wiki.search.selectedOrigin" },
  { id: "document_head", label: "wiki.search.documentHeadOrigin" },
  { id: "additional", label: "wiki.search.additionalOrigin" },
] as const;

/** RAG の根拠 → 共通の根拠のデータの契約（#2328）。 */
export function citationEvidenceItem(chunk: RetrievedChunk): EvidenceListItem {
  const recipeSlot = integerMetadataValue(chunk.metadata.recipe_slot_no);
  const tags: EvidenceTag[] = [];
  // 自分の個人用の資料の根拠（#7274）。
  if (chunk.metadata.personal === true) tags.push({ id: "personal", value: t("personalDocuments.badge"), tone: "info", icon: FileLock2 });
  const graph = chunk.metadata.graph_origin;
  if (graph === "selected" || graph === "retrieved") tags.push({ id: "graph", value: t(graph === "selected" ? "graph.selected" : "graph.retrieved"), tone: "info" });
  const origin = WIKI_HANDOFF_ORIGINS.find(({ id }) => id === chunk.metadata.wiki_handoff_origin);
  if (origin) tags.push({ id: "wiki_handoff", value: t(origin.label), tone: "info" });
  if (recipeSlot) tags.push({ id: "recipe", value: t("documents.recipes.name", { slot: recipeSlot }), icon: Layers });
  if (chunk.category_name) tags.push({ id: "category", value: chunk.category_name, tone: "info" });
  // チャットの添付の根拠（#2517）。文書の表に無いので、原文のプレビューは開かない。
  const attachment = isAttachmentCitation(chunk);
  if (attachment) tags.push({ id: "attachment", value: t("chat.attachments.evidenceSource"), icon: Paperclip });
  return {
    key: chunk.chunk_id,
    fileName: chunk.file_name ?? chunk.document_id,
    text: chunk.text,
    // AI に渡した箇所のうち、回答で引用したもの（#1208）。該当確認済みの記載と参考の記載を分ける（#2040）。
    usedInAnswer: citationModelUsed(chunk),
    answerUse: citationAnswerUse(chunk),
    // 回答がまとまり（親）だけを参照した箇所（「回答で引用」とは分ける。#2710）。
    usedAsContext: citationParentUsed(chunk),
    // 新しい版に置き換えた文書（旧版）の根拠（#1248。include_superseded で含めたときだけ出る）。
    superseded: chunk.metadata.document_superseded === true,
    routeBadges: citationRetrievalBadges(chunk),
    score: chunk.score,
    rerankScore: chunk.rerank_score,
    chips: citationMetadataChips(chunk.metadata).map((chip) => ({
      id: chip.id,
      label: chipLabel(chip),
      value: chipValue(chip),
    })),
    tags,
    // 原典の URL（XML ツリー JSON の文書。#2024）。根拠を原典で確かめる。
    sourceUrl: citationSourceUrl(chunk.metadata),
    sourceUnavailable: attachment,
  };
}

/** チャットの添付の根拠か（backend の `chat_attachment_id` の印。#2517）。 */
export function isAttachmentCitation(chunk: RetrievedChunk): boolean {
  return typeof chunk.metadata.chat_attachment_id === "string" && chunk.metadata.chat_attachment_id !== "";
}

function citationRetrievalBadges(chunk: RetrievedChunk): string[] {
  const vectorRank = integerMetadataValue(chunk.metadata.vector_rank);
  const keywordRank = integerMetadataValue(chunk.metadata.keyword_rank);
  const rerankRank = integerMetadataValue(chunk.metadata.rerank_rank);
  // Wiki の検索の経路（#5831）: 起点は Wiki のベクトル検索の順位、関係を辿った先は順位が無い。
  // 通常検索でも見つけた原文は、両方の経路の印を並べる。
  const wikiOrigin = chunk.metadata.wiki_origin;
  const wikiRank = integerMetadataValue(chunk.metadata.wiki_rank);
  const badges: string[] = [];
  if (vectorRank != null) badges.push(t("search.citation.badge.vector", { rank: vectorRank }));
  if (keywordRank != null) badges.push(t("search.citation.badge.keyword", { rank: keywordRank }));
  if (wikiOrigin === "root" && wikiRank != null) badges.push(t("search.citation.badge.wiki", { rank: wikiRank }));
  else if (wikiOrigin === "dependency" || wikiOrigin === "link") badges.push(t("search.citation.badge.wikiRelated"));
  if (rerankRank != null) badges.push(t("search.citation.badge.rerank", { rank: rerankRank }));
  return badges;
}
function chipValue(chip: CitationMetadataChip): string {
  switch (chip.id) {
    case "citation_label":
      return chip.value;
    case "page":
      // 印刷のページ番号があれば物理頁と並べる（「p.12（資料の表記: 3-4）」。#1287）。
      return chip.printed
        ? t("search.citation.pageWithLabel", { page: chip.value, label: chip.printed })
        : t("search.citation.page", { page: chip.value });
    case "content_kind":
      return t("search.citation.contentKindValue", {
        kind: contentKindLabel(chip.value),
      });
    case "section_title":
      return t("search.citation.sectionTitleValue", { title: chip.value });
    case "section_path":
      return t("search.citation.sectionPathValue", { path: chip.value });
  }
}

function chipLabel(chip: CitationMetadataChip): string {
  switch (chip.id) {
    case "citation_label":
      return t("search.citation.citationLabelLabel");
    case "page":
      return t("search.citation.pageLabel");
    case "content_kind":
      return t("search.citation.contentKindLabel");
    case "section_title":
      return t("search.citation.sectionTitleLabel");
    case "section_path":
      return t("search.citation.sectionPathLabel");
  }
}

export function contentKindLabel(kind: string): string {
  switch (kind) {
    case "text":
      return t("search.filters.contentKind.text");
    case "list":
      return t("search.filters.contentKind.list");
    case "table":
      return t("search.filters.contentKind.table");
    case "figure":
      return t("search.filters.contentKind.figure");
    case "equation":
      return t("search.filters.contentKind.equation");
    case "code":
      return t("search.filters.contentKind.code");
    case "email":
      return t("search.filters.contentKind.email");
    case "slide":
      return t("search.filters.contentKind.slide");
    case "sheet":
      return t("search.filters.contentKind.sheet");
    case "record":
      return t("search.filters.contentKind.record");
    case "field":
      return t("search.filters.contentKind.field");
    case "section_summary":
      return t("search.filters.contentKind.section_summary");
    case "document_summary":
      return t("search.filters.contentKind.document_summary");
    default:
      return kind;
  }
}
