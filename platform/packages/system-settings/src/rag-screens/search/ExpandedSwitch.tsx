import { InfoTip, Switch } from "@production-ready/ui";

import { t } from "../lib/i18n";

/** 名前の横のアイコンで説明を出すスイッチ（説明は常設しない。チャットの入力欄の上の設定と同じ。#7469）。 */
export function SearchOptionSwitch({ id, label, help, helpLabel, checked, onChange, disabled }: {
  id: string;
  label: string;
  help: string;
  helpLabel: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex min-h-9 shrink-0 items-center gap-action" data-testid={`${id}-control`}>
      <Switch id={`${id}-switch`} checked={checked} onCheckedChange={onChange} disabled={disabled} aria-labelledby={`${id}-label`} aria-describedby={`${id}-help`} data-testid={id} />
      <span className="inline-flex items-center gap-text">
        <label htmlFor={`${id}-switch`} id={`${id}-label`} className="cursor-pointer text-sm font-medium text-fg">
          {label}
        </label>
        <InfoTip label={helpLabel} content={help} contentId={`${id}-help`} />
      </span>
    </div>
  );
}

/** 「拡張あり」のスイッチ（#7456）。RAG 検索と品質評価で同じ名前・説明にする。 */
export function ExpandedSwitch(props: { id: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return <SearchOptionSwitch {...props} label={t("search.expanded.label")} help={t("search.expanded.help")} helpLabel={t("search.expanded.helpLabel")} />;
}
