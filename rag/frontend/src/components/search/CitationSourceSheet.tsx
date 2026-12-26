import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { EvidenceSourceSheet, EvidenceReader, Skeleton, TimedLoadingState, FormStatus, SourceCarriedOverNotice, SourceVersionStaleNotice, isSourceVersionStale, evidencePreviewFocus, type EvidenceReadingInput } from "@production-ready/ui";

import { ApiErrorState } from "@/components/StateViews";
import { DocumentPreview } from "@/components/documents/DocumentPreview";
import type { CitationPosition } from "@/lib/answer-text";
import { api, type CitationChunk } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useDocumentPreviewSource } from "@/lib/queries";
import { firstMetadataToken } from "@/lib/table-cell-focus";

import { citationEvidenceItem, EVIDENCE_LABELS } from "./citation-evidence";

/**
 * 根拠 1 件を右のサイドパネルで開く（#2360。Agent のチャットと同じ共通の `EvidenceSourceSheet`）。上部に根拠の
 * 要約（番号・文書名・引用の印・経路・スコア・抜粋・頁と章節）、その下に原文のプレビュー（該当箇所を強調する。
 * #349 / #442）を出す。根拠のカードの「根拠を表示」・回答本文の根拠の行（#657）から開く。
 * `chunk` は閉じる間も前の根拠を渡す（`useEvidenceSource` の `shown`）。
 *
 * テキストの原文は reader が確認した引用位置を強調し、回答行の対応とは区別する。
 */
export function CitationSourceSheet({
  chunk,
  index,
  open,
  onClose,
  kind = "answer",
  position = { kind: "exact" },
  empty,
  scores,
  showScores,
  title,
}: {
  chunk: CitationChunk | null;
  /** 原文表示を開く元に合わせた見出し。未指定は既存の回答/検索の見出し。 */
  title?: string;
  /** 根拠の位置を取得中、または現在は閲覧できない場合の状態。 */
  empty?: ReactNode;
  /** 位置だけを ID で読んだ場合は、保存時のスコアだけを表示する。 */
  scores?: { score: number | null; rerankScore: number | null };
  /** 検索しない原文入口ではスコア領域を表示しない。既定は共通部品の true。 */
  showScores?: boolean;
  /** 根拠の番号（0 始まり）。 */
  index: number;
  open: boolean;
  onClose: () => void;
  /** 回答の根拠（既定）か、回答を作らない検索の結果の箇所か（見出しが変わる）。 */
  kind?: "answer" | "search";
  /** 本文の根拠の行から開いたときの、箇所の位置の決まり方（#2710）。既定は確定（根拠の一覧から開く）。 */
  position?: CitationPosition;
}) {
  const unresolved = position.kind === "unresolved" ? position : null;
  return (
    <EvidenceSourceSheet
      open={open}
      onClose={onClose}
      item={chunk ? { ...citationEvidenceItem(chunk), ...scores } : null}
      index={index}
      labels={title ? {...EVIDENCE_LABELS, sourceTitle: title, sourceTitleSearch: title} : EVIDENCE_LABELS}
      kind={kind}
      showScores={showScores}
    >
      {chunk ? <CitationSourcePreview chunk={chunk} open={open} highlight={!unresolved} /> : empty}
    </EvidenceSourceSheet>
  );
}

/**
 * 引用した版が消えていれば、今の版で本文が同じ箇所を 1 回だけ探して開く（#4169）。引き継いだときは引用した版ではない
 * ことを必ず示し、決まらなければ版の失効の案内にする。
 */
function CitationSourcePreview({ chunk, open, highlight }: { chunk: CitationChunk; open: boolean; highlight: boolean }) {
  const [staleIds, setStaleIds] = useState<string[]>([]);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setStaleIds([]);
  }
  const onStale = useCallback((chunkId: string) => setStaleIds((ids) => (ids.includes(chunkId) ? ids : [...ids, chunkId])), []);
  const searching = staleIds.includes(chunk.chunk_id) && !chunk.carried_over_from_chunk_id;
  const carried = useQuery({
    queryKey: ["citation-carried-over", chunk.document_id, chunk.chunk_id],
    queryFn: () => api.getDocumentCitationChunk(chunk.document_id, chunk.chunk_id),
    enabled: open && searching,
    retry: false,
  });
  if (searching && carried.isPending) return <TimedLoadingState label={t("search.carriedOver.loading")} operationKey={`citation-carried-over-${chunk.chunk_id}`}><Skeleton className="h-24 w-full" /></TimedLoadingState>;
  if (searching && carried.isError && !isSourceVersionStale(carried.error)) {
    return <ApiErrorState error={carried.error} fallback={t("search.carriedOver.error")} onRetry={() => { void carried.refetch(); }} />;
  }
  const shown = searching && carried.data?.carried_over_from_chunk_id ? carried.data : chunk;
  if (staleIds.includes(shown.chunk_id)) return <SourceVersionStaleNotice />;
  const body = <CitationSourceBody key={shown.chunk_id} chunk={shown} open={open} highlight={highlight} onStale={onStale} />;
  if (!shown.carried_over_from_chunk_id) return body;
  return <div className="flex min-h-0 flex-1 flex-col gap-3"><SourceCarriedOverNotice />{body}</div>;
}

