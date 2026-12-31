import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * tokens.css の @theme で足した名前付きの値を tailwind-merge に教える。
 * 知らない値（`rounded-control`）は別のクラスとして扱われ、呼び出し側の `rounded-none` 等で上書きできなくなるため。
 *
 * 後ろに足した文字サイズ（`text-xs` など）は、前の行の高さ（`leading-*`）も置き換える（#6074）。tailwind-merge の
 * 3.7.1 からの既定は前の `leading-*` を残すが、共有 UI と 3 製品の画面は「後ろの文字サイズが行の高さも決める」結合で
 * 作ってあるので、その規則を保つ（既定のままだと、文字サイズを渡した入力欄・実行の経過の行の高さが変わる）。
 * 行の高さを指定するときは、文字サイズの後ろに書く（`cn("text-xs", "leading-5")`）。
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ["control"],
      spacing: ["text", "action", "block", "section", "frame", "card"],
    },
    conflictingClassGroups: {
      "font-size": ["leading"],
    },
  },
});

/** Tailwind クラスを安全に結合する（shadcn/ui 標準ユーティリティ）。 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
