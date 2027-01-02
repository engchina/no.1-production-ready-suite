import { useCallback, useContext, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  DocumentPreview,
  EvidenceReader,
  type EvidenceReadingInput,
  type EvidenceReadingWindow,
  SourceCarriedOverNotice,
  SourceDownloadLink,
  SourceVersionStaleNotice,
  documentPreviewLabels,
  evidencePreviewFocus,
  isSourceVersionStale,
  type DocumentPreviewPagesState,
  type PreviewViewerPage,
} from "@production-ready/ui";

import { agentApi, ApiError, type RunSourcePreview } from "./api";
import { t } from "./messages";
import { SharedConversationContext } from "./shared-conversation";

/** 原文のプレビューの文言（RAG と同じ。再試行だけ Agent の共通の文言）。 */
const PREVIEW_LABELS = documentPreviewLabels({ retry: t("common.retry") });
/** 期限の何秒前に取り直すか（ページを送ったときに期限切れの URL を開かないように）。 */
const REFRESH_BEFORE_EXPIRY_SECONDS = 30;
const MIN_REFRESH_MS = 30_000;

/**
 * 根拠の原文のプレビュー（#2389）。RAG の根拠のパネルと同じ共通の `DocumentPreview`（ページの画像・ツールバー・
 * bbox の強調）で、強調の計算も同じ `evidencePreviewFocus`。
 *
 * データは Agent の backend から取る（画面を見ている利用者として RAG が作る、利用者・根拠・版に縛った短命の署名つきの
 * URL。RAG の画面用の Cookie の API は呼ばない）。URL は保存せず、パネルを開いている間は期限の前に取り直す。
 * 出せない根拠（権限が無い・ファイルが無い）は backend の理由と再試行を出す。資料の再処理で版が失効した根拠は、取り直しても
 * 変わらないので案内を出す（RAG と同じ `SourceVersionStaleNotice`。#4092）。今の版の同じ本文で開いたときは、引用した版では
 * ないことを原文の上に示す（`SourceCarriedOverNotice`。#4169）。
 */
