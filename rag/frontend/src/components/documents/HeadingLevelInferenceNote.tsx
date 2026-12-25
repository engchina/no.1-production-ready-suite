import { MessageText, TEXT_ICON_SIZE, toneIcon, toneText } from "@production-ready/ui";

import {
  headingLevelInferenceNotice,
  type HeadingLevelInferenceRecord,
} from "@/lib/heading-level-inference";

/**
 * 章節ナビゲーションの上に出す、見出しの階層の推定の結果の 1 行（#6276）。
 * 記録が無い・表に無い状態では何も出さない。失敗は警告の色とアイコン（色だけで表さない）。
 */
export function HeadingLevelInferenceNote({
  record,
}: {
  record: HeadingLevelInferenceRecord | null;
}) {
  const notice = headingLevelInferenceNotice(record);
  if (!notice) return null;
  const warning = notice.tone === "warning";
  const WarningIcon = toneIcon.warning;
  return (
    <p
      className={`mb-2 flex items-start gap-1.5 text-xs ${warning ? toneText.warning : "text-fg-muted"}`}
      data-testid="heading-level-inference"
      data-tone={notice.tone}
    >
      {warning ? (
        <span className="pr-icon-line">
          <WarningIcon size={TEXT_ICON_SIZE.xs} aria-hidden />
        </span>
      ) : null}
      <span className="min-w-0"><MessageText text={notice.message} /></span>
    </p>
  );
}
