import { sortByName } from "../../lib/name-collation";
import { normalizeForMatch } from "../../lib/text-match";

import type { SearchableSelectOption } from "./searchable-options";
import { SearchableSelectField, type SearchableSelectFieldProps } from "./searchable-select-field";

/** 選ぶ対象（検索・回答プロファイル / 業務プロファイル / 業務 Agent）の 1 件。文言は翻訳済みで渡す。 */
export interface SelectTarget {
  id: string;
  name: string;
  description?: string | null;
  /** 候補の右端の補助情報（例:「参照 KB 3 件」）。 */
  meta?: string;
  /** 既定の対象。候補の先頭に置く。 */
  isDefault?: boolean;
}

/**
 * 対象の一覧を選択肢にする（#7501）。並びは既定の対象が先頭、ほかは名前の順。名前の下に説明を出し、どちらの文字でも探せる。
 * 一覧の絞り込み（`FilterSelect` の `searchable`・`width="md"`）は、これを「すべて」の後ろに並べる。
 * 同じ名前（表記の違いだけも含む）の対象が 2 つ以上あれば、選んだ後の欄でも見分けられるよう、名前に ID を添える（#7989）。
 */
export function targetOptions(targets: readonly SelectTarget[]): SearchableSelectOption[] {
  const sorted = sortByName(targets, (target) => target.name, (target) => target.id);
  const counts = new Map<string, number>();
  for (const { name } of targets) counts.set(normalizeForMatch(name), (counts.get(normalizeForMatch(name)) ?? 0) + 1);
  return [...sorted.filter((target) => target.isDefault), ...sorted.filter((target) => !target.isDefault)].map(
    (target) => ({
      value: target.id,
      label: counts.get(normalizeForMatch(target.name)) === 1 ? target.name : `${target.name}（${target.id}）`,
      description: target.description?.trim() || undefined,
      meta: target.meta,
    })
  );
}

const PLACEMENT_PROPS = {
  form: { labelPlacement: "top", size: "md", width: "lg" },
  composer: { labelPlacement: "compact", size: "sm", width: "full" },
} as const satisfies Record<string, Pick<SearchableSelectFieldProps, "labelPlacement" | "size" | "width">>;

export interface TargetSelectFieldProps
  extends Pick<
    SearchableSelectFieldProps,
    "id" | "label" | "value" | "onValueChange" | "placeholder" | "required" | "helper" | "error" | "disabled" | "labels"
  > {
  targets: readonly SelectTarget[];
  /** 置き場所。`form` はフォームの欄（lg）、`composer` は質問の入力欄のすぐ上（入力欄と端をそろえる全幅の小さい欄）。 */
  placement: "form" | "composer";
}

/**
 * 検索・回答プロファイル / 業務プロファイル / 業務 Agent を 1 つ選ぶ欄（#7501・D-7501）。幅・並び・候補の中身を
 * 3 製品でそろえ、製品は対象の一覧と文言だけを渡す。
 */
export function TargetSelectField({ targets, placement, ...props }: TargetSelectFieldProps) {
  return (
    <SearchableSelectField
      {...props}
      {...PLACEMENT_PROPS[placement]}
      options={targetOptions(targets)}
      // 操作と横に並べる行（NL2SQL のオントロジー構築など）で、行が狭ければ欄を縮める。
      className="min-w-0"
    />
  );
}
