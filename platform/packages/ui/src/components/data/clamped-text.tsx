import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes } from "react";

import { cn } from "../../lib/utils";
import { isClampedOverflow } from "./row-title-button";

/** 省略するまでの最大行数。 */
export type ClampedTextMaxLines = 1 | 2 | 3;

const LINE_CLAMP_CLASS: Record<ClampedTextMaxLines, string> = {
  1: "line-clamp-1",
  2: "line-clamp-2",
  3: "line-clamp-3",
};

export interface ClampedTextProps extends Omit<HTMLAttributes<HTMLElement>, "children" | "title"> {
  /** 出す文（全文）。 */
  text: string;
  /** 省略するまでの行数（既定 2）。 */
  maxLines?: ClampedTextMaxLines;
  /** 要素（既定 `p`。ボタン・リンクの中など、ブロックの段落を置けない所は `span`）。 */
  as?: "p" | "span";
  /** 省略しているかが変わったとき（その場で全文を開く操作を、省略しているときだけ出す画面で使う）。 */
  onClampedChange?: (clamped: boolean) => void;
}

/**
 * 一覧の行の説明・コメントなど、全文を詳細で読める長い文を、行数で省略して出す（#6320）。
 *
 * - 語の途中でも折り返し（`overflow-wrap: anywhere`）、長い語で列の最小の幅を広げない。`maxLines` 行を超えたら
 *   末尾を「…」で省略する。
 * - **実際に省略しているときだけ** 全文を `title` に入れる（マウス）。キーボード・タッチでは、同じ行の名前の
 *   リンク・行の題名のボタンで開く詳細が全文を見せる。詳細の無い一覧では、その場で全文を開く操作を添える
 *   （`onClampedChange`）。全文を読む手段の無い文には使わない（折り返して全部を出す）。
 * - 名前・見出し・ラベルには使わない（切らずに折り返す。行の題名は `RowTitleButton`）。
 * - 製品は表のセルに `truncate` / `line-clamp-*` を手書きせず、この部品を使う。
 */
export function ClampedText({ text, maxLines = 2, as: Element = "p", className, onClampedChange, ...props }: ClampedTextProps) {
  const ref = useRef<HTMLElement | null>(null);
  const [clamped, setClamped] = useState(false);

  // 省略しているときだけ全文の title を付ける（幅が変わるたびに測り直す）。
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const measure = () => setClamped(isClampedOverflow(element));
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, maxLines]);

  const onClampedChangeRef = useRef(onClampedChange);
  useEffect(() => {
    onClampedChangeRef.current = onClampedChange;
  });
  useEffect(() => {
    onClampedChangeRef.current?.(clamped);
  }, [clamped]);

  return (
    <Element
      {...props}
      ref={(node: HTMLElement | null) => {
        ref.current = node;
      }}
      data-clamped-text=""
      title={clamped ? text : undefined}
      className={cn("block [overflow-wrap:anywhere]", LINE_CLAMP_CLASS[maxLines], className)}
    >
      {text}
    </Element>
  );
}
