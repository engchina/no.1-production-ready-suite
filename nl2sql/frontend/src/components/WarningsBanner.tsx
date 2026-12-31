import { MessageText, CombinedBanner, type CombinedBannerItem } from "@production-ready/ui";

type Warnings = readonly string[] | null | undefined;

/** 警告を、同じ区画のほかの案内と並べる `CombinedBanner` の項目にする（messaging.md §3.4.3）。警告が無ければ null。 */
export function warningsBannerItem(warnings: Warnings): CombinedBannerItem | null {
  const items = (warnings ?? []).filter(Boolean);
  if (items.length === 0) return null;
  return {
    id: "warnings",
    severity: "warning",
    children:
      items.length === 1 ? (
        items[0]
      ) : (
        <ul className="grid list-disc gap-text pl-5">
          {items.map((warning) => (
            <li key={warning} className="pr-break-anywhere">
              <MessageText text={warning} />
            </li>
          ))}
        </ul>
      ),
  };
}

/**
 * API の応答が返す警告（取込・プレビュー・生成・詳細の warnings）を、1 つの warning の Banner にまとめて出す。
 * 手書きの warning の面（アイコン・role 無し）を使わない（UX 契約 messaging.md §10.2、#724）。
 * 警告が無いときは何も描画しない（空の面を作らない。§9 P4）。
 */
export function WarningsBanner({ warnings, className }: { warnings?: Warnings; className?: string }) {
  return <CombinedBanner className={className} items={[warningsBannerItem(warnings)]} />;
}
