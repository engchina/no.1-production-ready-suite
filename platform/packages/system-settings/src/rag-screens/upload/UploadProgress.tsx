import { Button, MessageText, ProcessingIndicator } from "@production-ready/ui";
import { ArrowUpCircle, CheckCircle2, CircleStop, Clock3 } from "lucide-react";
import { useEffect, useRef } from "react";

import { t } from "../lib/i18n";
import {
  formatByteSize,
  uploadFileProgresses,
  uploadProgressPercent,
  type UploadFileProgress,
  type UploadFileSendState,
  type UploadProgress,
} from "../lib/upload-requests";

/**
 * 送信中の表示（#306）。件数と経過時間（`ProcessingIndicator`）に、送信済み / 合計のバイト数と割合を添える。
 * 送り終えた後は保存先への保存・文書の登録を待っていることを示す（100% のまま止まって見えないように）。
 * 複数のファイルを送るときは、ファイルごとの送信済み / 大きさと状態も示す。
 */
export function UploadSendingState({
  fileCount,
  files = [],
  progress,
  note,
  onCancel,
  cancelling = false,
}: {
  fileCount: number;
  /** 送るファイル（送る順。上限を超えて送らないファイルは除く）。 */
  files?: readonly Pick<File, "name" | "size">[];
  progress: UploadProgress | null;
  /** 送っている間の案内（画面を離れたときの扱いなど）。送り終えたら、保存を待っている案内に替わる。 */
  note?: string;
  /** 送信の中止（#7985）。全体を送り終えた後は、サーバーが保存を続けて止められないので出さない。 */
  onCancel?: () => void;
  /** 中止を押した後、送り終えた分の保存の結果を待っている。 */
  cancelling?: boolean;
}) {
  // 押した「アップロードを開始」はこの表示と入れ替わって消えるので、フォーカスを受け取る（#7971）。
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) rootRef.current?.focus({ preventScroll: true });
  }, []);
  const percent = progress ? uploadProgressPercent(progress) : 0;
  const hasBytes = progress !== null && progress.totalBytes > 0;
  const summary = hasBytes
    ? t("upload.progress.sent", {
        sent: formatByteSize(progress.sentBytes),
        total: formatByteSize(progress.totalBytes),
        percent,
      })
    : "";
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="group"
      aria-label={t("upload.uploading", { count: fileCount })}
      className="grid min-w-0 gap-action rounded-md"
      data-testid="upload-sending"
    >
      <div className="flex min-w-0 flex-col gap-action sm:flex-row sm:items-center">
        <div className="min-w-0 sm:flex-1">
          <ProcessingIndicator
            active
            placement="action"
            label={t("upload.uploading", { count: fileCount })}
            testId="upload-processing"
          />
        </div>
        {onCancel && percent < 100 ? (
          <Button
            type="button"
            variant="secondary"
            tone="danger"
            icon={CircleStop}
            loading={cancelling}
            disabled={cancelling}
            onClick={onCancel}
            className="self-start sm:self-auto"
          >
            {t("upload.progress.cancel")}
          </Button>
        ) : null}
      </div>
      {hasBytes ? (
        <div className="grid min-w-0 gap-action" data-testid="upload-progress">
          <div
            data-surface-tint="neutral"
            className="h-2 overflow-hidden rounded-full bg-surface-hover"
            role="progressbar"
            aria-label={t("upload.progress.aria")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={summary}
          >
            {/* 割合だけは送信の進み具合で決まるため inline style にする（色・高さはトークン）。
                幅ではなく transform で伸ばし、layout を動かさない。 */}
            <div
              className="h-full w-full origin-left bg-accent-emphasis transition-transform duration-300 motion-reduce:transition-none"
              style={{ transform: `scaleX(${percent / 100})` }}
            />
          </div>
          <p className="tnum text-xs text-fg-muted" data-testid="upload-progress-bytes">
            {summary}
          </p>
          {percent >= 100 ? (
            <p className="text-xs text-fg-muted" data-testid="upload-progress-saving">
              <MessageText text={t("upload.progress.saving")} />
            </p>
          ) : note ? (
            <p className="text-xs text-fg-muted" data-testid="upload-progress-note">
              <MessageText text={note} />
            </p>
          ) : null}
          {files.length > 1 ? (
            <UploadFileProgressList items={uploadFileProgresses(files, progress.sentBytes)} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const FILE_STATE_LABEL_KEYS = {
  waiting: "upload.progress.state.waiting",
  sending: "upload.progress.state.sending",
  sent: "upload.progress.state.sent",
} as const satisfies Record<UploadFileSendState, string>;

/**
 * ファイルごとの送信状況（#306）。状態は色だけでなくアイコンと文言で示す。件数が多いときは一覧の中で
 * 縦にスクロールし、ページを伸ばさない。進み具合の読み上げは全体の progressbar に任せ、ここは live にしない。
 */
function UploadFileProgressList({ items }: { items: UploadFileProgress[] }) {
  return (
    <ul
      className="bounded-scroll-area divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface"
      aria-label={t("upload.progress.files")}
      data-testid="upload-file-progress"
    >
      {items.map((item, index) => (
        // 同じ名前のファイルを選べるため、送る順の位置を key に含める。
        <li
          key={`${index}-${item.name}`}
          className="flex min-w-0 items-start gap-action px-frame py-action"
          data-state={item.state}
          data-testid="upload-file-progress-item"
        >
          <span className="pr-icon-line text-sm">
            <FileSendStateIcon state={item.state} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-text sm:flex-row sm:items-center sm:justify-between sm:gap-block">
            <span className="truncate text-sm text-fg" title={item.name}>
              {item.name}
            </span>
            <span className="tnum shrink-0 text-xs text-fg-muted">
              {t(FILE_STATE_LABEL_KEYS[item.state])}
              {" · "}
              {t("upload.progress.fileBytes", {
                sent: formatByteSize(item.sentBytes),
                total: formatByteSize(item.totalBytes),
              })}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function FileSendStateIcon({ state }: { state: UploadFileSendState }) {
  switch (state) {
    case "sending":
      // 回るスピナーは上の送信全体の表示の 1 つだけにする。送信中のファイルは静止したアイコンと文言で示す
      // （同じ処理のスピナーは 1 つ。messaging §3.7、#416）。
      return <ArrowUpCircle size={16} className="text-accent-fg" aria-hidden />;
    case "sent":
      return <CheckCircle2 size={16} className="text-success-fg" aria-hidden />;
    default:
      return <Clock3 size={16} className="text-fg-muted" aria-hidden />;
  }
}
