import {
  MessageText,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Disclosure,
  FormActionBar,
  FormStatus,
  SaveErrorBanner,
  StatusBadge,
  SelectField,
  Switch,
  TextField,
  useEditableForm,
} from "@production-ready/ui";
import { ListChecks, RotateCcw, Save, Sparkles } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { canOpenNavRoute } from "@/components/layout/nav-config";
import { useAuth } from "@/components/security/AuthProvider";
import { api, ApiError, type ImagePurpose, type ParserAdapterSettingsData } from "@/lib/api";
import { t, type I18nKey } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { queryKeys, useExtractionFieldsSettings, useUpdateParserAdapterSettings } from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";
import { SETTINGS_ANCHORS } from "@/lib/settings-anchors";
import { toast } from "@/lib/toast";

import { FeaturePromptDisclosure } from "./AnswerPromptEditor";
import { ExtractionFieldsEditor } from "./ExtractionFieldsEditor";
import { SectionRulesEditor } from "./SectionRulesEditor";

type PostParseField =
  | "vision_enabled"
  | "heading_level_inference_enabled"
  | "field_extraction_enabled"
  | "navigation_summary_enabled"
  | "document_summary_enabled";
type PostParseForm = Record<PostParseField, boolean> & {
  /** 図・表の説明（Vision）を同時に呼ぶ数の上限（入力中の文字列。#2002）。 */
  vision_concurrency: string;
  vision_image_purpose: ImagePurpose;
};

export const VISION_CONCURRENCY_MIN = 1;
export const VISION_CONCURRENCY_MAX = 16;
const VISION_CONCURRENCY_DEFAULT = 4;
const VISION_CONCURRENCY_FIELD_ID = "post-parse-vision-concurrency";

/** 入力の文字列を同時の数にする（整数で範囲の中だけ。ほかは null）。 */
export function parseVisionConcurrency(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return parsed >= VISION_CONCURRENCY_MIN && parsed <= VISION_CONCURRENCY_MAX ? parsed : null;
}

/**
 * 解析の後の処理の順（取込の `_attach_vision` → `_attach_heading_levels` → `_attach_extraction_fields`
 * → `_attach_navigation_tree`）。最後の「文書の要約」は、分割・埋め込み・索引まで終えた後の後段（#4793）。
 */
const POST_PARSE_STEPS: readonly {
  field: PostParseField;
  label: I18nKey;
  hint: I18nKey;
  anchor: string;
}[] = [
  {
    field: "vision_enabled",
    label: "knowledgeBases.adapter.field.vision",
    hint: "settings.parserAdapters.postParse.vision.hint",
    anchor: SETTINGS_ANCHORS.vision,
  },
  {
    field: "heading_level_inference_enabled",
    label: "knowledgeBases.adapter.field.headingLevels",
    hint: "settings.parserAdapters.postParse.headingLevels.hint",
    anchor: SETTINGS_ANCHORS.headingLevels,
  },
  {
    field: "field_extraction_enabled",
    label: "knowledgeBases.adapter.field.fieldExtraction",
    hint: "settings.parserAdapters.postParse.fieldExtraction.hint",
    anchor: SETTINGS_ANCHORS.fieldExtraction,
  },
  {
    field: "navigation_summary_enabled",
    label: "knowledgeBases.adapter.field.navigationSummary",
    hint: "settings.parserAdapters.postParse.navigationSummary.hint",
    anchor: SETTINGS_ANCHORS.navigationSummary,
  },
  {
    field: "document_summary_enabled",
    label: "settings.parserAdapters.postParse.documentSummary.label",
    hint: "settings.parserAdapters.postParse.documentSummary.hint",
    anchor: SETTINGS_ANCHORS.documentSummary,
  },
];

