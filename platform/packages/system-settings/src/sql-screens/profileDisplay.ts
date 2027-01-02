import type { SelectTarget } from "@production-ready/ui";

import { t } from "./lib/i18n";
import type { OntologyPublicationStatus } from "./types";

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

/** 公開版のオントロジーが使えないとき・確定できないときの短い印（使えるとき・公開版が無いときは空。#7701）。 */
export function ontologyStatusLabel(status?: OntologyPublicationStatus) {
  return status === "changed" || status === "unresolved" ? t(`profiles.ontologyStatus.${status}`) : "";
}

/**
 * 業務プロファイルを共有の選択欄の対象にする（#7501）。分類は名前に添える（選んだ後のボタンでも読める）。
 * 分類・説明を返さない一覧（DeepSec の条件の候補）は、名前だけの候補になる。
 */
export function profileTarget(
  profile: ProfileDisplaySource & {
    id: string;
    description?: string | null;
    ontology_status?: OntologyPublicationStatus;
  }
): SelectTarget {
  const ontologyStatus = ontologyStatusLabel(profile.ontology_status);
  return {
    id: profile.id,
    name: profileDisplayLabel(profile),
    // 右側（meta）に置くと狭い画面で名前が折れるので、説明の先頭に置く。
    description: ontologyStatus
      ? [t("profiles.ontologyStatus.meta", { status: ontologyStatus }), cleaned(profile.description)].filter(Boolean).join(" · ")
      : profile.description,
    isDefault: profile.id === DEFAULT_PROFILE_ID,
  };
}

export function profileRecordDisplayLabel(profile: ProfileRecordDisplaySource) {
  return profileDisplayLabel({
    name: profile.profile_name,
    category: profile.profile_category,
  });
}
