import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

/**
 * 並べた部品の間隔（#7515・D-7515）。値ではなく、並ぶものの関係で選ぶ。上下と左右で値を分けない。
 *
 * - `text`（0.25rem）: ひと続きの文字。見出しと補足など。
 * - `action`（0.5rem）: ボタンどうし、アイコンと文字。
 * - `block`（1rem）: カードの中のまとまりどうし。
 * - `section`（1.5rem）: カードどうし、ページの節。
 */
export type SpaceStep = "text" | "action" | "block" | "section";

/** 縦の間隔のクラス（`Stack` と `TabPanel` が使う）。 */
export const STACK_CLASS: Record<SpaceStep, string> = {
  text: "space-y-text",
  action: "space-y-action",
  block: "space-y-block",
  section: "space-y-section",
};

const ROW_CLASS: Record<SpaceStep, string> = {
  text: "gap-text",
  action: "gap-action",
  block: "gap-block",
  section: "gap-section",
};

/**
 * 縦の並び。`PageBody`・`CardContent`・`TabPanel`・`Disclosure` の直下は、それらが間隔を持つので使わない。
 * grid にしない: 直下のボタンや印が横いっぱいに伸びるため。
 */
export function Stack({ gap = "block", className, ...props }: ComponentProps<"div"> & { gap?: SpaceStep }) {
  return <div {...props} className={cn("min-w-0", STACK_CLASS[gap], className)} />;
}

/** 横の並び。入りきらないときは折り返し、折り返した行の間も同じ間隔にする。 */
export function Row({ gap = "action", className, ...props }: ComponentProps<"div"> & { gap?: SpaceStep }) {
  return <div {...props} className={cn("flex min-w-0 flex-wrap items-center", ROW_CLASS[gap], className)} />;
}
