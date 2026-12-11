import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

export interface InfoChipProps {
  /** 名前・値・印の文字。識別子（要素 ID など）は `IdentifierText` / `IdentifierList` に包んで渡す。 */
  children: ReactNode;
  /** 先頭のアイコン（14px）。 */
  icon?: LucideIcon;
  /** リストは `li`、用語の値は `dd`。 */
  as?: "span" | "li" | "dd";
  tone?: "neutral" | "info";
  /** `sm`: 一覧・工程の行の小さな印（px-2 py-0.5）。`md`: カードの中の補足（px-2.5 py-1）。 */
  size?: "sm" | "md";
  /** 文字の色・太さ・`tnum` だけを足す（既定は `text-fg-muted`）。折り返し・幅・角丸は変えない。 */
  className?: string;
  "data-testid"?: string;
}

/**
 * 名前・値・印を並べる共有のチップ（文書の詳細・評価・文書インデックス・RAG 検索・ナレッジベース。#6344）。
 *
 * - 長い値は「…」で省略せず、チップの中で折り返す（`max-w-full` + `[overflow-wrap:anywhere]`）。`title` を付けない
 *   （タッチ・キーボードで出ない）。区切りの無い長い英数字も、置いた行・カードの外へはみ出さない。
 * - 角は `rounded-xl`（12px）: 1 行のチップは高さの半分に収まって丸のまま、折り返したチップは角だけが丸い四角になる
 *   （`rounded-full` のまま折り返すと両端が半円になり、行の端の文字が角の外へ出る。decisions-lists-chat.md
 *   「一覧の表のセルの文字」#6337）。
 * - 識別子は呼ぶ側が `IdentifierText`（区切りの位置でだけ折る）に包む。`IdentifierText` は自分の `overflow-wrap` を持つので、
 *   このチップの `anywhere` は識別子の語の途中の折り返しにならない。ボタン・リンクの中に置くときは `inAccessibleName` を渡す（#6353）。
 * - `relative`: 中の `sr-only`（absolute。識別子の `inAccessibleName` など）の包含ブロックをチップの中に置く（画面の外枠をはみ出させない）。
 */
export function InfoChip({
  children,
  icon: Icon,
  as: Tag = "span",
  size = "md",
  tone = "neutral",
  className,
  "data-testid": testId,
}: InfoChipProps) {
  return (
    <Tag
      data-info-chip=""
      data-surface-tint={tone === "info" ? "info" : undefined}
      data-testid={testId}
      className={cn(
        "relative inline-flex min-w-0 max-w-full items-start gap-1 rounded-xl text-xs [overflow-wrap:anywhere]",
        tone === "info" ? "bg-info-subtle text-info-fg" : "border border-border bg-surface-sunken text-fg-muted",
        size === "sm" ? "px-2 py-0.5" : "px-2.5 py-1",
        className
      )}
    >
      {/* アイコンは 1 行目の文字（行の高さ 16px）の中央にそろえる。折り返しても先頭に残る。 */}
      {Icon ? <Icon size={14} className="mt-px shrink-0" aria-hidden /> : null}
      <span className="min-w-0">{children}</span>
    </Tag>
  );
}
