import { ArrowLeft } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "../ui/button";

/**
 * 見出しの上に置く「一覧へ戻る」（`PageHeader` の `back` と、画面の一部だけが一覧と入れ替わる編集の見出し。#7253）。
 * 左の余白をボタンの内側の余白の分だけ戻し、矢印の左端を見出しの左端にそろえる。
 */
export function BackButton(
  props: Pick<ComponentProps<typeof Button>, "onClick" | "disabled" | "aria-label" | "children"> & {
    "data-testid"?: string;
    "data-page-header-back"?: string;
  },
) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      icon={ArrowLeft}
      tooltip={false}
      // eslint-disable-next-line design-system/spacing -- 枠の無いボタンの文字を、下の見出しの左端にそろえる。
      className="-ml-[var(--button-padding-sm)] text-fg-muted hover:enabled:text-fg"
      {...props}
    />
  );
}
