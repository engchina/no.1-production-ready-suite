import { Fragment } from "react";

import { cn } from "../../lib/utils";
import { CopyButton } from "./copy-button";

/** 識別子を折ってよい位置（これらの文字の並びの直後）。 */
export const IDENTIFIER_WRAP_DELIMITERS = "._$#-/:";

/**
 * 識別子（`OWNER.TABLE_NAME`・`server__tool_name`・`20260101_001_name` など）を、折ってよい位置で分ける。
 * 区切り（`IDENTIFIER_WRAP_DELIMITERS`）の並びの直後で分け、連結すると元の値に戻る。
 */
export function identifierWrapSegments(value: string): string[] {
  // 区切りの連続を捕獲して分け、直前の区間に付け直す（1 回の走査で終わる。CodeQL の多項式 ReDoS を避ける）。
  const parts = value.split(/([._$#\-/:]+)/);
  const segments: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const segment = (parts[index] ?? "") + (parts[index + 1] ?? "");
    if (segment) segments.push(segment);
  }
  return segments.length > 0 ? segments : [value];
}

/** コピーのボタンの文言（製品の i18n から渡す）。 */
export interface IdentifierCopyLabels {
  /** ボタンの名前（例: 「実行 ID をコピー」）。 */
  label: string;
  copiedMessage: string;
  failedMessage: string;
}

export interface IdentifierTextProps {
  /**
   * 識別子の全体。textContent・選択してコピーした文字・ページ内検索は、どの見せ方でもこの値のまま（`inAccessibleName` を除く）。ただし Chromium は
   * `<wbr>` の位置ごとに読み上げ名へ空白を入れるので、名前を持つ要素（行見出し・ボタン・リンク）に置くときは、その要素に
   * 元の値の `aria-label` を付けるか（DataTable は列の `rowHeaderLabel`。#6299）、`inAccessibleName` を渡す。
   */
  value: string;
  /**
   * 名前を持つ要素（ボタン・リンク）の中に置き、その要素の読み上げ名に中の文字（この識別子と、ほかの本文）が入るときに渡す（#6353）。
   * 見た目の識別子（`<wbr>` 入り）を読み上げから外し（`aria-hidden`）、元の値を `sr-only` で残す。要素の `aria-label` は、
   * 中のほかの本文（補足・状態の印など）が読み上げ名から消えるので、本文がこの識別子だけのときに使う。
   * `truncate` は `<wbr>` を挟まないので、この指定は効かない（要らない）。
   * DOM には見た目と読み上げ用の 2 つの文字が残るので、textContent・ページ内検索には値が 2 回入る。範囲選択のコピーは、
   * 読み上げ用の側を `select-none` にして 1 回にする。e2e は読み上げ名を `chromiumAccessibleNames`、見た目の文字を
   * `aria-hidden` の側（読み上げ用の側は `data-identifier-label`）で確かめる。
   */
  inAccessibleName?: boolean;
  /**
   * 1 行に収め、収まらない分を末尾の「…」で省略する（全体は `title`）。照合・コピーに使う ID（実行 ID・トレース ID など）と、
   * 1 行の高さをそろえる表の列に使う。省略する識別子は置き場所の幅を広げない（置き場所の幅いっぱいに出す）ので、
   * 幅は置き場所で決める（表の列は `w-*` で代表的な長さを与える。幅が中身で決まる入れ物には置かない）。
   * 既定（false）は省略せず、区切りの位置でだけ折る。
   */
  truncate?: boolean;
  /** 渡すと、値をコピーするボタン（行内・アイコンだけ）を後ろに置く。省略した ID の全体を、キーボードとタッチでも取れる。 */
  copy?: IdentifierCopyLabels;
  /** 文字の追加 class（大きさ・色・太さ・幅の上限）。既定は等幅（`font-mono`）で、大きさと色は置き場所から受け継ぐ。 */
  className?: string;
  "data-testid"?: string;
}

/**
 * 等幅の識別子（ID・ツール名・モデルの ID・DB のオブジェクト名・migration の名前など）の表示（#6299）。
 *
 * - 既定: 区切り（`.` `_` `$` `#` `-` `/` `:`）の直後に `<wbr>` を挟み、区切りの位置でだけ折る。語の途中では折らない。
 *   表の列は最も長い区間より狭くならず（`overflow-wrap: break-word` は列の最小の幅を縮めない）、足りない幅は表の中の
 *   横スクロールになる。幅の決まった入れ物に 1 つの区間が入らないときだけ、最後の手段として区間の中で折る。
 * - `truncate`: 1 行に収めて末尾を省略し、全体を `title` に入れる。`copy` を渡すとコピーのボタンを後ろに置く。
 *   自分の幅を 0 として数えさせ（`w-0`）、置き場所の幅いっぱいに広げる（`min-w-full` / `flex-1`）。折らない長い値が
 *   表の列を広げて、ほかの列を押しつぶす・表を横スクロールにすることが無い。列の幅は列の `w-*` が決め、表が狭いときは
 *   列が縮んで省略が増える。
 *
 * どちらをどこで使うかは decisions-lists-chat.md「識別子の見せ方」。
 */
export function IdentifierText({
  value,
  truncate = false,
  copy,
  inAccessibleName = false,
  className,
  "data-testid": testId,
}: IdentifierTextProps) {
  const segments = identifierWrapSegments(value).map((segment, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {segment}
    </Fragment>
  ));
  const text = truncate ? (
    <span
      data-identifier="truncate"
      data-testid={testId}
      title={value}
      className={cn(copy ? "w-0 min-w-0 flex-1" : "block w-0 min-w-full", "truncate font-mono", className)}
    >
      {value}
    </span>
  ) : (
    <span
      data-identifier="wrap"
      data-testid={testId}
      className={cn(
        "font-mono [overflow-wrap:break-word]",
        copy && "min-w-0",
        // relative: 読み上げ用の `sr-only`（absolute）の包含ブロックを識別子にする（スクロールする一覧の外へ置かない）。
        inAccessibleName && "relative",
        className
      )}
    >
      {inAccessibleName ? (
        <>
          <span aria-hidden="true">{segments}</span>
          <span className="sr-only select-none" data-identifier-label="">
            {value}
          </span>
        </>
      ) : (
        segments
      )}
    </span>
  );
  if (!copy) return text;
  return (
    <span className="flex min-w-0 items-center gap-text" data-identifier-row="">
      {text}
      <CopyButton
        inline
        type="button"
        variant="ghost"
        size="sm"
        iconOnly
        className="shrink-0"
        text={value}
        label={copy.label}
        copiedMessage={copy.copiedMessage}
        failedMessage={copy.failedMessage}
      />
    </span>
  );
}

export interface IdentifierListProps {
  /** 識別子の並び（ツール名の呼び出しの順など）。 */
  values: readonly string[];
  /**
   * 名前を持つ要素（ボタン・リンク）の中に置くときに渡す（`IdentifierText` の `inAccessibleName` と同じ。#6353）。
   * 見た目の並びを読み上げから外し、元の値を「, 」でつないだ 1 つの文を `sr-only`（`select-none`）で残す。
   */
  inAccessibleName?: boolean;
  /** 並びの追加 class（大きさ・色）。既定は等幅で、大きさと色は置き場所から受け継ぐ。 */
  className?: string;
  "data-testid"?: string;
}

/**
 * 識別子の並び（「a_b, c_d」）。識別子の間で先に折り、1 つの識別子が置き場所より長いときだけ、その中の区切りの位置で折る。
 * 区切りの「,」は直前の識別子から離さない。
 */
export function IdentifierList({ values, inAccessibleName = false, className, "data-testid": testId }: IdentifierListProps) {
  return (
    <span
      className={cn("flex min-w-0 flex-wrap gap-x-action font-mono", inAccessibleName && "relative", className)}
      data-testid={testId}
    >
      {values.map((value, index) => (
        <span key={`${index}-${value}`} className="min-w-0" aria-hidden={inAccessibleName || undefined}>
          <IdentifierText value={value} />
          {index < values.length - 1 ? "," : null}
        </span>
      ))}
      {inAccessibleName ? (
        <span className="sr-only select-none" data-identifier-label="">
          {values.join(", ")}
        </span>
      ) : null}
    </span>
  );
}
