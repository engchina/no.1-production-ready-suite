"use client";

import { FieldSkeleton, type SelectTarget, TargetSelectField } from "@production-ready/ui";

import { DEFAULT_SEARCH_ANSWER_PROFILE_NAME, type SearchAnswerProfileSummary } from "../lib/api";
import { t } from "../lib/i18n";

/**
 * 対象の検索・回答プロファイルを 1 つ選ぶ欄（検索の画面と品質評価で同じ部品・同じ文言。#635）。
 *
 * 幅・並び・候補の中身は 3 製品で共通の TargetSelectField が決める（#7501）。候補の右端に参照 KB の件数を出す
 * （参照 KB が無いものを選んだときの理由の表示と送信の抑止は画面側）。検索の画面は compact でツールバーの中に置く。
 * 欄の下に説明文（helper）は出さない（毎回読む情報ではなく、縦の面積を取るため。#664）。
 */
export function SearchAnswerProfileSelect({
  id,
  items,
  value,
  onChange,
  disabled = false,
  error,
  compact = false,
  placeholder = t(compact ? "searchAnswerProfileSelect.compactPlaceholder" : "searchAnswerProfileSelect.placeholder"),
}: {
  compact?: boolean;
  /** 選ぶ前の表示。ラベルを見せない欄（compact）は、何を選ぶ欄かを示す（#7153）。 */
  placeholder?: string;
  id: string;
  items: SearchAnswerProfileSummary[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
  /** 欄の直下に出す誤り（未選択・参照 KB なしなど）。 */
  error?: string;
}) {
  return (
    <TargetSelectField
      id={id}
      placement={compact ? "composer" : "form"}
      label={t("searchAnswerProfiles.scope.label")}
      required
      value={value ?? ""}
      targets={items.map((view) => ({
        ...searchAnswerProfileTarget(view),
        meta: t("searchAnswerProfileSelect.knowledgeBaseCount", { count: view.knowledge_base_count }),
      }))}
      onValueChange={(next) => {
        if (!disabled) onChange(next);
      }}
      placeholder={placeholder}
      error={error || undefined}
      disabled={disabled}
      labels={{
        searchPlaceholder: t("searchAnswerProfileSelect.searchPlaceholder"),
        clearSearch: t("common.clearSearch"),
        count: (shown, total) => t("searchAnswerProfileSelect.count", { shown, total }),
        noMatch: (query) => t("searchAnswerProfileSelect.noMatch", { query }),
        empty: t("searchAnswerProfileSelect.emptyList"),
      }}
    />
  );
}

/**
 * 検索・回答プロファイルを読み込んでいる間の欄の形。`compact` は検索の画面のツールバーの欄。
 * 経過時間は領域の先頭の読み込み中の表示が出すので、ここは欄の寸法を予約する形だけにする（#4649）。
 */
export function SearchAnswerProfileSelectSkeleton({
  compact = false,
  testId,
}: { compact?: boolean; testId?: string } = {}) {
  return (
    <FieldSkeleton
      searchable
      size={compact ? "sm" : "md"}
      width={compact ? "full" : "lg"}
      fieldLabel={compact ? false : t("searchAnswerProfiles.scope.label")}
      testId={testId}
    />
  );
}

/** 検索・回答プロファイルを共有の選択欄の対象にする（一覧の絞り込みでも使う。#7501）。 */
export function searchAnswerProfileTarget(view: SearchAnswerProfileSummary): SelectTarget {
  return {
    id: view.id,
    name: view.name,
    description: view.description,
    isDefault: view.name === DEFAULT_SEARCH_ANSWER_PROFILE_NAME,
  };
}
