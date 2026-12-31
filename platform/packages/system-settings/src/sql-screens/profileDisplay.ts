import type { SelectTarget } from "@production-ready/ui";

/** backend の組み込みの業務プロファイル（業務プロファイルを省略した実行はこれを使う）。 */
const DEFAULT_PROFILE_ID = "default";

export interface ProfileDisplaySource {
  name?: string | null;
  category?: string | null;
}

export interface ProfileRecordDisplaySource {
  profile_name?: string | null;
  profile_category?: string | null;
}

function cleaned(value?: string | null) {
  return value?.trim() ?? "";
}

export function profileNameLabel(name?: string | null) {
  return cleaned(name) || "-";
}

export function profileCategoryLabel(category?: string | null) {
  return cleaned(category) || "-";
}

export function profileDisplayLabel(profile: ProfileDisplaySource) {
  const name = cleaned(profile.name);
  if (!name) return "-";
  const category = cleaned(profile.category);
  return category ? `${name}（${category}）` : name;
}

/**
 * 業務プロファイルを共有の選択欄の対象にする（#7501）。分類は名前に添える（選んだ後のボタンでも読める）。
 * 分類・説明を返さない一覧（DeepSec の条件の候補）は、名前だけの候補になる。
 */
export function profileTarget(
  profile: ProfileDisplaySource & { id: string; description?: string | null }
): SelectTarget {
  return {
    id: profile.id,
    name: profileDisplayLabel(profile),
    description: profile.description,
    isDefault: profile.id === DEFAULT_PROFILE_ID,
  };
}

export function profileRecordDisplayLabel(profile: ProfileRecordDisplaySource) {
  return profileDisplayLabel({
    name: profile.profile_name,
    category: profile.profile_category,
  });
}
