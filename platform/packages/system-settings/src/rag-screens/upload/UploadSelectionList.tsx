import { Banner, MessageText, Button, ClearActionButton, StatusBadge, ListScrollRegion, ListToolbar } from "@production-ready/ui";
import { FileText, Upload, X } from "lucide-react";
import { useEffect, useRef } from "react";

import { t, type I18nKey } from "../lib/i18n";
import { formatByteSize, totalUploadBytes } from "../lib/upload-requests";
import {
  hasDefaultUploadTypes,
  uploadFileProblem,
  type UploadFileProblem,
} from "../lib/upload-selection";
import { listScrollLabel } from "../lib/pagination-labels";
import { listCountProps } from "../lib/list-paging";

/** 上限を取得できないときの案内の id（開始のボタンが押せない理由。`UploadWorkspace` が出す）。 */
export const UPLOAD_POLICY_ERROR_ID = "upload-policy-error";

const PROBLEM_LABEL: Record<UploadFileProblem, I18nKey> = {
  unsupported: "upload.selection.problem.unsupported",
  mimeNotAllowed: "upload.selection.problem.mimeNotAllowed",
  tooLarge: "upload.selection.problem.tooLarge",
  empty: "upload.selection.problem.empty",
  heicImage: "upload.selection.problem.heicImage",
  epubBook: "upload.selection.problem.epubBook",
  audioVideo: "upload.selection.problem.audioVideo",
};

/** 受け付けない形式の変換の方法（API の 415 の文言と同じ。#3351・#3369・#4730）。 */
const FORMAT_GUIDE: Partial<Record<UploadFileProblem, I18nKey>> = {
  unsupported: "upload.rejected.unsupported",
  heicImage: "upload.rejected.heicImage",
  epubBook: "upload.rejected.epubBook",
  audioVideo: "upload.rejected.audioVideo",
};

/**
 * 送る前に選んだファイルの一覧（#701）。選ぶだけでは送らず、ここで見直してから「アップロードを開始」する。
 * 送れないファイル（形式・サイズ・空）は理由を示し、送る件数に数えない。送信中は出さない（送信中の表示が
 * ファイルごとの進み具合を出す。失敗したら選択を残したまま戻る）。
 */