/**
 * 原文のプレビュー（Office 原本は変換済みの PDF。要素の表示領域を要素ごとに強調する。#349。テキストの原本は抜粋の
 * 箇所を強調する。#2512）。強調の計算は Agent の根拠のパネルと同じ共通の `evidencePreviewFocus`（#2389）。
 */
function CitationSourceBody({
  chunk,
  open,
  highlight,
  onStale,
}: {
  chunk: CitationChunk;
  open: boolean;
  /** 箇所を強調するか。位置の決まらない根拠の行から開いたときは頁へ移るだけにする（#2710）。 */
  highlight: boolean;
  /** 版の失効が分かったとき（画面の切替は呼び出し側が行う）。 */
  onStale: (chunkId: string) => void;
}) {
  const loadWindow = useCallback(async (input: EvidenceReadingInput, signal: AbortSignal) => {
    try {
      return await api.documentReader(chunk.document_id, chunk.chunk_id, input, signal);
    } catch (error) {
      if (isSourceVersionStale(error)) onStale(chunk.chunk_id);
      throw error;
    }
  }, [chunk.document_id, chunk.chunk_id, onStale]);
  const previewFileName = chunk.file_name ?? chunk.document_id;
  const recipeId = firstMetadataToken(chunk.metadata.recipe_id);
  // 切替の後も、引用した版のファイルの頁を出す（bbox はその版のファイルの座標。#4168）。
  const chunkSetId = firstMetadataToken(chunk.metadata.chunk_set_id);
  const office = /\.(?:docx?|pptx?|xlsx?)$/i.test(previewFileName);
  const source = useDocumentPreviewSource(open && office ? chunk.document_id : null, recipeId, chunkSetId);
  const sourceStale = source.isError && isSourceVersionStale(source.error);
  useEffect(() => { if (sourceStale) onStale(chunk.chunk_id); }, [chunk.chunk_id, onStale, sourceStale]);
  const focus = evidencePreviewFocus(chunk.metadata);
  if (source.data?.is_structured_records || /\.(?:txt|csv|tsv|md|markdown|json|jsonl|xml|html?|eml|log)$/i.test(previewFileName)) {
    // 回答行の対応と原文内の位置は別に判定する。reader の確認済み範囲を表示する。
    return <EvidenceReader key={`${chunk.document_id}:${chunk.chunk_id}`} readingKey={`${chunk.document_id}:${chunk.chunk_id}`} loadWindow={loadWindow} enabled={open} downloadUrl={recipeId ? api.documentRecipeContentUrl(chunk.document_id, recipeId, { disposition: "attachment" }) : api.documentContentUrl(chunk.document_id, { disposition: "attachment" })} />;
  }
  if (office) {
    if (!recipeId || !chunkSetId) return <FormStatus tone="warning" message={t("search.previewSource.missing")} />;
    if (source.isPending) return <TimedLoadingState label={t("search.previewSource.loading")} operationKey={`citation-source-${chunk.chunk_id}`}><Skeleton className="h-24 w-full" /></TimedLoadingState>;
    if (source.isError) {
      if (sourceStale) return <SourceVersionStaleNotice />;
      return <ApiErrorState error={source.error} fallback={t("search.previewSource.error")} onRetry={() => { void source.refetch(); }} />;
    }
  }
  return (
    <DocumentPreview
      documentId={chunk.document_id}
      recipeId={recipeId}
      chunkSetId={chunkSetId}
      fileName={previewFileName}
      preparedPdf={source.data?.is_pdf}
      focusPage={focus.focusPage}
      focusBbox={highlight ? focus.focusBbox : null}
      focusBboxMode={focus.focusBboxMode}
      focusBboxUnit={focus.focusBboxUnit}
      focusPageSize={focus.focusPageSize}
      highlights={highlight ? focus.highlights : []}
      // テキストの原本は、根拠の抜粋の箇所へ移って強調する（#2512）。
      focusText={highlight ? chunk.text : null}
      className="min-h-0 flex-1"
    />
  );
}
