import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import {
  FIXED_SPLIT_DIVIDER_SIZE_PX,
  nextFixedSplitWideEnough,
  FIXED_SPLIT_STORAGE_PREFIX,
  FIXED_SPLIT_DEFAULT_MIN_PANE_WIDTH_PX,
  FIXED_SPLIT_KEYBOARD_FAST_STEP_PX,
  FIXED_SPLIT_KEYBOARD_STEP_PX,
  SPLIT_DIVIDER_CLICK_SLOP_PX,
  adjustFixedSplitFraction,
  clampFixedSplitFractionToPaneWidths,
  fixedSplitFractionBounds,
  fixedSplitGridTemplateColumns,
  fixedSplitStateForFraction,
  fixedSplitStateForRatio,
  fixedSplitStorageKey,
  fixedSplitValueText,
  nextFixedSplitStateFromFraction,
  parseFixedSplitStorageValue,
  serializeFixedSplitState,
  type FixedSplitPaneState,
  type FixedSplitRatio,
} from "../../lib/fixed-split-pane";
import { cn } from "../../lib/utils";
import { Tooltip } from "../ui/tooltip";

/** 分割ペインの文言。製品の i18n で上書きできる。 */
export interface FixedSplitPaneLabels {
  /** divider（role="separator"）の読み上げ名。 */
  separator: string;
  /** divider の操作の案内（divider の Tooltip と説明。ドラッグの代わりのクリックを知らせる。#6303）。 */
  hint: string;
  equal: string;
  leftWide: string;
  rightWide: string;
}

export const DEFAULT_FIXED_SPLIT_PANE_LABELS: FixedSplitPaneLabels = {
  separator: "左右ペインの表示比率",
  hint: "ドラッグ・左右の矢印キーで調整・クリックか Enter で表示比率を切替・Home で 1:1 に戻す",
  equal: "左右 1:1",
  leftWide: "左を広く表示",
  rightWide: "右を広く表示",
};

export interface FixedSplitPaneProps {
  splitId: string;
  /**
   * 左の中身。関数を渡すと、今の実際の並び（true = 左右、false = 縦積み）を受け取る（#7533）。
   * 並びは画面の幅だけでなく置き場所の幅でも決まるので、呼び出し元で media query から推測しない。
   */
  left: ReactNode | ((sideBySide: boolean) => ReactNode);
  right: ReactNode;
  className?: string;
  leftClassName?: string;
  rightClassName?: string;
  minLeftPaneWidthPx?: number;
  minRightPaneWidthPx?: number;
  /** 比率を保存する localStorage key の前置き（既定 `production-ready.fixedSplitPane`）。 */
  storagePrefix?: string;
  labels?: Partial<FixedSplitPaneLabels>;
}

// 保存が無い・壊れているときは、すべての画面で左右 1:1（50%）から始める（#1572）。
// 利用者が分割線を動かした位置は localStorage に残り、次からはそれを優先する。
function readStoredState(splitId: string, storagePrefix: string): FixedSplitPaneState {
  const fallbackState = fixedSplitStateForRatio("equal");
  if (typeof window === "undefined") return fallbackState;
  try {
    const value = window.localStorage.getItem(fixedSplitStorageKey(splitId, storagePrefix));
    return parseFixedSplitStorageValue(value, fallbackState);
  } catch {
    return fallbackState;
  }
}

function valueText(ratio: FixedSplitRatio, labels: FixedSplitPaneLabels) {
  if (ratio === "leftWide") return labels.leftWide;
  if (ratio === "rightWide") return labels.rightWide;
  return labels.equal;
}

