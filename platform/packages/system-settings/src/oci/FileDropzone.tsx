import {
  useEffect,
  useId,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  FileSpreadsheet,
  FileText,
  Upload,
} from "lucide-react";

import { t } from "./messages";
import { validateFileDropzoneSelection, type FileDropzoneRejectReason } from "./fileDropzone";
import { MessageText, cn, ClearActionButton, Disclosure, ProcessingIndicator } from "@production-ready/ui";
import {
  FieldError,
  FieldLabel,
  Spinner,
} from "@production-ready/ui";

export type FileDropzoneIcon = "file" | "spreadsheet" | "upload";

const fileDropzoneIcons: Record<FileDropzoneIcon, typeof FileText> = {
  file: FileText,
  spreadsheet: FileSpreadsheet,
  upload: Upload,
};

export interface FileDropzoneProps {
  /**
   * 枠の形（#7500）。`area`（既定）は中身を読み込むファイル（Excel・CSV・SQL・文書）の大きい枠、`compact` は中身を
   * 見ない鍵・証明書（PEM・Wallet・CA 証明書）の 1 行の枠。
   */
  variant?: "area" | "compact";
  /** 入力の id（検証の失敗でフォーカスを移す画面が渡す）。 */
  id?: string;
  label: string;
  ariaLabel?: string;
  accept: string;
  /** 受け付ける形式。`area` は枠の中に小さく出す。 */
  formatLabel: string;
  /** 1 ファイルの行数・サイズの上限（`area` だけ。形式の後ろに出す）。 */
  maxRows?: number;
  maxBytes?: number;
  /** 枠の中に足す行（`area` だけ。対応形式の説明など）。 */
  details?: ReactNode;
  /** 閉じた「列構成と記入ルール」の中身（`area` だけ。枠の下）。 */
  guide?: ReactNode;
  /** 形式・件数をここで確かめず、選んだファイルをそのまま渡す（画面がファイルごとに理由を出すとき）。 */
  acceptAll?: boolean;
  multiple?: boolean;
  selectedText?: string;
  selectedCount?: number;
  actionText?: string;
  activeText?: string;
  replaceText?: string;
  addText?: string;
  loadingText?: string;
  clearText?: string;
  clearAriaLabel?: string;
  /** 補足。`area` は枠の上（何を選ぶか）、`compact` は枠の下。 */
  hint?: string;
  /** ラベルの行の右端。状態（`StatusBadge`。#6255）か、テンプレート・書き出しのボタン（size="sm"）。 */
  labelAside?: ReactNode;
  errorText?: string;
  icon?: FileDropzoneIcon;
  required?: boolean;
  disabled?: boolean;
  loading?: boolean;
  clearDisabled?: boolean;
  resetSignal?: string | number;
  className?: string;
  /**
   * ドロップ領域とラベルの行（状態のバッジ）だけに付けるクラス（段の幅など）。補足・エラーの文は外枠の幅で
   * 折り返し、狭めない（FormGrid の行に 1 つの欄の補足は行の幅。#5817・#6255）。
   */
  controlClassName?: string;
  dataTestId?: string;
  onFiles: (files: File[]) => void | Promise<void>;
  onClear?: () => void;
  onReject?: (reason: FileDropzoneRejectReason) => void;
}

/**
 * 全画面共通のファイル選択 / drag & drop 入力（3 製品で 1 つの実装。#6296・#7500）。
 *
 * `area` の並びは「ラベルとテンプレート → 補足 → 枠（主な文・形式と上限）→ 列構成と記入ルール」。
 *
 * `compact` の中の文（主な文と、右の形式・操作の表示）は切らない。1 行に入る幅では今までどおり 1 行（入力欄と同じ md の高さ）で、
 * 入らない幅（375px・狭い列・長いファイル名）では、形式・操作の表示を主な文の下へ回し、それでも入らない文は
 * 枠の中で折り返す。高さは中身に合わせて伸びる（最小は md）。画面の幅ではなく、置いた場所の幅と文の長さで決まる。
 */
