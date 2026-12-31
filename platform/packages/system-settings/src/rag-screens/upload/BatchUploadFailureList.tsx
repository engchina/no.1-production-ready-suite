import { Banner, Disclosure, MessageText } from "@production-ready/ui";

import type { BatchUploadFailedItem } from "../lib/api";
import { t } from "../lib/i18n";
import { parserProfileKey, sourceModalityKey, sourcePreviewKey, sourceWarningKey } from "../lib/source-profile-labels";

/** まとめて送ったうち、保存できなかったファイルの一覧（文書アップロードと個人用の資料）。 */
export function BatchUploadFailureList({
  failedItems,
  allFailed = false,
}: {
  failedItems: BatchUploadFailedItem[];
  /** 1 件も保存できなかった（処理の失敗として danger で示す。messaging.md §10.2。#931）。 */
  allFailed?: boolean;
}) {
  return (
    <Banner
      severity={allFailed ? "danger" : "warning"}
      title={t(allFailed ? "upload.batch.allFailedTitle" : "upload.batch.failedTitle")}
    >
      <ul className="bounded-scroll-area space-y-action pr-text text-sm">
        {failedItems.map((item, index) => (
          // 同じ名前・同じ理由で失敗したファイルが並んでも key が重ならないよう、位置を含める。
          <li key={`${index}-${item.file_name}`} className="min-w-0 space-y-text">
            <div className="flex flex-wrap items-center gap-x-action gap-y-text">
              <span className="font-medium">{item.file_name}</span>
              <span>{item.message}</span>
            </div>
            {item.source_profile ? (
              <div className="flex flex-wrap gap-action text-xs">
                <span className="rounded-full border border-border bg-surface px-action py-text text-fg-muted">
                  {t(sourceModalityKey(item.source_profile.modality))}
                </span>
                <span className="rounded-full border border-border bg-surface px-action py-text text-fg-muted">
                  {t("sourceProfile.parser")}:{" "}
                  {t(parserProfileKey(item.source_profile.parser_profile))}
                </span>
                <span className="rounded-full border border-border bg-surface px-action py-text text-fg-muted">
                  {t("sourceProfile.previewKind")}:{" "}
                  {t(sourcePreviewKey(item.source_profile.preview_kind))}
                </span>
                {item.source_profile.quality_warnings.slice(0, 2).map((warning) => (
                  <span
                    key={warning}
                    data-surface-tint="warning"
                    className="rounded-full border border-warning-border bg-warning-subtle px-action py-text text-warning-fg"
                  >
                    <MessageText text={t(sourceWarningKey(warning))} />
                  </span>
                ))}
              </div>
            ) : null}
            {/* HTTP の状態コードは技術的な詳細なので「詳細」に畳む（一部失敗の warning では閉じる。messaging.md §10.3）。 */}
            <Disclosure
              variant="plain"
              size="sm"
              summary={t("upload.batch.failedDetails")}
            >
              <p className="tnum text-xs text-fg-muted">
                {t("upload.batch.failedStatusCode", { status: item.status_code })}
              </p>
            </Disclosure>
          </li>
        ))}
      </ul>
    </Banner>
  );
}
