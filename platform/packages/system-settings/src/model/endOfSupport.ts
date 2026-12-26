import type { StatusVariant } from "@production-ready/ui";

import { t } from "./messages";

/** 終了日の何日前から警告するか（#7235）。 */
export const END_OF_SUPPORT_WARNING_DAYS = 90;

/** 暦の日付（`YYYY-MM-DD`）の通し日。時間帯で日付を動かさないよう UTC の 0 時として数える。 */
function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

/** サポート終了日の状態のバッジ。90 日より前・日付が無いときは null。終了日の当日までは使える。 */
export function endOfSupportStatus(
  endDate: string | null | undefined,
  today: string | undefined,
): { variant: StatusVariant; label: string } | null {
  if (!endDate || !today) return null;
  const days = dayNumber(endDate) - dayNumber(today);
  if (Number.isNaN(days) || days > END_OF_SUPPORT_WARNING_DAYS) return null;
  if (days < 0) return { variant: "danger", label: t("settings.model.endOfSupport.expired") };
  return {
    variant: "warning",
    label: days === 0 ? t("settings.model.endOfSupport.today") : t("settings.model.endOfSupport.remaining", { days }),
  };
}