export function RagSourcePreview({
  runId,
  documentId,
  chunkId,
  fileName,
  highlight = true,
  open,
}: {
  runId: string;
  documentId: string;
  chunkId: string;
  /** 根拠の文書名（プレビューを取るまでの見出しと読み上げ）。 */
  fileName: string;
  /** 根拠の抜粋。テキストの原文では、その箇所へ移って強調する（#2512）。 */
  quote?: string | null;
  /** 箇所を強調するか。位置の決まらない根拠の行から開いたときは頁へ移るだけにする（#2710）。 */
  highlight?: boolean;
  /** パネルが開いているか（閉じている間は取らない・取り直さない）。 */
  open: boolean;
}) {
  const sharedConversationId = useContext(SharedConversationContext);
  const preview = useQuery({
    queryKey: ["run-source-preview", sharedConversationId, runId, documentId, chunkId],
    queryFn: () => agentApi.getRunSourcePreview(runId, documentId, chunkId, sharedConversationId),
    enabled: open,
    // URL は短命（5 分）なので cache しない。開いている間は期限の前に取り直す。
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!open || !data) return false;
      return Math.max((data.expires_in_seconds - REFRESH_BEFORE_EXPIRY_SECONDS) * 1000, MIN_REFRESH_MS);
    },
  });
  const data = preview.data;
  const focus = useMemo(() => evidencePreviewFocus(data?.highlight_metadata ?? null), [data?.highlight_metadata]);
  const pages = usePreviewPages(data);
  const contentUrl = data?.content_url ?? null;
  // 本文の読み取りで版の失効が分かった URL。取り直して URL が変われば、読み直す。
  const [staleUrl, setStaleUrl] = useState<string | null>(null);
  const loadWindow = useCallback(async (input: EvidenceReadingInput, signal: AbortSignal) => {
    try {
      return await loadPreviewWindow(contentUrl ?? "", input, signal);
    } catch (error) {
      if (isSourceVersionStale(error)) setStaleUrl(contentUrl);
      throw error;
    }
  }, [contentUrl]);

  // 失効した版は原本も渡せないので、案内だけを出す（ダウンロードも出さない。#4092・#7271）。
  if (contentUrl && staleUrl === contentUrl) return <SourceVersionStaleNotice />;
  if (preview.isError) {
    if (isSourceVersionStale(preview.error)) return <SourceVersionStaleNotice />;
    return (
      <DocumentPreview
        kind="pdf"
        fileName={fileName}
        pages={{ status: "error", error: preview.error, onRetry: () => void preview.refetch() }}
        labels={PREVIEW_LABELS}
        className="min-h-0 flex-1"
      />
    );
  }
  if (!data) {
    return (
      <DocumentPreview
        kind="pdf"
        fileName={fileName}
        pages={{ status: "loading" }}
        labels={PREVIEW_LABELS}
        className="min-h-0 flex-1"
      />
    );
  }
  const body = data.kind === "text" ? (
    <EvidenceReader key={`${documentId}:${chunkId}`} readingKey={`${documentId}:${chunkId}`} loadWindow={loadWindow} enabled={open} />
  ) : (
    <DocumentPreview
      kind={data.kind}
      fileName={data.file_name || fileName}
      imageUrl={data.content_url}
      pages={pages}
      // ページの画像を描けない PDF は、原文の URL をブラウザの PDF 表示で開く。
      iframeUrl={data.content_url}
      // 期限の前に取り直しても、本文は読み直さない（同じ根拠の同じ本文）。
      textKey={`${documentId}:${chunkId}`}
      unsupportedMessage={t("evidence.previewUnsupported")}
      focusPage={focus.focusPage}
      focusBbox={highlight ? focus.focusBbox : null}
      focusBboxMode={focus.focusBboxMode}
      focusBboxUnit={focus.focusBboxUnit}
      focusPageSize={focus.focusPageSize}
      highlights={highlight ? focus.highlights : []}
      labels={PREVIEW_LABELS}
      className="min-h-0 flex-1"
    />
  );
  return <div className="flex min-h-0 flex-1 flex-col gap-block">
    {data.carried_over ? <SourceCarriedOverNotice /> : null}
    <SourceDownloadLink href={`${data.content_url}?disposition=attachment`} />
    {body}
  </div>;
}

/** プレビューのページの一覧 → 共通のプレビューのページの状態（画像の URL はひな形に番号と dpi を入れる）。 */
function usePreviewPages(data: RunSourcePreview | undefined): DocumentPreviewPagesState {
  return useMemo(() => {
    const template = data?.page_url_template;
    if (!data || !template || data.pages.length === 0) return { status: "fallback" };
    const pages: PreviewViewerPage[] = data.pages.map((page) => ({
      pageNumber: page.page_number,
      points: { width: page.width, height: page.height },
      imageUrl: (dpi: number) =>
        `${template.replace("{page}", String(page.page_number))}${dpi ? `?dpi=${dpi}` : ""}`,
    }));
    return { status: "ready", pages };
  }, [data]);
}

/** 原文の本文を読む（RAG の署名つきの URL。Cookie と Referer を送らない）。 */
async function loadPreviewWindow(url: string, input: EvidenceReadingInput, signal: AbortSignal): Promise<EvidenceReadingWindow> {
  const target = new URL(url, window.location.origin);
  target.searchParams.set("view", "reader");
  for (const [key, value] of Object.entries(input)) if (value !== undefined) target.searchParams.set(key, String(value));
  const response = await fetch(target.toString(), { signal, credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) {
    const envelope: unknown = await response.json().catch(() => null);
    const messages =
      envelope && typeof envelope === "object" && "error_messages" in envelope
        ? (envelope as { error_messages?: unknown }).error_messages
        : null;
    const message = Array.isArray(messages) && typeof messages[0] === "string" ? messages[0] : null;
    const errorCode = envelope && typeof envelope === "object" && "error_code" in envelope ? (envelope as { error_code?: unknown }).error_code : null;
    throw new ApiError(response.status, [message ?? t("evidence.previewTextFailed")], typeof errorCode === "string" ? { errorCode } : {});
  }
  const envelope = await response.json() as { data: EvidenceReadingWindow };
  return envelope.data;
}
