import { useEffect, useRef, useState, type ReactNode } from "react";
import { CirclePlay, Clock3 } from "lucide-react";

import {
  elapsedMsBetween,
  elapsedMsSince,
  formatElapsedClock,
  type OperationTimestamp,
} from "../../lib/operation-timing";
import { Button } from "../ui/button";
import { MessageText } from "../ui/message-text";
import { Spinner } from "../ui/spinner";
import { TEXT_ICON_SIZE } from "../ui/text-icon";

/** 処理中表示の文言。製品の i18n で上書きできる。 */
export interface ProcessingLabels {
  /** 実行中の経過時間の見出し。 */
  elapsed: string;
  /** 完了後の所要時間の見出し。 */
  duration: string;
  /** `finalLabel` がないときの完了の文言。 */
  completed: string;
  cancel: string;
}

export const DEFAULT_PROCESSING_LABELS: ProcessingLabels = {
  elapsed: "経過時間",
  duration: "処理時間",
  completed: "処理が完了しました",
  cancel: "キャンセル",
};

/**
 * 処理が影響する最小領域。
 * 表示位置を座標ではなく情報構造で固定し、ページごとの漂流を防ぐ。
 */
export type ProcessingPlacement =
  | "page"
  | "workspace"
  | "panel"
  | "tab"
  | "result"
  | "action"
  | "job";

/**
 * 処理中の印。`spinner` は回す、`static` は回さない実行中の印（`CirclePlay`。同じ処理のスピナーをほかの場所〔実行の
 * 詳細の処理の経過の今の段〕が回している間。文字の位置を変えない。#3445）、`none` は印を出さない（起点のボタンが
 * `loading` を出している間）。
 */
export type ProcessingActivityIcon = "spinner" | "static" | "none";

/**
 * 処理中の表示の面。既定の "framed" は灰色の枠（`bg-surface-sunken`）で、処理中であることを 3 製品で同じ見た目で示す
 * （#4649）。"plain" は、すでに灰色の枠を持つ部品（`TimedLoadingState`・処理の経過の帯など）の中に入れるときだけ使う。
 */
export type ProcessingSurface = "framed" | "plain";

/** 処理中の表示の灰色の枠（`TimedLoadingState` と単独の `ProcessingIndicator` で共通）。 */
export const PROCESSING_FRAME_CLASS = "rounded-md border border-border bg-surface-sunken";

/**
 * 前の内容を出したままの取り直しの表示を待つ時間（ms）。これより早く終わる取り直しは何も出さない（一瞬の点滅を避ける）。
 * 最初の読み込みの Skeleton は場所を確保するので待たない（components-reference「読み込み中」）。
 */
export const REFRESH_REVEAL_DELAY_MS = 300;

/**
 * 条件（検索語・絞り込み・ページ）を変えて取り直している間、前の条件の内容を薄くする class。薄くなるのは
 * `REFRESH_REVEAL_DELAY_MS` の後で、新しい内容が届いたらすぐ戻す（transition-delay は入るときだけ）。
 * 条件の変わらない取り直し（定期・invalidate）では薄くしない（内容はまだ正しい）。
 */
export function staleContentClass(stale: boolean): string {
  return stale
    ? "opacity-60 transition-opacity delay-300 duration-150 ease-out motion-reduce:transition-none"
    : "transition-opacity duration-150 ease-out motion-reduce:transition-none";
}

