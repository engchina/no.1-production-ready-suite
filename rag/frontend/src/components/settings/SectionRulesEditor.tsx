import {
  MessageText,
  Button,
  Disclosure,
  FormActionBar,
  FormGrid,
  FormSkeleton,
  FormStatus,
  SaveErrorBanner,
  restoreMovedRowFocus,
  RowActionMenu,
  SelectField,
  Switch,
  TextField,
  TimedLoadingState,
  toast,
  type EntityAction,
  type SelectFieldOption,
  ListScrollRegion,
  useEditableForm,
} from "@production-ready/ui";
import { ArrowDown, ArrowUp, History, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { SECTION_RULES_OPTIONS } from "@/components/documents/DocumentProcessingConfigPanel.values";
import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import {
  api,
  ApiError,
  type SectionRule,
  type SectionRulesMode,
  type SectionRulesSettingsData,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import {
  useSaveSectionRulesSettings,
  useSectionRulesSettings,
} from "@/lib/queries";
import { listScrollLabel } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";

const LEVEL_OPTIONS: SelectFieldOption<string>[] = [1, 2, 3, 4, 5, 6].map((level) => ({
  value: String(level),
  label: t("sectionRules.level", { level }),
}));

type Draft = { mode: SectionRulesMode; rules: SectionRule[] };

function draftFrom(data: SectionRulesSettingsData): Draft {
  return { mode: data.mode, rules: data.rules };
}

/** 製品の既定（「既定に戻す」が下書きに入れる。保存するまで確定しない。#5468）。 */
function defaultDraftFrom(data: SectionRulesSettingsData): Draft {
  return { mode: data.default_mode, rules: data.default_rules };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return a.mode === b.mode && JSON.stringify(a.rules) === JSON.stringify(b.rules);
}

/** 正規表現として読めるか（backend の検証と同じく、保存の前に欄の下で知らせる）。 */
function patternError(pattern: string): string | undefined {
  if (!pattern.trim()) return t("sectionRules.error.patternRequired");
  try {
    new RegExp(pattern);
    return undefined;
  } catch {
    return t("sectionRules.error.patternInvalid");
  }
}

function move<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * 章節の抽出規則の全体の既定（#715）。方式（解析エンジンの見出し / プリセット / 独自の規則）を選び、
 * 独自の規則は名前・正規表現・階層・有効を一覧で編集する（並びが優先順位）。規則は章節ナビゲーションの
 * 章節だけに当て、取込のやり直しは要らない。
 */
export function SectionRulesEditor() {
  const query = useSectionRulesSettings();
  const save = useSaveSectionRulesSettings();
  const queryClient = useQueryClient();
  const edit = useEditableForm<Draft | null>({
    saved: query.data ? draftFrom(query.data) : null,
    version: query.data?.etag ?? "",
  });
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.getSectionRulesSettings();
    queryClient.setQueryData(["settings", "section-rules"], latest);
    clearStatus();
    return { saved: draftFrom(latest), version: latest.etag };
  });

  function clearStatus() {
    save.reset();
    setSubmitted(false);
    setError("");
  }

  if (query.isPending) {
    return (
      <TimedLoadingState label={t("sectionRules.loading")} operationKey="section-rules">
        <FormSkeleton fields={3} />
      </TimedLoadingState>
    );
  }
  const data = query.data;
  const current = edit.form;
  // 裏の取り直しの失敗では、編集中の欄を片付けない。
  if (!data || !current) {
    return (
      <ApiErrorState
        error={query.error}
        fallback={t("sectionRules.error.load")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const { dirty } = edit;
  const saving = save.isPending;
  const presetRules = current.mode === "custom" ? [] : (data.presets[current.mode] ?? []);
  const update = (next: Partial<Draft>) => edit.setForm({ ...current, ...next });
  const updateRule = (index: number, patch: Partial<SectionRule>) =>
    update({ rules: current.rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)) });
  const errors = current.mode === "custom" ? current.rules.map((rule) => ({
    name: rule.name.trim() ? undefined : t("sectionRules.error.nameRequired"),
    pattern: patternError(rule.pattern),
  })) : [];
  const hasErrors = errors.some((item) => item.name || item.pattern);

  const submit = () => {
    save.reset();
    setSubmitted(true);
    if (hasErrors) {
      setError(t("sectionRules.error.fix"));
      const index = errors.findIndex((item) => item.name || item.pattern);
      const field = document.getElementById(`section-rule-${errors[index].name ? "name" : "pattern"}-${index}`);
      // 一覧を畳んだまま保存したときも、誤りの欄を見せる。
      const details = field?.closest("details");
      if (details) details.open = true;
      field?.focus();
      return;
    }
    setError("");
    save.mutate({ version: edit.version, ...current }, {
      onSuccess: (saved) => {
        edit.markSaved(draftFrom(saved), saved.etag, current);
        setSubmitted(false);
        toast.success(t("sectionRules.toast.saved"));
      },
      onError: (failure) =>
        setError(failure instanceof ApiError ? failure.message : t("sectionRules.error.save")),
    });
  };

  /** 規則を動かし、動かした先の行のメニューへフォーカスを移す（行は位置で区別するので、行き先の行は既にある。#7838）。 */
  const moveRule = (from: number, to: number) => {
    update({ rules: move(current.rules, from, to) });
    restoreMovedRowFocus({
      current: document.querySelector<HTMLElement>(`[data-testid="section-rule-actions-${to}-trigger"]`),
    });
  };
  const addRule = () => {
    update({ rules: [...current.rules, { name: "", pattern: "", level: 1, enabled: true }] });
    // 追加した行の名前へフォーカスを移す（描画の後）。
    requestAnimationFrame(() => document.getElementById(`section-rule-name-${current.rules.length}`)?.focus());
  };

  const rowActions = (index: number): EntityAction[] => [
    {
      id: "up",
      label: t("sectionRules.action.moveUp"),
      icon: ArrowUp,
      disabled: saving || index === 0,
      onSelect: () => moveRule(index, index - 1),
    },
    {
      id: "down",
      label: t("sectionRules.action.moveDown"),
      icon: ArrowDown,
      disabled: saving || index === current.rules.length - 1,
      onSelect: () => moveRule(index, index + 1),
    },
    {
      id: "delete",
      label: t("sectionRules.action.delete"),
      icon: Trash2,
      tone: "danger",
      disabled: saving,
      onSelect: () => update({ rules: current.rules.filter((_, i) => i !== index) }),
    },
  ];

  return (
    <div className="space-y-block" data-testid="section-rules-editor">
      <div className="space-y-text">
        <p className="text-xs text-fg-muted">{t("sectionRules.description")}</p>
        <p className="text-xs text-fg-muted">{t("sectionRules.scopeHint")}</p>
      </div>
      {/* 方式と規則の行はフォームの最大幅まで（パターンの欄が 1920px で伸びすぎない。#1891）。 */}
      <FormGrid columns={1}>
        <SelectField
          id="section-rules-mode"
          label={t("sectionRules.mode.label")}
          value={current.mode}
          options={SECTION_RULES_OPTIONS}
          width="lg"
          wrapOptions
          disabled={saving}
          onValueChange={(mode) => update({ mode })}
        />

        {current.mode === "parser" ? (
          <p className="text-sm text-fg-muted"><MessageText text={t("sectionRules.parserHint")} /></p>
        ) : current.mode !== "custom" ? (
          <div className="space-y-action">
            <p className="text-sm text-fg-muted">{t("sectionRules.presetHint")}</p>
            <ul className="divide-y divide-border rounded-md border border-border bg-surface">
              {presetRules.map((rule) => (
                <li key={rule.name} className="flex flex-wrap items-center gap-x-block gap-y-text px-frame py-action text-sm">
                  <span className="font-medium text-fg">{rule.name}</span>
                  <span className="text-xs text-fg-muted">{t("sectionRules.level", { level: rule.level })}</span>
                  <code className="break-all text-xs text-fg-muted">{rule.pattern}</code>
                </li>
              ))}
            </ul>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={Plus}
              disabled={saving}
              onClick={() => update({ mode: "custom", rules: presetRules })}
            >
              {t("sectionRules.action.copyPreset")}
            </Button>
          </div>
        ) : (
          <Disclosure summary={t("sectionRules.customDetails")} defaultOpen>
          <div className="space-y-action">
            <p className="text-sm text-fg-muted"><MessageText text={t("sectionRules.customHint")} /></p>
            {current.rules.length > 0 ? (
              // 1 行に 1 規則の欄を並べる表の形の編集の行（名前 sm・パターンは残りの幅・階層 xs）なので、欄の幅の段の
              // 検査（findFieldsOffWidthScale）の対象から外す（表の中の欄と同じ扱い。#1891）。
              // 規則の数に上限が無いので、高い行の一覧の高さで止める（上限の無いフォームの繰り返し。#4636）。
              <ListScrollRegion size="card" label={listScrollLabel(t("sectionRules.list.label"))}>
              <ol className="space-y-action" aria-label={t("sectionRules.list.label")} data-field-width-exempt="">
                {current.rules.map((rule, index) => {
                  const rowErrors = submitted ? errors[index] : undefined;
                  const name = rule.name.trim() || t("sectionRules.untitled");
                  return (
                    // 欄の値はすべて下書きが持つので、位置を key にする。名前を key に入れると、1 文字ごとに欄が作り直される。
                    <li
                      key={index}
                      className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-action rounded-md border border-border bg-surface p-frame sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_8rem_auto_auto]"
                    >
                      <div className="col-span-3 sm:col-span-1">
                        <TextField
                          id={`section-rule-name-${index}`}
                          label={t("sectionRules.field.name")}
                          width="sm"
                          size="sm"
                          value={rule.name}
                          disabled={saving}
                          error={rowErrors?.name}
                          onValueChange={(value) => updateRule(index, { name: value })}
                        />
                      </div>
                      <div className="col-span-3 sm:col-span-1">
                        <TextField
                          id={`section-rule-pattern-${index}`}
                          label={t("sectionRules.field.pattern")}
                          width="full"
                          size="sm"
                          value={rule.pattern}
                          disabled={saving}
                          placeholder="^第[0-9]+章"
                          error={rowErrors?.pattern}
                          onValueChange={(value) => updateRule(index, { pattern: value })}
                        />
                      </div>
                      <SelectField
                        id={`section-rule-level-${index}`}
                        label={t("sectionRules.field.level")}
                        width="xs"
                        size="sm"
                        value={String(rule.level)}
                        disabled={saving}
                        options={LEVEL_OPTIONS}
                        onValueChange={(value) => updateRule(index, { level: Number(value) })}
                      />
                      <label className="flex items-center gap-action pt-section text-xs text-fg-muted">
                        <Switch
                          checked={rule.enabled}
                          disabled={saving}
                          aria-label={t("sectionRules.field.enabledAria", { name })}
                          onCheckedChange={(enabled) => updateRule(index, { enabled })}
                        />
                        {t("sectionRules.field.enabled")}
                      </label>
                      <div className="pt-section">
                        <RowActionMenu
                          actions={rowActions(index)}
                          ariaLabel={t("sectionRules.actions.aria", { name })}
                          testId={`section-rule-actions-${index}`}
                        />
                      </div>
                    </li>
                  );
                })}
              </ol>
              </ListScrollRegion>
            ) : (
              <p className="text-sm text-fg-muted"><MessageText text={t("sectionRules.empty")} /></p>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={Plus}
              disabled={saving}
              onClick={addRule}
            >
              {t("sectionRules.action.add")}
            </Button>
          </div>
          </Disclosure>
        )}
      </FormGrid>

      <SaveErrorBanner
        message={reloadLatest ? error : null}
        attemptKey={save.submittedAt}
        onReloadLatest={reloadLatest}
        testId="section-rules-save-error"
      />
      <FormActionBar
        ariaLabel={t("sectionRules.actions.form")}
        primaryActions={[
          {
            id: "save",
            label: t("sectionRules.action.save"),
            icon: Save,
            loading: save.isPending,
            disabled: !dirty,
            onClick: submit,
          },
        ]}
        secondaryActions={[
          {
            id: "discard",
            label: t("sectionRules.action.discard"),
            icon: RotateCcw,
            disabled: !dirty || saving,
            onClick: () => {
              clearStatus();
              edit.discard();
            },
          },
        ]}
        restoreDefaultsAction={{
          id: "reset",
          label: t("sectionRules.reset.action"),
          icon: History,
          disabled: save.isPending || sameDraft(current, defaultDraftFrom(data)),
          // 既定値を下書きに入れるだけで、「保存」で確定する（#5468）。
          onClick: () => {
            clearStatus();
            edit.setForm(defaultDraftFrom(data));
          },
        }}
        status={
          error && !reloadLatest ? (
            <FormStatus tone="danger" message={error} />
          ) : dirty ? (
            <FormStatus tone="warning" message={t("sectionRules.unsaved")} />
          ) : null
        }
      />

    </div>
  );
}