export function FixedSplitPane({
  splitId,
  left,
  right,
  className,
  leftClassName,
  rightClassName,
  minLeftPaneWidthPx = FIXED_SPLIT_DEFAULT_MIN_PANE_WIDTH_PX,
  minRightPaneWidthPx = FIXED_SPLIT_DEFAULT_MIN_PANE_WIDTH_PX,
  storagePrefix = FIXED_SPLIT_STORAGE_PREFIX,
  labels: labelOverrides,
}: FixedSplitPaneProps) {
  const labels = { ...DEFAULT_FIXED_SPLIT_PANE_LABELS, ...labelOverrides };
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragStartXRef = useRef(0);
  const dragStartFractionRef = useRef(0.5);
  const dragAvailableWidthRef = useRef(1);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  // 直前の押下が divider を動かしたか（動かしたら続く click で比率を切り替えない）。
  const draggedRef = useRef(false);
  const previousBodyCursorRef = useRef("");
  const previousBodyUserSelectRef = useRef("");
  const [splitState, setSplitState] = useState<FixedSplitPaneState>(() =>
    readStoredState(splitId, storagePrefix)
  );
  const [isDragging, setIsDragging] = useState(false);
  const [rootWidth, setRootWidth] = useState(0);
  // 横並びにできる幅か。境目の近くで幅が揺れても横並びと縦積みを往復しないよう、横並びから
  // 縦積みへ戻すのは境目より少し狭くなったときだけにする（nextFixedSplitWideEnough。#1222）。
  const [wideEnough, setWideEnough] = useState(false);
  const splitThreshold = minLeftPaneWidthPx + FIXED_SPLIT_DIVIDER_SIZE_PX + minRightPaneWidthPx;
  const [isDesktopViewport, setIsDesktopViewport] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia("(min-width: 1280px)").matches
  );

  useEffect(() => {
    setSplitState(readStoredState(splitId, storagePrefix));
  }, [splitId, storagePrefix]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(fixedSplitStorageKey(splitId, storagePrefix), serializeFixedSplitState(splitState));
    } catch {
      // Storage が無効な環境では現在セッション内の state だけで動かす。
    }
  }, [splitId, splitState, storagePrefix]);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const updateWidth = () => {
      const width = root.clientWidth;
      setRootWidth(width);
      setWideEnough((current) => nextFixedSplitWideEnough(current, width, splitThreshold));
    };
    updateWidth();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateWidth);
      return () => window.removeEventListener("resize", updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(root);
    return () => observer.disconnect();
  }, [splitThreshold]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 1280px)");
    const updateViewport = () => setIsDesktopViewport(mediaQuery.matches);
    updateViewport();
    mediaQuery.addEventListener("change", updateViewport);
    return () => mediaQuery.removeEventListener("change", updateViewport);
  }, []);

  const availableWidth = useCallback(() => {
    const rootWidth = rootRef.current?.clientWidth ?? 0;
    return Math.max(rootWidth - FIXED_SPLIT_DIVIDER_SIZE_PX, 1);
  }, []);

  const measuredAvailableWidth = Math.max(rootWidth - FIXED_SPLIT_DIVIDER_SIZE_PX, 1);
  const splitLayout = isDesktopViewport && wideEnough;
  const constrainedLeftFraction =
    rootWidth > 0
      ? clampFixedSplitFractionToPaneWidths(
          splitState.leftFraction,
          measuredAvailableWidth,
          minLeftPaneWidthPx,
          minRightPaneWidthPx
        )
      : splitState.leftFraction;
  const fractionBounds = fixedSplitFractionBounds(
    measuredAvailableWidth,
    minLeftPaneWidthPx,
    minRightPaneWidthPx
  );

  const style = useMemo(
    () =>
      ({
        "--fixed-split-columns": fixedSplitGridTemplateColumns(constrainedLeftFraction),
      }) as CSSProperties,
    [constrainedLeftFraction]
  );

  const applyDragDocumentState = useCallback(() => {
    if (typeof document === "undefined") return;
    previousBodyCursorRef.current = document.body.style.cursor;
    previousBodyUserSelectRef.current = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, []);

  const resetDragDocumentState = useCallback(() => {
    if (typeof document === "undefined") return;
    document.body.style.cursor = previousBodyCursorRef.current;
    document.body.style.userSelect = previousBodyUserSelectRef.current;
  }, []);

  const setRatio = useCallback((ratio: FixedSplitRatio) => {
    setSplitState(fixedSplitStateForRatio(ratio));
  }, []);

  const cycleRatio = useCallback(() => {
    setSplitState((current) => nextFixedSplitStateFromFraction(current.leftFraction));
  }, []);

  const adjustFraction = useCallback(
    (deltaPx: number) => {
      setSplitState((current) =>
        fixedSplitStateForFraction(
          adjustFixedSplitFraction(
            current.leftFraction,
            deltaPx,
            availableWidth(),
            minLeftPaneWidthPx,
            minRightPaneWidthPx
          )
        )
      );
    },
    [availableWidth, minLeftPaneWidthPx, minRightPaneWidthPx]
  );

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture 非対応の環境では window listener だけで継続する。
    }

    cleanupDragRef.current?.();
    dragStartXRef.current = event.clientX;
    dragStartFractionRef.current = constrainedLeftFraction;
    dragAvailableWidthRef.current = availableWidth();
    draggedRef.current = false;
    applyDragDocumentState();
    setIsDragging(true);

    const handlePointerMove = (moveEvent: globalThis.PointerEvent) => {
      const deltaPx = moveEvent.clientX - dragStartXRef.current;
      if (!draggedRef.current && Math.abs(deltaPx) < SPLIT_DIVIDER_CLICK_SLOP_PX) return;
      draggedRef.current = true;
      const nextFraction = adjustFixedSplitFraction(
        dragStartFractionRef.current,
        deltaPx,
        dragAvailableWidthRef.current,
        minLeftPaneWidthPx,
        minRightPaneWidthPx
      );
      setSplitState(fixedSplitStateForFraction(nextFraction));
    };

    const finishDrag = (shouldUpdateState = true) => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
      resetDragDocumentState();
      if (shouldUpdateState) setIsDragging(false);
      cleanupDragRef.current = null;
    };

    const handlePointerEnd = () => {
      finishDrag();
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerEnd);
    window.addEventListener("pointercancel", handlePointerEnd);
    cleanupDragRef.current = () => finishDrag(false);
  }

  // ドラッグの代わり（WCAG 2.2 の 2.5.7。#6303）: 動かさずに押して離したら、Enter と同じく表示比率を切り替える。
  function handleClick(event: MouseEvent<HTMLDivElement>) {
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    // ダブルクリックの 2 回目（detail 2 以上）は無視する（2 段進めない。run-stop.ts と同じ）。キーボード・支援技術の click は 0。
    if (event.detail > 1) return;
    cycleRatio();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      cycleRatio();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      adjustFraction(-(event.shiftKey ? FIXED_SPLIT_KEYBOARD_FAST_STEP_PX : FIXED_SPLIT_KEYBOARD_STEP_PX));
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      adjustFraction(event.shiftKey ? FIXED_SPLIT_KEYBOARD_FAST_STEP_PX : FIXED_SPLIT_KEYBOARD_STEP_PX);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setRatio("equal");
    }
  }

  return (
    <div
      className={cn("fixed-split-pane", className)}
      ref={rootRef}
      style={style}
      data-testid={`fixed-split-pane-${splitId}`}
      data-split-ratio={fixedSplitValueText(splitState.ratio)}
      data-split-left-fraction={constrainedLeftFraction.toFixed(4)}
      data-split-layout={splitLayout ? "split" : "stacked"}
    >
      <div
        className={cn("fixed-split-pane__panel fixed-split-pane__panel--left min-w-0", leftClassName)}
        data-split-pane-side="left"
        data-testid={`fixed-split-pane-${splitId}-left`}
      >
        {typeof left === "function" ? left(splitLayout) : left}
      </div>
      <Tooltip content={labels.hint}>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={labels.separator}
          aria-valuemin={Math.ceil(fractionBounds.minFraction * 100)}
          aria-valuemax={Math.floor(fractionBounds.maxFraction * 100)}
          aria-valuenow={Math.round(constrainedLeftFraction * 100)}
          aria-valuetext={`${valueText(splitState.ratio, labels)} ${Math.round(constrainedLeftFraction * 100)}%`}
          tabIndex={0}
          className="fixed-split-pane__divider"
          data-dragging={isDragging ? "true" : "false"}
          data-testid={`fixed-split-pane-${splitId}-divider`}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          onPointerDown={handlePointerDown}
        >
          <span className="fixed-split-pane__line" aria-hidden="true" />
          <span className="fixed-split-pane__grip" aria-hidden="true">
            <span className="fixed-split-pane__dot" />
            <span className="fixed-split-pane__dot" />
            <span className="fixed-split-pane__dot" />
          </span>
        </div>
      </Tooltip>
      <div
        className={cn("fixed-split-pane__panel fixed-split-pane__panel--right min-w-0", rightClassName)}
        data-split-pane-side="right"
        data-testid={`fixed-split-pane-${splitId}-right`}
      >
        {right}
      </div>
    </div>
  );
}
