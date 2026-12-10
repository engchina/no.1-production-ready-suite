import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface InfoChipProps {
  /** 名前・値・印の文字。識別子（要素 ID など）は `IdentifierText` / `IdentifierList` に包んで渡す。 */
  children: ReactNode;
  /** 先頭のアイコン（14px）。 */
  icon?: LucideIcon;
  /** 並びの中で使うときは `li`。 */
  as?: "span" | "li";
  /** `sm`: 一覧・工程の行の小さな印（px-2 py-0.5）。`md`: カードの中の補足（px-2.5 py-1）。 */
  size?: "sm" | "md";
  /** 文字の色・太さ・`tnum` だけを足す（既定は `text-fg-muted`）。折り返し・幅・角丸は変えない。 */
  className?: string;
  "data-testid"?: string;
}

/**
 * 名前・値・印を並べる RAG のチップ（文書の詳細・評価・文書インデックス・RAG 検索・ナレッジベース。#6344）。
 *
 * - 長い値は「…」で省略せず、チップの中で折り返す（`max-w-full` + `[overflow-wrap:anywhere]`）。`title` を付けない
 *   （タッチ・キーボードで出ない）。区切りの無い長い英数字も、置いた行・カードの外へはみ出さない。
 * - 角は `rounded-xl`（12px）: 1 行のチップは高さの半分に収まって丸のまま、折り返したチップは角だけが丸い四角になる
 *   （`rounded-full` のまま折り返すと両端が半円になり、行の端の文字が角の外へ出る。decisions-lists-chat.md
 *   「一覧の表のセルの文字」#6337）。
 * - 識別子は呼ぶ側が `IdentifierText`（区切りの位置でだけ折る）に包む。`IdentifierText` は自分の `overflow-wrap` を持つので、
 *   このチップの `anywhere` は識別子の語の途中の折り返しにならない。ボタン・リンクの中に置くときは `InfoChipIdentifier` で包む。
 * - `relative`: 中の `sr-only`（absolute）の包含ブロックをチップにする（画面の外枠をはみ出させない）。
 */
export function InfoChip({
  children,
  icon: Icon,
  as: Tag = "span",
  size = "md",
  className,
  "data-testid": testId,
}: InfoChipProps) {
  return (
    <Tag
      data-info-chip=""
      data-testid={testId}
      className={cn(
        "relative inline-flex min-w-0 max-w-full items-start gap-1 rounded-xl border border-border bg-surface-sunken text-xs text-fg-muted [overflow-wrap:anywhere]",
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

/**
 * 名前を持つ要素（ボタン・リンク）の中のチップに置く識別子（#6344）。Chromium は `<wbr>` の位置ごとに読み上げ名へ空白を入れる
 * （`tbl- 1 / local_ text_ structure`）ので、見た目の `IdentifierText` / `IdentifierList`（`children`）を読み上げから外し、
 * 元の値（`label`。並びは「, 」でつなぐ）を `sr-only` で読み上げ名に残す（decisions-lists-chat.md「識別子の見せ方」）。
 * ボタン全体の `aria-label` にすると、ボタンの中の本文などほかの文字が読み上げ名から消えるので使わない。
 */
export function InfoChipIdentifier({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span aria-hidden="true" className="block">
        {children}
      </span>
      <span className="sr-only">{label}</span>
    </>
  );
}
