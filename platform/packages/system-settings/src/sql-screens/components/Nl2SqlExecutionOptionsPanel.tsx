import { Button, DisclosureChevron } from "@production-ready/ui";
import { Eye, FileText, Network, Sparkles } from "lucide-react";

import { t } from "../lib/i18n";

function OptionCheckbox({
  checked,
  disabled,
  icon: Icon,
  label,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  icon: typeof Sparkles;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 items-start gap-action rounded-md border border-border bg-surface p-frame text-fg">
      {/* チェックボックスとアイコンは文字の 1 行目の中心にそろえる（#2371）。 */}
      <span className="pr-icon-line">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.checked)}
          className="h-4 w-4 shrink-0 rounded-sm border-border text-accent-fg disabled:cursor-not-allowed disabled:opacity-60"
        />
      </span>
      <span className="flex min-w-0 items-start gap-action">
        <span className="pr-icon-line text-fg-muted">
          <Icon size={16} aria-hidden="true" />
        </span>
        <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      </span>
    </label>
  );
}

export function Nl2SqlExecutionOptionsPanel({
  disabled,
  includeInterpretation,
  includeShowPrompt,
  open,
  useOntologyContext,
  onIncludeInterpretationChange,
  onIncludeShowPromptChange,
  onOpenChange,
  onRewriteUseGlossaryChange,
  onUseOntologyContextChange,
  rewriteUseGlossary,
}: {
  disabled: boolean;
  includeInterpretation: boolean;
  includeShowPrompt: boolean;
  open: boolean;
  useOntologyContext: boolean;
  onIncludeInterpretationChange: (checked: boolean) => void;
  onIncludeShowPromptChange: (checked: boolean) => void;
  onOpenChange: (open: boolean) => void;
  onRewriteUseGlossaryChange: (checked: boolean) => void;
  onUseOntologyContextChange: (checked: boolean) => void;
  rewriteUseGlossary: boolean;
}) {
  // 既定値からの変更有無でバッジを出す。用語・同義語と Show Prompt は既定 off なので ON が「変更あり」。
  const hasChangedOptions =
    rewriteUseGlossary ||
    !useOntologyContext ||
    !includeInterpretation ||
    includeShowPrompt;

  return (
    <section
      className="overflow-hidden rounded-md border border-border bg-surface text-sm"
      aria-labelledby="nl2sql-execution-options-heading"
      data-testid="nl2sql-execution-options"
    >
      <Button className="w-full justify-between"
        type="button"
        variant="ghost"
        size="md"
        aria-expanded={open}
        aria-controls="nl2sql-execution-options-body"
        onClick={() => onOpenChange(!open)}
        disabled={disabled}
      >
        <span className="flex min-w-0 items-center gap-action">
          <Sparkles size={16} className="shrink-0 text-fg" aria-hidden="true" />
          <span
            id="nl2sql-execution-options-heading"
            className="min-w-0 [overflow-wrap:anywhere]"
          >
            {t("nl2sql.executionOptions.title")}
          </span>
          {hasChangedOptions ? (
            <span data-surface-tint="accent" className="shrink-0 rounded-full bg-accent-subtle px-action py-text text-xs font-medium text-accent-fg">
              {t("nl2sql.selectAiOverrides.activeBadge")}
            </span>
          ) : null}
        </span>
        <DisclosureChevron
          expanded={open}
          size={16}
        />
      </Button>
      <div
        id="nl2sql-execution-options-body"
        hidden={!open}
        className={open ? "grid gap-block border-t border-border p-frame" : "hidden"}
      >
        <div className="grid gap-block md:grid-cols-2">
          <OptionCheckbox
            checked={rewriteUseGlossary}
            disabled={disabled}
            icon={Sparkles}
            label={t("nl2sql.rewrite.useGlossary")}
            onChange={onRewriteUseGlossaryChange}
          />
          <OptionCheckbox
            checked={useOntologyContext}
            disabled={disabled}
            icon={Network}
            label={t("nl2sql.executionOptions.useOntology")}
            onChange={onUseOntologyContextChange}
          />
          <OptionCheckbox
            checked={includeInterpretation}
            disabled={disabled}
            icon={Eye}
            label={t("nl2sql.executionOptions.includeInterpretation")}
            onChange={onIncludeInterpretationChange}
          />
          <OptionCheckbox
            checked={includeShowPrompt}
            disabled={disabled}
            icon={FileText}
            label={t("nl2sql.executionOptions.includeShowPrompt")}
            onChange={onIncludeShowPromptChange}
          />
        </div>
      </div>
    </section>
  );
}