export function UploadSelectionList({
  allowedContentTypes,
  files,
  limits,
  remaining,
  restoreFocus = false,
  onRemove,
  onClear,
  onStart,
}: {
  files: readonly File[];
  /** 大きさと件数の上限（upload-policy）。取得できるまで送れない（#7275）。 */
  limits?: { max_bytes: number; max_files: number };
  /** 個人用の資料に登録できる残り（#7274）。共通の文書は渡さない。 */
  remaining?: { files: number; bytes: number };
  allowedContentTypes?: readonly string[];
  /** 送信が失敗して戻ったとき、送信中の表示と入れ替わって外れたフォーカスを開始のボタンへ戻す（#7971）。 */
  restoreFocus?: boolean;
  onRemove: (file: File) => void;
  onClear: () => void;
  onStart: (sendable: File[]) => void;
}) {
  const startRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // 利用者がほかの欄へ移っていたら動かさない。位置は結果の側（ActionResultRegion）が決める。
    if (restoreFocus && document.activeElement === document.body) startRef.current?.focus({ preventScroll: true });
  }, [restoreFocus]);
  if (files.length === 0) return null;
  const { max_bytes: maxUploadBytes, max_files: maxFiles } = limits ?? { max_bytes: Infinity, max_files: Infinity };
  const showConversionGuide = allowedContentTypes !== undefined && hasDefaultUploadTypes(allowedContentTypes);
  const rows = files.map((file) => ({ file, problem: uploadFileProblem(file, maxUploadBytes, allowedContentTypes) }));
  const sendable = rows.filter((row) => row.problem === null).map((row) => row.file);
  const blocked = rows.length - sendable.length;
  const sendableBytes = totalUploadBytes(sendable);
  // 一度に送る件数と合計の上限（合計は 1 ファイルの上限と同じ値。#7275）。
  const overLimit =
    sendable.length > maxFiles
      ? t("upload.selection.tooManyFiles", { count: maxFiles })
      : sendableBytes > maxUploadBytes
        ? t("upload.selection.totalTooLarge", { size: formatByteSize(maxUploadBytes) })
        : remaining && (sendable.length > remaining.files || sendableBytes > remaining.bytes)
          ? t("personalDocuments.limit.selection", { files: remaining.files, size: formatByteSize(remaining.bytes) })
          : null;
  return (
    <section
      aria-labelledby="upload-selection-title"
      className="space-y-block"
      data-testid="upload-selection"
    >
      <div className="flex flex-wrap items-center justify-between gap-action">
        <div className="min-w-0 space-y-text">
          <h2 id="upload-selection-title" className="text-sm font-semibold text-fg">
            {t("upload.selection.title")}
          </h2>
          <p className="tnum text-xs text-fg-muted" role="status">
            {t("upload.selection.summary", {
              sendable: sendable.length,
              size: formatByteSize(sendableBytes),
            })}
            {blocked > 0 ? ` ${t("upload.selection.blocked", { count: blocked })}` : ""}
          </p>
        </div>
        <ClearActionButton label={t("upload.selection.clear")} onClick={onClear} />
      </div>
      {/* 件数はツールバーの ListCount（見出しに件数を入れない）、一覧は共通の行リストの高さ（#4636）。 */}
      <ListToolbar count={listCountProps({ matchedTotal: files.length, filtered: false })} testId="upload-selection-toolbar" />
      <ListScrollRegion label={listScrollLabel(t("upload.selection.listLabel"))} className="rounded-md border border-border bg-surface">
      <ul className="divide-y divide-border">
        {rows.map(({ file, problem }, index) => (
          // 同じ名前のファイル（別のフォルダ）も並ぶので、位置を key に含める。
          <li
            key={`${index}-${file.name}`}
            className="flex items-center justify-between gap-block px-frame py-action"
          >
            <div className="flex min-w-0 items-start gap-action">
              {/* ファイル名の 1 行目の中心にそろえる（#2371）。 */}
              <span className="pr-icon-line text-sm text-accent-fg">
                <FileText size={16} aria-hidden />
              </span>
              <div className="min-w-0 space-y-text">
                <p className="truncate text-sm text-fg" title={file.name}>
                  {file.name}
                </p>
                {/* 理由は名前の下に置き、375px でも名前を読める幅を残す。 */}
                {problem ? (
                  <StatusBadge
                    variant="warning"
                    label={t(PROBLEM_LABEL[problem])}
                  />
                ) : null}
                {problem && FORMAT_GUIDE[problem] && showConversionGuide ? (
                  <p className="text-xs text-fg-muted" data-testid="upload-selection-guide">
                    <MessageText text={t(FORMAT_GUIDE[problem])} />
                  </p>
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-action">
              <span className="tnum text-xs text-fg-muted">{formatByteSize(file.size)}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                iconOnly
                icon={X}
                aria-label={t("upload.selection.remove", { name: file.name })}
                onClick={() => onRemove(file)}
              />
            </div>
          </li>
        ))}
      </ul>
      </ListScrollRegion>
      {overLimit ? (
        <div id="upload-selection-over-limit">
          <Banner severity="warning">{overLimit}</Banner>
        </div>
      ) : null}
      <div className="flex justify-end">
        <Button
          ref={startRef}
          type="button"
          size="lg"
          icon={Upload}
          disabled={!limits || sendable.length === 0 || overLimit !== null}
          aria-describedby={overLimit ? "upload-selection-over-limit" : limits ? undefined : UPLOAD_POLICY_ERROR_ID}
          onClick={() => onStart(sendable)}
          className="w-full sm:w-auto"
        >
          {t("upload.selection.start", { count: sendable.length })}
        </Button>
      </div>
    </section>
  );
}
