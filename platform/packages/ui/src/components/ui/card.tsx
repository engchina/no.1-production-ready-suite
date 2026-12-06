import { createContext, useContext, type HTMLAttributes } from "react";

import { cn } from "../../lib/utils";

/**
 * カードの形（#6158）。
 * - `outlined`: 4 辺の枠と面を持つ箱。まとまりの中の独立した部品（入れ子のカード）と、ページの本文の外のカード。
 * - `plain`: 上の 1 本の線だけ（前に兄弟が無いときは線も無い）。地・角丸・左右の余白を持たず、内容の左端がページの題・節の見出しにそろう。
 *   ページの本文の直下のまとまり（節）に使う。
 */
export type CardVariant = "outlined" | "plain";

/**
 * 1 枚の面（`PageBody`・`SideSheet` の本文）からの `Card` の入れ子の深さ。面の直下は 0、面の外は -1。
 * 面になる入れ物が `value={0}` で囲む（`Card` は自分の中を +1 する）。
 */
export const CardDepthContext = createContext(-1);
const CardVariantContext = createContext<CardVariant>("outlined");

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * 既定は置かれた場所で決まる: 面（`PageBody`・`SideSheet` の本文）の直下は `plain`、
   * `Card` の中・面の外（ダイアログなど）は `outlined`。渡せば場所によらずその形にする。
   */
  variant?: CardVariant;
}

/** カード（まとまりの単位）。見出しは `CardHeader` + `CardTitle`、本文は `CardContent`。 */
export function Card({ className, variant, ...props }: CardProps) {
  const depth = useContext(CardDepthContext);
  const resolved = variant ?? (depth === 0 ? "plain" : "outlined");
  return (
    <CardDepthContext.Provider value={depth < 0 ? depth : depth + 1}>
      <CardVariantContext.Provider value={resolved}>
        <div
          data-card-variant={resolved}
          className={cn(
            resolved === "plain"
              ? // 本文の先頭のまとまりは、ページの見出しのすぐ下なので線を引かない。
                // 線は前のまとまりとの区切りにだけ引く: 前に兄弟があるとき、または Card だけを包む入れ物（form など）の前に兄弟があるとき。
                // 本文・タブの中身・入れ物の先頭の Card には引かない（PageHeader・タブの下線と 2 本重ならない）。
                "border-border [&:not(:first-child)]:border-t [:not(:first-child)>&:only-child]:border-t"
              : "rounded-lg border border-border bg-surface shadow-[var(--shadow-card)]",
            className
          )}
          {...props}
        />
      </CardVariantContext.Provider>
    </CardDepthContext.Provider>
  );
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  const plain = useContext(CardVariantContext) === "plain";
  return <div className={cn("flex flex-col gap-1", plain ? "pb-3 pt-4" : "p-5 pb-3", className)} {...props} />;
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    // min-w-0 と overflow-wrap:anywhere: 改行の機会の無い長い名前でもカードを押し広げず、横の要素に重ならない（#4801）。
    <h2 className={cn("min-w-0 text-sm font-semibold text-fg [overflow-wrap:anywhere]", className)} {...props} />
  );
}

export function CardDescription({
  className,
  ...props
}: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("min-w-0 text-xs text-fg-muted [overflow-wrap:anywhere]", className)} {...props} />;
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  const plain = useContext(CardVariantContext) === "plain";
  // plain は左右と下の余白を持たない（まとまりの間の余白は置き場所の gap が持つ）。
  return <div className={cn(plain ? "pb-1" : "p-5 pt-0", className)} {...props} />;
}
