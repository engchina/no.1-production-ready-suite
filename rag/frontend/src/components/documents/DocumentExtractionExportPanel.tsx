import { Braces, Download } from "lucide-react";
import { useState } from "react";

import {
  Banner,
  buttonVariants,
  ContentActionBar,
  CopyButton,
  FormStatus,
  ListSkeleton,
  TimedLoadingState,
} from "@production-ready/ui";
import { EmptyState } from "@production-ready/system-settings/rag-screens/StateViews";
import { api } from "@/lib/api";
import { t, type I18nKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import {
  EXTRACTION_EXPORT_FORMATS,
  type ExtractionExportFileFormat,
} from "./DocumentExtractionExport.logic";

const FORMAT_LABEL_KEYS: Record<ExtractionExportFileFormat, I18nKey> = {
  markdown: "flow.extractionExport.markdown",
  html: "flow.extractionExport.html",
  json: "flow.extractionExport.json",
  chunks: "flow.extractionExport.chunks",
};

const FORMAT_DESCRIPTION_KEYS: Record<ExtractionExportFileFormat, I18nKey> = {
  markdown: "flow.extractionExport.markdownDescription",
  html: "flow.extractionExport.htmlDescription",
  json: "flow.extractionExport.jsonDescription",
  chunks: "flow.extractionExport.chunksDescription",
};

/** 共有 Button の secondary / sm と同じ見た目のダウンロードのリンク（原本プレビューの「ダウンロード」と同じ作り）。 */
const DOWNLOAD_LINK_CLASS = cn(
  buttonVariants({ variant: "secondary", size: "sm" }),
  "whitespace-nowrap"
);

/**
 * 文書の詳細の「抽出エクスポート」タブ。
 *
 * 抽出結果と索引済み Chunk をファイルにダウンロードするか、クリップボードへコピーする。
 * 内容は「本文テキスト」「構造化要素」「Chunk / Citation」タブで確認する。
 * 読み込み中・エラーは、画面が構造化要素のために取得している JSON の抽出結果の状態を使う
 * （抽出結果が取得できない＝どの形式も持ち出せない）。
 */
export function DocumentExtractionExportPanel({
  documentId,
  recipeId,
  hasExtraction,
  hasChunks,
  loading,
  error,
}: {
  documentId: string;
  recipeId: string | null;
  /** 選んだレシピに抽出結果があるか。 */
  hasExtraction: boolean;
  hasChunks: boolean;
  loading: boolean;
  error: boolean;
}) {
  const formats = EXTRACTION_EXPORT_FORMATS.filter(({ format }) => format !== "chunks" || hasChunks);
  // コピーの失敗は操作した行の直下に残す（messaging §4.2。固定面があるので Toast にしない）。
  const [copyFailedFormat, setCopyFailedFormat] = useState<ExtractionExportFileFormat | null>(
    null
  );

  return (
    <section
      className="space-y-block"
      data-testid="document-extraction-export"
    >
      <div className="space-y-text">
        <h4 className="flex items-center gap-action text-sm font-semibold text-fg">
          <Braces size={16} className="text-accent-fg" aria-hidden />
          {t("flow.extractionExport.title")}
        </h4>
        <p className="text-sm leading-6 text-fg-muted">
          {t("flow.extractionExport.description")}
        </p>
      </div>
      <div>
        {!recipeId || !hasExtraction ? (
          <div className="rounded-md border border-border bg-surface">
            <EmptyState
              title={t("flow.extractionExport.empty")}
              hint={t("flow.extractionExport.emptyHint")}
            />
          </div>
        ) : loading ? (
          <TimedLoadingState
            label={t("flow.extractionExport.loading")}
            operationKey="document-extraction-export-load"
            testId="document-extraction-export-loading"
          >
            <ListSkeleton rows={formats.length} rowClassName="h-[6rem]" />
          </TimedLoadingState>
        ) : error ? (
          <Banner severity="warning" title={t("flow.extractionExport.loadError")}>
            {t("flow.extractionExport.loadErrorHint")}
          </Banner>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border bg-surface">
            {formats.map(({ format, extension }) => {
              const label = t(FORMAT_LABEL_KEYS[format]);
              return (
                <li key={format} className="space-y-action p-frame" data-testid={`document-extraction-export-${format}`}>
                  <ContentActionBar
                    ariaLabel={t("flow.extractionExport.actions", { format: label })}
                    title={label}
                    description={t(FORMAT_DESCRIPTION_KEYS[format])}
                    meta={t("flow.extractionExport.fileExtension", { extension })}
                  >
                    {/* 押してから取得する（Markdown / HTML は画面が持っていない）。取得の間は loading。 */}
                    <CopyButton
                      size="sm"
                      text={() =>
                        api
                          .exportDocumentRecipeExtraction(documentId, recipeId, format)
                          .then((result) => result.content)
                      }
                      label={t("flow.extractionExport.copy")}
                      aria-label={t("flow.extractionExport.copyAria", { format: label })}
                      copiedMessage={t("flow.extractionExport.copied", { format: label })}
                      failedMessage={t("flow.extractionExport.copyFailed", { format: label })}
                      onCopied={() => setCopyFailedFormat(null)}
                      onCopyError={() => setCopyFailedFormat(format)}
                    />
                    <a
                      href={api.documentRecipeExtractionExportUrl(documentId, recipeId, format)}
                      download
                      aria-label={t("flow.extractionExport.downloadAria", { format: label })}
                      className={DOWNLOAD_LINK_CLASS}
                    >
                      <Download size={14} aria-hidden />
                      {t("flow.extractionExport.download")}
                    </a>
                  </ContentActionBar>
                  {copyFailedFormat === format ? (
                    <FormStatus
                      tone="danger"
                      message={t("flow.extractionExport.copyFailed", { format: label })}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
