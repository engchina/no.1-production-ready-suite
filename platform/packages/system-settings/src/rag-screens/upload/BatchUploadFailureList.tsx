import { Banner, Disclosure, MessageText } from "@production-ready/ui";

import type { BatchUploadFailedItem } from "../lib/api";
import { t } from "../lib/i18n";
import { parserProfileKey, sourceModalityKey, sourcePreviewKey, sourceWarningKey } from "../lib/source-profile-labels";

/** 理由（文と状態コード）が同じ失敗を、出た順のまま 1 つにまとめる（#7971）。 */
export function groupUploadFailures(items: readonly BatchUploadFailedItem[]): BatchUploadFailedItem[][] {
  const groups = new Map<string, BatchUploadFailedItem[]>();
  for (const item of items) {
    const key = `${item.status_code}:${item.message}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

/**
 * まとめて送ったうち、保存できなかったファイルの一覧（文書アップロードと個人用の資料）。
 * 同じ理由の文はファイルの数だけ並べず、1 回だけ件数つきで出す（#7971）。
 */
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
        {groupUploadFailures(failedItems).map((group) => {
          const [first] = group;
          return (
            <li key={`${first.status_code}:${first.message}`} className="min-w-0 space-y-text">
              {group.length === 1 ? (
                <div className="flex flex-wrap items-center gap-x-action gap-y-text">
                  <span className="font-medium">{first.file_name}</span>
                  <span>{first.message}</span>
                </div>
              ) : (
                <>
                  <p>
                    <MessageText text={first.message} />
                  </p>
                  {/* 全件の失敗では、選んだファイルの一覧が上に残るので閉じておく。 */}
                  <Disclosure
                    variant="plain"
                    size="sm"
                    defaultOpen={!allFailed}
                    summary={t("upload.batch.failedFiles", { count: group.length })}
                  >
                    <ul className="space-y-text">
                      {group.map((item, index) => (
                        // 同じ名前のファイルが並んでも key が重ならないよう、位置を含める。
                        <li key={`${index}-${item.file_name}`} className="min-w-0 space-y-text">
                          <span className="font-medium [overflow-wrap:anywhere]">{item.file_name}</span>
                          <FailedSourceProfile profile={item.source_profile} />
                        </li>
                      ))}
                    </ul>
                  </Disclosure>
                </>
              )}
              {group.length === 1 ? <FailedSourceProfile profile={first.source_profile} /> : null}
              {/* HTTP の状態コードは技術的な詳細なので「詳細」に畳む（一部失敗の warning では閉じる。messaging.md §10.3）。
                  応答が無い通信断（0）では出さない。 */}
              {first.status_code > 0 ? (
                <Disclosure variant="plain" size="sm" summary={t("upload.batch.failedDetails")}>
                  <p className="tnum text-xs text-fg-muted">
                    {t("upload.batch.failedStatusCode", { status: first.status_code })}
                  </p>
                </Disclosure>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Banner>
  );
}

function FailedSourceProfile({ profile }: { profile: BatchUploadFailedItem["source_profile"] }) {
  if (!profile) return null;
  const chip = "rounded-full border border-border bg-surface px-action py-text text-fg-muted";
  return (
    <div className="flex flex-wrap gap-action text-xs">
      <span className={chip}>{t(sourceModalityKey(profile.modality))}</span>
      <span className={chip}>
        {t("sourceProfile.parser")}: {t(parserProfileKey(profile.parser_profile))}
      </span>
      <span className={chip}>
        {t("sourceProfile.previewKind")}: {t(sourcePreviewKey(profile.preview_kind))}
      </span>
      {profile.quality_warnings.slice(0, 2).map((warning) => (
        <span
          key={warning}
          data-surface-tint="warning"
          className="rounded-full border border-warning-border bg-warning-subtle px-action py-text text-warning-fg"
        >
          <MessageText text={t(sourceWarningKey(warning))} />
        </span>
      ))}
    </div>
  );
}