function formFromSettings(settings: ParserAdapterSettingsData): PostParseForm {
  return {
    vision_enabled: settings.vision_enabled,
    vision_image_purpose: settings.vision_image_purpose,
    heading_level_inference_enabled: settings.heading_level_inference_enabled ?? false,
    field_extraction_enabled: settings.field_extraction_enabled,
    navigation_summary_enabled: settings.navigation_summary_enabled,
    document_summary_enabled: settings.document_summary_enabled ?? true,
    vision_concurrency: String(settings.vision_concurrency ?? VISION_CONCURRENCY_DEFAULT),
  };
}

function sameForm(left: PostParseForm, right: PostParseForm) {
  return (
    left.vision_image_purpose === right.vision_image_purpose &&
    POST_PARSE_STEPS.every((step) => left[step.field] === right[step.field]) &&
    left.vision_concurrency.trim() === right.vision_concurrency.trim()
  );
}

/**
 * 文書解析の「解析後の処理」（#528）。Vision・見出し階層・項目抽出・章節規則・章節要約・文書の要約の全体の既定を、
 * 取込の処理順に並べて保存する（保存先は backend/.env。文書の要約のほかは文書のレシピで上書きできる）。
 * Vision の読み取りプロンプトと、項目抽出の項目の定義も、それぞれの項目の中で編集する。
 */