export function FileDropzone({
  variant = "area",
  id,
  label,
  ariaLabel = label,
  accept,
  formatLabel,
  maxRows,
  maxBytes,
  details,
  guide,
  acceptAll = false,
  multiple = false,
  selectedText = "",
  selectedCount = 0,
  actionText = t(variant === "area" ? "common.fileDropzone.areaAction" : "common.fileDropzone.action"),
  activeText = t("common.fileDropzone.active"),
  replaceText = t("common.fileDropzone.replace"),
  addText = t("common.fileDropzone.add"),
  loadingText = t("common.fileDropzone.loading"),
  clearText = t("common.fileDropzone.clear"),
  clearAriaLabel,
  hint = "",
  labelAside,
  errorText = "",
  icon = "upload",
  required = false,
  disabled = false,
  loading = false,
  clearDisabled,
  resetSignal = 0,
  className,
  controlClassName,
  dataTestId,
  onFiles,
  onClear,
  onReject,
}: FileDropzoneProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const area = variant === "area";
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const limitId = `${inputId}-limit`;
  const textId = `${inputId}-text`;
  const detailsId = `${inputId}-details`;
  const Icon = fileDropzoneIcons[icon];
  const hasSelection = Boolean(selectedText) || selectedCount > 0;
  const interactionDisabled = disabled || loading;
  const clearIsDisabled = clearDisabled ?? !hasSelection;
  const dragDepthRef = useRef(0);
  const [isDragActive, setIsDragActive] = useState(false);
  const [validationError, setValidationError] = useState("");
  // 後に起きた方を出す。断った理由は、呼び出し側の誤りが新しくなったら消す。
  const visibleError = validationError || errorText;
  const describedBy = [
    area && hasSelection ? textId : "",
    hint ? hintId : "",
    area ? limitId : "",
    area && details ? detailsId : "",
    visibleError ? errorId : "",
  ]
    .filter(Boolean)
    .join(" ");

  useEffect(() => {
    if (interactionDisabled) {
      dragDepthRef.current = 0;
      setIsDragActive(false);
    }
  }, [interactionDisabled]);

  useEffect(() => {
    dragDepthRef.current = 0;
    setIsDragActive(false);
    setValidationError("");
  }, [resetSignal]);

  useEffect(() => {
    if (errorText) setValidationError("");
  }, [errorText]);

  const acceptFiles = (files: FileList | File[]) => {
    const candidates = Array.from(files);
    if (candidates.length === 0) return;
    if (acceptAll) {
      void onFiles(candidates);
      return;
    }
    const result = validateFileDropzoneSelection(candidates, { accept, multiple });
    if (!result.accepted) {
      if (onReject) {
        onReject(result.reason);
      } else {
        setValidationError(
          result.reason === "multiple-files"
            ? t("common.fileDropzone.error.multiple", { formats: formatLabel })
            : t("common.fileDropzone.error.unsupported", { formats: formatLabel })
        );
      }
      return;
    }
    setValidationError("");
    void onFiles(result.files);
  };

  const handleDragEnter = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (interactionDisabled) return;
    dragDepthRef.current += 1;
    setIsDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!interactionDisabled) event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (interactionDisabled) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragActive(false);
    if (interactionDisabled) return;
    acceptFiles(event.dataTransfer.files);
  };

  const displayText = loading
    ? loadingText
    : isDragActive
      ? activeText
      : (area && selectedText ? t("common.fileDropzone.areaReplace", { name: selectedText }) : selectedText) ||
        (selectedCount > 0
          ? t("common.fileDropzone.selectedCount", { count: selectedCount })
          : actionText);

  const mark = loading ? (
    // eslint-disable-next-line design-system/restricted-syntax -- 欄の中の読み込みの印（経過時間は欄の下の ProcessingIndicator が出す）。
    <Spinner size={16} />
  ) : (
    <Icon size={area ? 20 : 16} />
  );
  const limits = [
    maxRows ? t("common.fileDropzone.rows", { count: maxRows }) : "",
    maxBytes ? `${Math.floor(maxBytes / (1024 * 1024))}MB` : "",
  ]
    .filter(Boolean)
    .join("・");
  const clearButton = onClear ? (
    <ClearActionButton
      size={area ? "sm" : "md"}
      disabled={clearIsDisabled || interactionDisabled}
      ariaLabel={clearAriaLabel ?? clearText}
      onClick={() => {
        setValidationError("");
        onClear();
      }}
      label={clearText}
    />
  ) : null;
  const hintLine = hint ? (
    <p id={hintId} className="text-xs font-normal leading-5 text-fg-muted">
      <MessageText text={hint} />
    </p>
  ) : null;
  const aside = area && hasSelection && clearButton ? <>{labelAside}{clearButton}</> : labelAside;

  return (
    <div
      className={cn("grid min-w-0 text-sm font-medium text-fg", area ? "gap-action" : "gap-text", className)}
      data-testid={dataTestId}
    >
      <div className="grid min-w-0 gap-text">
        {aside ? (
          <div className={cn("flex min-h-5 flex-wrap items-center justify-between gap-action", controlClassName)}>
            <FieldLabel htmlFor={inputId} label={label} required={required} />
            {area ? <div className="flex flex-wrap items-center gap-action">{aside}</div> : aside}
          </div>
        ) : (
          <FieldLabel htmlFor={inputId} label={label} required={required} />
        )}
        {area ? hintLine : null}
      </div>
      <div
        className={cn("grid min-w-0 grid-cols-1 gap-action", !area && "sm:grid-cols-[minmax(0,1fr)_auto]", controlClassName)}
      >
        <label
          htmlFor={inputId}
          data-testid={dataTestId ? `${dataTestId}-dropzone` : undefined}
          // e2e の共通の検査（`findClippedFileDropzoneTexts`）が、中の文が切れていないことを確かめる目印（#6296）。
          data-file-dropzone=""
          data-drag-active={String(isDragActive)}
          // 淡い面（ドラッグ中・選択済みは accent、エラーは danger）の上の文字を 4.5:1 にする（#1671）。
          data-surface-tint={
            interactionDisabled
              ? undefined
              : isDragActive || (!area && !visibleError && hasSelection)
                ? "accent"
                : !area && visibleError
                  ? "danger"
                  : undefined
          }
          aria-busy={loading}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            "touch-manipulation transition-[border-color,background-color,box-shadow] duration-200 ease-out motion-reduce:transition-none",
            "focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus-ring",
            area
              ? cn(
                  "flex min-w-0 flex-col items-center justify-center gap-text rounded-lg border-2 border-dashed bg-surface px-frame py-frame text-center",
                  interactionDisabled
                    ? "cursor-not-allowed border-border opacity-60"
                    : isDragActive
                      ? "cursor-copy border-accent-emphasis bg-accent-subtle"
                      : visibleError
                        ? "cursor-pointer border-danger-border hover:border-danger-fg"
                        : "cursor-pointer border-border hover:border-accent-emphasis"
                )
              : cn(
                  // 1 行のときは入力欄と同じ md の高さ（タッチ端末は 44px）。隣のクリアも同じ size（#613）。
                  // 文が 1 行に入らない幅では、高さを中身に合わせて伸ばす（文を切らない。#6296）。
                  "group flex min-h-[var(--control-height-md)] min-w-0 items-center gap-action rounded-md border border-dashed bg-surface-sunken px-frame py-text text-left",
                  interactionDisabled
                    ? "cursor-not-allowed border-border opacity-60"
                    : isDragActive
                      ? "cursor-copy border-accent-emphasis bg-accent-subtle ring-2 ring-focus-ring"
                      : visibleError
                        ? "cursor-pointer border-danger-border bg-danger-subtle hover:border-danger-fg"
                        : hasSelection
                          ? "cursor-pointer border-accent-emphasis bg-accent-subtle hover:border-accent-emphasis hover:bg-accent-subtle"
                          : "cursor-pointer border-border hover:border-accent-emphasis hover:bg-accent-subtle"
                )
          )}
        >
          {area ? (
            <>
              {/* 中央寄せの文も、箱は枠の幅にする（折り返しの幅を欄の補足と同じ検査で見る。#1891）。 */}
              <span className="grid h-5 place-items-center text-accent-fg" aria-hidden="true">
                {mark}
              </span>
              <span id={textId} data-file-dropzone-text="main" className="pr-message-text w-full min-w-0 text-sm font-medium text-fg">
                <MessageText text={displayText} />
              </span>
              <span
                id={limitId}
                data-file-dropzone-text="action"
                className="pr-message-text w-full min-w-0 text-xs font-normal text-fg-muted"
              >
                {limits ? `${formatLabel}・${t("common.fileDropzone.limits", { limits })}` : formatLabel}
              </span>
              {details ? <span id={detailsId} className="contents">{details}</span> : null}
            </>
          ) : (
            <>
              <span
                // 未選択の灰色の面は neutral、選択済み・ドラッグ中の淡青の面は accent。
                data-surface-tint={hasSelection || isDragActive ? "accent" : "neutral"}
                className={cn(
                  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md",
                  hasSelection || isDragActive
                    ? "bg-accent-subtle text-accent-fg"
                    : "bg-surface-hover text-fg-muted group-hover:bg-accent-subtle group-hover:text-accent-fg"
                )}
                aria-hidden="true"
              >
                {mark}
              </span>
              {/* 主な文と、形式・操作の表示。2 つが 1 行に入らなければ、表示を主な文の下へ回す（flex-wrap。#6296）。
                  主な文の基準の幅は文の長さ（flex-auto）なので、文を 2 行に割る前に表示が下へ回る。 */}
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-action gap-y-text">
                <span
                  data-file-dropzone-text="main"
                  // 文節で折り返し、長いファイル名は枠の中で折り返す（切らない。`.pr-message-text`）。
                  className="pr-message-text min-w-0 flex-auto text-sm font-semibold text-fg"
                >
                  {displayText}
                </span>
                <span
                  data-file-dropzone-text="action"
                  data-surface-tint={hasSelection ? "accent" : undefined}
                  className={cn(
                    "pr-message-text min-w-0 max-w-full rounded-md border px-action py-text text-xs font-semibold",
                    hasSelection
                      ? "border-accent-emphasis bg-accent-subtle text-accent-fg"
                      : "border-border bg-surface-sunken text-fg-muted"
                  )}
                >
                  {hasSelection ? (multiple ? addText : replaceText) : formatLabel}
                </span>
              </span>
            </>
          )}
          <input
            id={inputId}
            data-testid={dataTestId ? `${dataTestId}-input` : undefined}
            className="sr-only"
            type="file"
            accept={accept}
            multiple={multiple}
            // 読み込み中（loading）はネイティブの disabled にせず aria-disabled にし、選んだ入力にフォーカスを保つ。
            // ファイルの選択の画面は click の既定動作を止めて開かない（#355 / #835）。
            disabled={disabled || undefined}
            aria-disabled={loading && !disabled ? true : undefined}
            onClick={(event) => {
              if (loading) event.preventDefault();
            }}
            required={required}
            aria-label={ariaLabel}
            aria-required={required}
            aria-invalid={Boolean(visibleError)}
            aria-describedby={describedBy || undefined}
            onChange={(event) => {
              const input = event.currentTarget;
              if (!input.files?.length) return;
              acceptFiles(input.files);
              queueMicrotask(() => {
                input.value = "";
              });
            }}
          />
        </label>
        {area ? null : clearButton}
      </div>
      {/* 読み込み（アップロード）の間は、ほかの処理中と同じ灰色の枠と経過時間を欄の下に出す（#4649）。回る印は欄の中の 1 つだけ。 */}
      {loading ? (
        <ProcessingIndicator
          active
          label={loadingText}
          placement="action"
          activityIcon="none"
          testId={dataTestId ? `${dataTestId}-processing` : undefined}
        />
      ) : null}
      {area ? null : hintLine}
      <FieldError id={errorId} message={visibleError} />
      {area && guide ? (
        <Disclosure
          size="sm"
          surface="sunken"
          summary={t("common.fileDropzone.guide")}
          data-testid={dataTestId ? `${dataTestId}-guide` : undefined}
        >
          <div className="text-xs font-normal leading-relaxed text-fg-muted">{guide}</div>
        </Disclosure>
      ) : null}
    </div>
  );
}
