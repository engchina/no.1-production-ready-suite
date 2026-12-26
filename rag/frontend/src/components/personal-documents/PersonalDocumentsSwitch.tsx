import { Switch } from "@production-ready/ui";
import { useId } from "react";

import { useAuth } from "@/components/security/AuthProvider";
import { t } from "@/lib/i18n";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { usePersonalDocumentUsage } from "@/lib/queries";
import { cn } from "@/lib/utils";

/**
 * チャットと RAG 検索の「個人用の資料も検索」（#7274）。検索できる資料が 1 件以上ある人だけに出す。
 * 件数を読めないときも出さない（backend の既定はオンなので、検索の範囲は変わらない）。
 */
export function PersonalDocumentsSwitch({ checked, onChange, disabled, testId, className }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  testId: string;
  className?: string;
}) {
  const id = useId();
  const allowed = useAuth().hasPermission(MENU_PERMISSIONS.personalDocuments);
  const usage = usePersonalDocumentUsage(allowed);
  if (!allowed || !usage.data?.searchable_files) return null;
  return (
    <div className={cn("flex min-h-9 shrink-0 items-center gap-2.5", className)} data-testid={`${testId}-control`}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} aria-labelledby={`${id}-label`} data-testid={testId} />
      <label htmlFor={id} id={`${id}-label`} className="cursor-pointer text-sm font-medium text-fg">
        {t("personalDocuments.switch")}
      </label>
    </div>
  );
}