export function PostParseSettingsCard({ settings }: { settings: ParserAdapterSettingsData }) {
  const save = useUpdateParserAdapterSettings();
  const queryClient = useQueryClient();
  // 版はこの節だけのもの。同じ画面のほかの節の保存とは競合しない（D-7584・#7588）。
  const edit = useEditableForm({
    saved: formFromSettings(settings),
    version: settings.post_parse_etag,
    same: sameForm,
  });
  const { form, setForm, dirty } = edit;
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.getParserAdapterSettings();
    queryClient.setQueryData(queryKeys.parserAdapterSettings, latest);
    save.reset();
    setShowConcurrencyError(false);
    return { saved: formFromSettings(latest), version: latest.post_parse_etag };
  });
  const saveError =
    save.error instanceof ApiError ? save.error.message : t("settings.parserAdapters.postParse.saveError");
  useLeaveGuard(dirty, save.isPending);
  const fieldsQuery = useExtractionFieldsSettings();
  const fieldCount = fieldsQuery.data?.fields.length;
  const usesStandardFields = fieldsQuery.data?.uses_standard === true;

  function toggle(field: PostParseField, checked: boolean) {
    save.reset();
    setForm((current) => ({ ...current, [field]: checked }));
  }

  const concurrency = parseVisionConcurrency(form.vision_concurrency);
  const [showConcurrencyError, setShowConcurrencyError] = useState(false);
  const concurrencyError =
    showConcurrencyError && concurrency === null
      ? t("settings.parserAdapters.postParse.vision.concurrencyError", {
          min: VISION_CONCURRENCY_MIN,
          max: VISION_CONCURRENCY_MAX,
        })
      : undefined;

  function submit() {
    if (save.isPending) return;
    if (concurrency === null) {
      setShowConcurrencyError(true);
      document.getElementById(VISION_CONCURRENCY_FIELD_ID)?.focus();
      return;
    }
    const payload = {
      vision_enabled: form.vision_enabled,
      vision_image_purpose: form.vision_image_purpose,
      heading_level_inference_enabled: form.heading_level_inference_enabled,
      field_extraction_enabled: form.field_extraction_enabled,
      navigation_summary_enabled: form.navigation_summary_enabled,
      document_summary_enabled: form.document_summary_enabled,
      vision_concurrency: concurrency,
    };
    save.mutate({ version: edit.version, body: payload }, {
      onSuccess: (data) => {
        edit.markSaved(formFromSettings(data), data.post_parse_etag, form);
        // 保存の成功は Toast、失敗は操作の行の FormStatus（messaging.md §10.2）。
        toast.success(t("settings.parserAdapters.postParse.saved"));
      },
    });
  }

  function reset() {
    save.reset();
    setShowConcurrencyError(false);
    edit.discard();
  }

  const extras: Record<PostParseField, ReactNode> = {
    vision_enabled: (
      <>
        <SelectField<ImagePurpose>
          id="post-parse-image-purpose"
          width="md"
          label={t("imagePurpose.label")}
          helper={t("imagePurpose.hint")}
          options={[{value: "record", label: t("imagePurpose.record")}, {value: "example", label: t("imagePurpose.example")}]}
          value={form.vision_image_purpose}
          disabled={save.isPending}
          onValueChange={(value) => {
            save.reset();
            setForm((current) => ({...current, vision_image_purpose: value}));
          }}
        />
        <TextField
          id={VISION_CONCURRENCY_FIELD_ID}
          type="number"
          inputMode="numeric"
          min={VISION_CONCURRENCY_MIN}
          max={VISION_CONCURRENCY_MAX}
          width="xs"
          label={t("settings.parserAdapters.postParse.vision.concurrency")}
          helper={t("settings.parserAdapters.postParse.vision.concurrencyHint", {
            min: VISION_CONCURRENCY_MIN,
            max: VISION_CONCURRENCY_MAX,
          })}
          error={concurrencyError}
          required
          disabled={save.isPending}
          value={form.vision_concurrency}
          onValueChange={(value) => {
            save.reset();
            setForm((current) => ({ ...current, vision_concurrency: value }));
          }}
        />
        <VisionExtras />
      </>
    ),
    heading_level_inference_enabled: <FeaturePromptDisclosure promptKey="heading_levels" />,
    field_extraction_enabled: (
      <>
        {form.field_extraction_enabled && fieldCount === 0 ? (
          <FormStatus
            tone="warning"
            size="xs"
            message={t("settings.parserAdapters.postParse.fieldExtraction.empty")}
          />
        ) : null}
        <FeaturePromptDisclosure promptKey="field_extraction" />
        <Disclosure
          summary={t("settings.parserAdapters.postParse.fieldExtraction.definitions")}
          icon={ListChecks}
          surface="sunken"
          meta={
            fieldCount !== undefined ? (
              <span className="flex flex-wrap items-center gap-action">
                {/* 一度も保存していない環境は標準の項目を使う（#556）。 */}
                {usesStandardFields ? (
                  <StatusBadge
                    variant="info"
                    label={t("settings.parserAdapters.postParse.fieldExtraction.standard")}
                  />
                ) : null}
                <span className="tnum text-xs text-fg-muted">
                  {t("settings.parserAdapters.postParse.fieldExtraction.count", {
                    count: fieldCount,
                  })}
                </span>
              </span>
            ) : null
          }
        >
          <ExtractionFieldsEditor />
        </Disclosure>
      </>
    ),
    navigation_summary_enabled: <FeaturePromptDisclosure promptKey="navigation_summary" />,
    document_summary_enabled: <FeaturePromptDisclosure promptKey="document_summary" />,
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start gap-action">
          <div data-surface-tint="info" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-info-subtle text-info-fg">
            <Sparkles size={20} aria-hidden />
          </div>
          <div className="space-y-text">
            <CardTitle>{t("settings.parserAdapters.postParse.title")}</CardTitle>
            <CardDescription>{t("settings.parserAdapters.postParse.description")}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <ol className="space-y-block">
          {POST_PARSE_STEPS.map((step, index) => {
            const labelId = `${step.anchor}-label`;
            const hintId = `${step.anchor}-hint`;
            const name = t(step.label);
            return (
              <Fragment key={step.field}>
                {step.field === "navigation_summary_enabled" ? (
                  <li
                    id={SETTINGS_ANCHORS.sectionRules}
                    className="scroll-mt-24 space-y-text rounded-md border border-border bg-surface p-frame"
                  >
                    <h3 className="text-sm font-semibold text-fg">
                      {t("settings.parserAdapters.postParse.step", {
                        index: 4,
                        name: t("sectionRules.title"),
                      })}
                    </h3>
                    <SectionRulesEditor />
                  </li>
                ) : null}
                <li
                  id={step.anchor}
                  // hash で移動したときに、上端の固定ヘッダーに隠れないようにする。
                  className="scroll-mt-24 space-y-block rounded-md border border-border bg-surface p-frame"
                >
                  <div className="flex items-start justify-between gap-block">
                    <div className="space-y-text min-w-0">
                      <h3 id={labelId} className="text-sm font-semibold text-fg">
                        {t("settings.parserAdapters.postParse.step", {
                          index: index + (index >= 3 ? 2 : 1),
                          name,
                        })}
                      </h3>
                      <p id={hintId} className="text-xs leading-relaxed text-fg-muted">
                        <MessageText text={t(step.hint)} />
                        {step.field === "navigation_summary_enabled" && settings.navigation_summary_max_nodes != null ? (
                          <> {t("settings.parserAdapters.postParse.navigationSummary.limit", {count: settings.navigation_summary_max_nodes})}</>
                        ) : null}
                      </p>
                    </div>
                    <Switch
                      checked={form[step.field]}
                      disabled={save.isPending}
                      aria-label={name}
                      aria-describedby={hintId}
                      onCheckedChange={(checked) => toggle(step.field, checked)}
                    />
                  </div>
                  {extras[step.field]}
                </li>
              </Fragment>
            );
          })}
          <li className="space-y-block rounded-md border border-border bg-surface p-frame">
            <div className="space-y-text">
              <h3 className="text-sm font-semibold text-fg">
                {t("settings.parserAdapters.postParse.step", { index: 7, name: t("settings.parserAdapters.postParse.wiki.title") })}
              </h3>
              <p className="text-xs text-fg-muted">{t("settings.parserAdapters.postParse.wiki.hint")}</p>
            </div>
            <FeaturePromptDisclosure promptKey="wiki_build" />
          </li>
        </ol>
        <SaveErrorBanner
          message={reloadLatest ? saveError : null}
          attemptKey={save.submittedAt}
          onReloadLatest={reloadLatest}
          testId="post-parse-save-error"
        />
        <FormActionBar
          ariaLabel={t("settings.parserAdapters.postParse.actionsLabel")}
          primaryActions={[
            {
              id: "save",
              label: t("settings.parserAdapters.postParse.save"),
              icon: Save,
              loading: save.isPending,
              disabled: !dirty,
              onClick: submit,
            },
          ]}
          secondaryActions={[
            {
              id: "reset",
              label: t("settings.parserAdapters.actions.reset"),
              icon: RotateCcw,
              disabled: !dirty || save.isPending,
              onClick: reset,
            },
          ]}
          status={
            save.isError && !reloadLatest ? (
              <FormStatus tone="danger" message={saveError} />
            ) : dirty ? (
              <FormStatus tone="warning" message={t("settings.parserAdapters.actions.unsaved")} />
            ) : null
          }
        />
      </CardContent>
    </Card>
  );
}

/** Vision の項目の補足: 既定の Vision モデルの場所と、図・画像の読み取りプロンプト（全体で 1 つ）。 */
function VisionExtras() {
  const { hasPermission } = useAuth();
  const canOpenModel = canOpenNavRoute(APP_ROUTES.settingsModel, hasPermission);
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-action gap-y-text text-xs text-fg-muted">
        {t("settings.parserAdapters.postParse.vision.model")}
        {canOpenModel ? (
          <Link
            to={APP_ROUTES.settingsModel}
            className="font-medium text-accent-fg underline-offset-2 hover:underline"
          >
            {t("settings.parserAdapters.postParse.vision.openModel")}
          </Link>
        ) : null}
      </p>
      {/* 読み取りの指示は Vision を使うときだけ効く。全体で 1 つなので、既定を無効にしていても編集できる（#497）。 */}
      <FeaturePromptDisclosure promptKey="image_retrieval" />
    </>
  );
}
