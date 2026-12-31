import {
  CalendarClock,
  CircleAlert,
  CircleCheck,
  History,
  Info,
  type LucideIcon,
  Minus,
  TriangleAlert,
} from "lucide-react";

import { surfaceTintFor } from "../../lib/surface-tint";
import { cn } from "../../lib/utils";
import { TEXT_ICON_SIZE } from "../ui/text-icon";

/**
 * 汎用ステータスバッジの配色トークン。
 * 各アプリは固有のステータス enum（RAG の FileStatus 等）を `variant` + 翻訳済み `label` に
 * マッピングして渡す（パッケージは特定ドメインの状態を知らない）。
 */
export type StatusVariant =
  | "neutral"
  | "info"
  /** @deprecated 旧実装で warning と完全に同値だった。warning を使うこと。 */
  | "pending"
  | "success"
  | "warning"
  | "danger";

const VARIANT_STYLES: Record<StatusVariant, string> = {
  // 枠線は持たず、淡い面と文字とアイコンで示す（#6150）。neutral は灰色の面（`data-surface-tint="neutral"` が文字を 1 段深くする）。
  neutral: "bg-surface-hover text-fg-muted",
  info: "bg-info-subtle text-info-fg",
  pending: "bg-warning-subtle text-warning-fg",
  success: "bg-success-subtle text-success-fg",
  warning: "bg-warning-subtle text-warning-fg",
  danger: "bg-danger-subtle text-danger-fg",
};

/*
 * 状態は色だけで表さない。success #047857 と danger #b91c1c は輝度がほぼ同じで
 * 1型・2型色覚では見分けられないため、形（アイコン）で冗長に符号化する。強制カラーモードでも意味が残る。
 */
const VARIANT_ICON: Record<StatusVariant, LucideIcon> = {
  neutral: Minus,
  info: Info,
  pending: History,
  success: CircleCheck,
  warning: TriangleAlert,
  danger: CircleAlert,
};

/** 折り返す状態の列（`STATUS_COLUMN_WRAP_CLASS`）でも 1 行のままにするラベルの文字数の上限（#7291）。 */
const SHORT_LABEL_LENGTH = 5;

/**
 * 狭い画面で、長い状態を印の中で折り返す列の class（`DataTable` の列の `className`。#6297・#7291）。
 * 長い状態だけを折り返し、5 文字までの状態（「索引済み」など）は 1 行のままにする。360px（22.5rem）未満（拡大した画面など）は
 * 1 行にすると表が横にあふれるので、短い状態も折り返す。隣の列に幅の広いボタンがあり、短い状態も折り返さないと入らない表には使わない。
 */
export const STATUS_COLUMN_WRAP_CLASS =
  "max-md:[&_[data-status-variant]]:min-w-[5em] max-md:[&_[data-status-variant]]:whitespace-normal min-[22.5rem]:[&_[data-status-short-label]]:whitespace-nowrap";

/** ステータスバッジ（アイコン + ラベル）。ラベルは i18n 済み文字列を渡す。 */
export function StatusBadge({
  variant,
  label,
  icon = true,
  className,
}: {
  variant: StatusVariant;
  label: string;
  /** 既定 true（バリアント既定のアイコン）。LucideIcon で上書き、false で非表示。 */
  icon?: boolean | LucideIcon;
  className?: string;
}) {
  const Icon = icon === true ? VARIANT_ICON[variant] : icon || null;
  return (
    <span
      data-status-variant={variant}
      data-surface-tint={surfaceTintFor(VARIANT_STYLES[variant])}
      // 入れ物より長いラベルは末尾を省くので、全文を title に残す（#4801）。
      title={label}
      className={cn(
        // 折り返すバッジでもアイコンは 1 行目の中心にそろえる（items-start + 行の高さの箱。#2371）。
        // max-w-full: 長いラベルで入れ物を押し広げない（#4801）。
        "inline-flex max-w-full items-start justify-center gap-text whitespace-nowrap rounded-full px-action py-text text-xs font-medium forced-colors:border",
        VARIANT_STYLES[variant],
        className
      )}
    >
      {/* アイコンはバッジの文字の大きさ（12px）にそろえる（#2371）。 */}
      {Icon ? (
        <span className="pr-icon-line">
          <Icon size={TEXT_ICON_SIZE.xs} aria-hidden />
        </span>
      ) : null}
      {/* 既定（nowrap）は入れ物の幅で末尾を省く。whitespace-normal を渡したバッジは、改行の機会の無い値も折り返す（#4801）。 */}
      <span
        data-status-short-label={label.length <= SHORT_LABEL_LENGTH ? "" : undefined}
        className="min-w-0 overflow-hidden text-ellipsis [overflow-wrap:anywhere]"
      >
        {label}
      </span>
    </span>
  );
}

/**
 * 準備中（ロードマップ）の機能・選択肢の既定のラベル（#3374）。3 製品で同じ語にそろえるため `packages/ui` が持つ
 * （`DEFAULT_TAB_INVALID_LABEL` と同じ）。
 */
export const DEFAULT_ROADMAP_LABEL = "準備中（ロードマップ）";

/**
 * 準備中（ロードマップ）でまだ使えない機能・選択肢のバッジ（#3374）。中立色の `StatusBadge` に予定のアイコンを付け、
 * 色だけでなく文字とアイコンで「まだ使えない」を伝える。無効の選択肢（`SelectField` の `badge`）・カード・一覧の行で同じ形にする。
 */
export function RoadmapBadge({
  label = DEFAULT_ROADMAP_LABEL,
  className,
}: {
  /** 翻訳済みのラベル。既定 `DEFAULT_ROADMAP_LABEL`。 */
  label?: string;
  className?: string;
}) {
  return (
    <span data-roadmap-badge="" className="inline-flex">
      <StatusBadge variant="neutral" icon={CalendarClock} label={label} className={className} />
    </span>
  );
}