/** `active` になってから `delayMs` 経つまで false を返す（`delayMs` が 0 なら常に true）。 */
function useRevealAfter(active: boolean, delayMs: number): boolean {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (delayMs <= 0) return undefined;
    if (!active) {
      setRevealed(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setRevealed(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [active, delayMs]);
  return delayMs <= 0 || !active || revealed;
}

export interface UseOperationTimingOptions {
  active: boolean;
  /** 同じ component instance で別処理へ切り替わるとき timer をリセットする識別子。 */
  operationKey?: string | number | null;
  /** durable job 等、server が返す開始/終了時刻。未指定時は component 側で開始時刻を保持する。 */
  startedAt?: OperationTimestamp;
  finishedAt?: OperationTimestamp;
  /** server が確定済みの所要時間を返す場合に使用する。 */
  elapsedMs?: number | null;
}

export interface OperationTiming {
  active: boolean;
  elapsedMs: number;
  elapsedClock: string;
}

/**
 * client request と durable job の両方で使う共通 timer。
 * interval が background tab で間引かれても毎回 Date.now() から再計算する。
 */
export function useOperationTiming({
  active,
  operationKey = null,
  startedAt,
  finishedAt,
  elapsedMs: reportedElapsedMs,
}: UseOperationTimingOptions): OperationTiming {
  const localStartRef = useRef<{ key: string | number | null; at: number | null }>({
    key: operationKey,
    at: active ? Date.now() : null,
  });
  const wasActiveRef = useRef(active);
  const [nowMs, setNowMs] = useState(() => Date.now());

  if (
    active &&
    (!wasActiveRef.current ||
      localStartRef.current.at === null ||
      localStartRef.current.key !== operationKey)
  ) {
    localStartRef.current = { key: operationKey, at: Date.now() };
  } else if (!active && (wasActiveRef.current || localStartRef.current.key !== operationKey)) {
    localStartRef.current = { key: operationKey, at: null };
  }
  wasActiveRef.current = active;

  useEffect(() => {
    if (!active) return undefined;
    const update = () => setNowMs(Date.now());
    update();
    const timer = window.setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [active, operationKey]);

  const externalElapsed = elapsedMsBetween(startedAt, finishedAt, nowMs);
  const localStart = localStartRef.current.at;
  const elapsedMs =
    !active && reportedElapsedMs != null
      ? Math.max(0, reportedElapsedMs)
      : externalElapsed ?? (localStart === null ? 0 : elapsedMsSince(localStart, nowMs));

  return {
    active,
    elapsedMs,
    elapsedClock: formatElapsedClock(elapsedMs),
  };
}

export interface ProcessingIndicatorProps extends UseOperationTimingOptions {
  label: string;
  finalLabel?: string;
  onCancel?: () => void;
  placement?: ProcessingPlacement;
  className?: string;
  testId?: string;
  /**
   * 同じ operation の主ボタンが loading の場合は "none"、同じ処理の別の場所（実行の詳細の処理の経過の今の段）が回して
   * いる場合は "static" にして、動的 icon を 1 つへ絞る。
   */
  activityIcon?: ProcessingActivityIcon;
  /** 別の live region が状態遷移を通知する場合は false にして二重読み上げを避ける。 */
  announceActivity?: boolean;
  labels?: Partial<ProcessingLabels>;
  /** 既定は灰色の枠。灰色の枠を持つ部品の中に入れるときだけ "plain"。 */
  surface?: ProcessingSurface;
  /**
   * `active` になってから表示するまで待つ時間（ms。既定 0）。前の内容を出したままの取り直しには
   * `REFRESH_REVEAL_DELAY_MS` を渡し、早く終わる取り直しで点滅させない。前の案内の枠・空の状態と入れ替えて出すときは渡さない（messaging.md §3.4.3）。
   */
  revealDelayMs?: number;
}

/**
 * 処理ラベル・spinner・経過時間・取消を一列にまとめた全画面共通表示。
 *
 * 処理の名前と経過時間は横 1 行に並べる（#7341）。置かれた領域が狭いとき（container query。#4649）は「経過時間」の
 * 文字を省いて時計の印と時間だけにし、長い名前は切らずに折り返す。取り消しのボタンなどで名前の幅が 10rem を下回る
 * ときだけ、右の列を下へ回す。時間がかかっていることの案内の文は出さない（D-7341）。
 */
export function ProcessingIndicator({
  label,
  finalLabel,
  onCancel,
  placement = "panel",
  className = "",
  testId,
  activityIcon = "spinner",
  announceActivity = true,
  labels: labelOverrides,
  surface = "framed",
  revealDelayMs = 0,
  ...timingOptions
}: ProcessingIndicatorProps) {
  const labels = { ...DEFAULT_PROCESSING_LABELS, ...labelOverrides };
  const timing = useOperationTiming(timingOptions);
  const displayLabel = timing.active ? label : finalLabel ?? labels.completed;
  const showActivityIcon = activityIcon === "spinner";
  const revealed = useRevealAfter(timing.active, revealDelayMs);
  if (!revealed) return null;

  return (
    <div
      className={`@container/processing pr-message-text grid w-full min-w-0 gap-action ${
        surface === "framed" ? `${PROCESSING_FRAME_CLASS} px-frame py-action` : ""
      } ${className}`}
      aria-busy={timing.active}
      data-processing-surface={surface}
      data-processing-placement={placement}
      data-processing-activity-icon={activityIcon}
      data-testid={testId}
    >
      {timing.active && announceActivity ? (
        <span className="sr-only" role="status">
          {label}
        </span>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-action">
        {/* 印は折り返した文字の 1 行目の中心にそろえ（#2371）、1 行目を右の経過時間（高さ 1.75rem）の中央の高さに置く。 */}
        {/* eslint-disable-next-line design-system/spacing -- 経過時間の枠の高さから、1 行目の文字の中心を求める。 */}
        <span className="flex min-w-0 shrink grow basis-40 items-start gap-action pt-[calc((1.75rem-1lh)/2)] text-sm font-medium text-fg">
          {timing.active && showActivityIcon ? (
            <span className="pr-icon-line">
              <Spinner size={16} className="text-accent-fg" />
            </span>
          ) : timing.active && activityIcon === "static" ? (
            <span className="pr-icon-line text-accent-fg" data-processing-static-icon="true">
              <CirclePlay size={16} aria-hidden="true" />
            </span>
          ) : !timing.active && activityIcon !== "none" ? (
            <span className="pr-icon-line text-fg-muted">
              <Clock3 size={16} aria-hidden="true" />
            </span>
          ) : null}
          {/* e2e は見える処理の名前を data-processing-label で探す（class で探さない）。 */}
          <span className="min-w-0 break-words" data-processing-label="true">
            <MessageText text={displayLabel} />
          </span>
        </span>
        {/* 右の列: 経過時間（と取り消し）だけ。 */}
        <span className="flex shrink-0 items-center gap-action">
          <span
            className="inline-flex min-h-7 items-center gap-action whitespace-nowrap rounded-md border border-border bg-surface px-action py-text text-xs font-medium text-fg-muted"
            role="timer"
            aria-live="off"
            aria-label={`${timing.active ? labels.elapsed : labels.duration} ${timing.elapsedClock}`}
            data-testid={testId ? `${testId}-timer` : undefined}
          >
            <Clock3 size={TEXT_ICON_SIZE.xs} aria-hidden="true" />
            <span className="hidden @md/processing:inline">{timing.active ? labels.elapsed : labels.duration}</span>
            <span className="text-right font-sans tabular-nums text-fg @md/processing:min-w-[3.25rem]">
              {timing.elapsedClock}
            </span>
          </span>
          {timing.active && onCancel ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onCancel}
            >
              {labels.cancel}
            </Button>
          ) : null}
        </span>
      </div>
    </div>
  );
}

export interface TimedLoadingStateProps {
  label: string;
  children?: ReactNode;
  operationKey?: string | number | null;
  startedAt?: OperationTimestamp;
  onCancel?: () => void;
  placement?: ProcessingPlacement;
  className?: string;
  testId?: string;
  activityIcon?: ProcessingActivityIcon;
  labels?: Partial<ProcessingLabels>;
}

/**
 * Skeleton/結果領域の寸法を保ったまま共通 timer を付ける loading container。
 *
 * 常に灰色の枠で、置かれた領域の全幅を使う（枠を外す指定は持たない。#4649）。中の Skeleton は読み込み後の内容と
 * 同じ形・高さにする。読み込み後に何も出ない場所では children を渡さず、処理の名前と経過時間の 1 行だけにする（#7341）。
 */
export function TimedLoadingState({
  label,
  children,
  operationKey,
  startedAt,
  onCancel,
  placement = "panel",
  className = "",
  testId,
  activityIcon,
  labels,
}: TimedLoadingStateProps) {
  const effectiveActivityIcon = activityIcon ?? (placement === "result" ? "none" : "spinner");

  return (
    <section
      className={`grid w-full min-w-0 gap-block ${PROCESSING_FRAME_CLASS} p-frame ${className}`}
      aria-busy="true"
      aria-label={label}
      data-processing-placement={placement}
      data-testid={testId}
    >
      <ProcessingIndicator
        active
        label={label}
        operationKey={operationKey}
        startedAt={startedAt}
        onCancel={onCancel}
        placement={placement}
        testId={testId ? `${testId}-processing` : undefined}
        activityIcon={effectiveActivityIcon}
        labels={labels}
        surface="plain"
      />
      {children}
    </section>
  );
}
