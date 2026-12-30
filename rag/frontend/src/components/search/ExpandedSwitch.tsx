import { Switch } from "@production-ready/ui";

import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** 「拡張あり」のスイッチ（#7456）。RAG 検索と品質評価で同じ名前・説明にする。説明は呼び出し側が `ExpandedHelp` で置く。 */
export function ExpandedSwitch({ id, checked, onChange, disabled, className }: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-9 shrink-0 items-center gap-2.5", className)} data-testid={`${id}-control`}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} aria-labelledby={`${id}-label`} aria-describedby={`${id}-help`} data-testid={id} />
      <label htmlFor={id} id={`${id}-label`} className="cursor-pointer text-sm font-medium text-fg">
        {t("search.expanded.label")}
      </label>
    </div>
  );
}

export function ExpandedHelp({ id }: { id: string }) {
  return (
    <p id={`${id}-help`} className="text-xs leading-relaxed text-fg-muted">
      {t("search.expanded.help")}
    </p>
  );
}
