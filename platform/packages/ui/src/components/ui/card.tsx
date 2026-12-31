import type { HTMLAttributes } from "react";

import { cn } from "../../lib/utils";
import { MessageText } from "./message-text";

/** カード（shadcn/ui 流のプリミティブ）。 */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      // e2e が共有の Card を見分ける目印（見た目のクラスで探さない）。
      data-card=""
      className={cn(
        "rounded-lg border border-border bg-surface shadow-[var(--shadow-card)]",
        className
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col gap-text p-card pb-block", className)} {...props} />;
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    // min-w-0 と overflow-wrap:anywhere: 改行の機会の無い長い名前でもカードを押し広げず、横の要素に重ならない（#4801）。
    <h2 className={cn("min-w-0 text-sm font-semibold text-fg [overflow-wrap:anywhere]", className)} {...props} />
  );
}

export function CardDescription({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={cn("min-w-0 text-xs text-fg-muted [overflow-wrap:anywhere]", className)} {...props}>
      <MessageText text={children} />
    </p>
  );
}

/**
 * カードの中身。左右と下に 1.25rem、中身のまとまりの間に 1rem を空ける（#7515）。上の余白は、見出し（`CardHeader`）の下では
 * 見出しが持ち、見出しの無いカードでは中身が持つ。間隔と余白のクラスを渡さない。
 */
export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("min-w-0 space-y-block p-card pt-0 first:pt-card", className)} {...props} />;
}
