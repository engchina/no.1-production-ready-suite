import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { MessageText } from "../ui/message-text";

export interface MetricTileProps {
  /** 指標の名前（例:「質問の解決率」）。切らずに折り返す。 */
  label: ReactNode;
  /** 指標の値（書式は製品が決める。例: `20%`・`1,234`）。 */
  value: ReactNode;
  /** 値の下の補足（前回との差・内訳など）。無くても 1 行分の高さを取り、並んだタイルの下端をそろえる。 */
  detail?: ReactNode;
  /** 補足の 2 行目（任意。例: 内訳の下の前回との差）。 */
  secondaryDetail?: ReactNode;
  className?: string;
  testId?: string;
}

/**
 * 集計の指標のタイル（#6319）。左の縦線（`--color-accent-emphasis`）・小さいラベル・大きい数値・補足の 1〜2 行。
 * RAG のフィードバック、Agent の品質評価・利用状況・フィードバックが製品ごとに同じ形を写していたものを 1 つにした。
 *
 * - **ラベルは切らない**（`truncate` を付けない）。タイルの幅に入らないラベルは折り返す。以前はラベルを 1 行で切り、
 *   全体を `title`（マウスだけ）に入れていたので、狭い幅で「解決しなかった・再…」のように指標の名前が読めなかった。
 * - 補足（`detail`）が無くても 1 行分の高さを取る（並んだタイルの下端をそろえる）。
 * - タイルの並び（grid の列の数）は製品が決める。
 */
export function MetricTile({ label, value, detail, secondaryDetail, className, testId }: MetricTileProps) {
  return (
    <div className={cn("min-w-0 space-y-text border-l-2 border-accent-emphasis pl-frame", className)} data-metric-tile="" data-testid={testId}>
      <p className="text-xs text-fg-muted [overflow-wrap:break-word]" data-metric-label="">
        {label}
      </p>
      <p className="text-xl font-semibold tabular-nums text-fg">{value}</p>
      <p className="min-h-4 text-xs tabular-nums text-fg-muted">{detail ? <MessageText text={detail} /> : " "}</p>
      {secondaryDetail ? <p className="text-xs tabular-nums text-fg-muted">{secondaryDetail}</p> : null}
    </div>
  );
}
