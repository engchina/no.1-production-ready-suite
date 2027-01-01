import {
  Disclosure,
  FormActionBar,
  FormGrid,
  FormStatus,
  SaveErrorBanner,
  Skeleton,
  StatusBadge,
  TextareaField,
  TimedLoadingState,
  useEditableForm,
} from "@production-ready/ui";
import { History, RotateCcw, Save } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { ErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { api, ApiError, type AnswerPromptKey, type AnswerPromptStage, type AnswerPromptView } from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { ja, t, type I18nKey } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useAnswerPrompts, useSaveAnswerPrompt } from "@/lib/queries";
import { focusFirstInvalidField } from "@/lib/required-fields";
import { toast } from "@/lib/toast";

import { answerPromptError, combinedReadonlyPrompt } from "./answer-prompt.logic";

const PROMPT_MAX = 50000;

/**
 * 編集できるプロンプト（生成の役割の文 `generation.role`・図の読み取り `image_retrieval` など）を 1 つ編集する。
 * 全体で 1 つの設定（検索・回答プロファイル・文書レシピでは上書きしない）。保存した内容は次の回答・次の解析から使う。
 * カードの枠は持たず、ほかの設定の節の中に置く。
 */
export function AnswerPromptPanel({
  promptKey,
  fieldLabel,
  onDirtyChange,
}: {
  promptKey: AnswerPromptKey;
  fieldLabel?: string;
  /** 未保存の編集があるかを親に知らせる（パネルを閉じるときの確認に使う。#4740）。 */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const query = useAnswerPrompts();
  const prompt = query.data?.prompts.find((item) => item.key === promptKey);
  if (query.isPending) {
    // ほかの読み込み中と同じく、先頭に文言と経過時間の行、その下に内容の形の Skeleton（#2510）。
    return (
      <TimedLoadingState
        label={t("settings.answerPrompts.loading")}
        operationKey={`answer-prompt-load:${promptKey}`}
        testId="answer-prompt-loading"
      >
        <Skeleton className="h-40 w-full" />
      </TimedLoadingState>
    );
  }
  // 裏の取り直しの失敗では、編集中の欄を片付けない。
  if (!prompt) {
    return (
      <ErrorState message={t("settings.answerPrompts.loadError")} onRetry={() => void query.refetch()} />
    );
  }
  return (
    <div className="space-y-block">
      <AnswerPromptEditor prompt={prompt} fieldLabel={fieldLabel} onDirtyChange={onDirtyChange} />
    </div>
  );
}

/** 編集欄の内容と、「既定に戻す」を押した後か（保存で、保存した内容の削除を送る）。 */
const promptForm = (prompt: AnswerPromptView) => ({ content: prompt.content, restoreDefault: false });

function AnswerPromptEditor({
  prompt,
  fieldLabel: suppliedLabel,
  onDirtyChange,
}: {
  prompt: AnswerPromptView;
  fieldLabel?: string;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const save = useSaveAnswerPrompt();
  const queryClient = useQueryClient();
  // 編集中の内容と版は、背景の再取得で上書きしない（UX 契約 workspace-state。#276・#7588）。
  const edit = useEditableForm({ saved: promptForm(prompt), version: prompt.etag });
  const { content, restoreDefault } = edit.form;
  const { dirty } = edit;
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.getAnswerPrompts();
    const current = latest.prompts.find((item) => item.key === prompt.key) ?? prompt;
    queryClient.setQueryData(["settings", "answer-prompts"], latest);
    save.reset();
    setShowError(false);
    return { saved: promptForm(current), version: current.etag };
  });
  const saveError = save.error instanceof ApiError ? save.error.message : t("settings.answerPrompts.saveError");
  // 保存を押した後だけ欄のエラーを出す（直すと消える）。
  const [showError, setShowError] = useState(false);
  const fieldLabel = suppliedLabel ?? t(`settings.answerPrompts.${prompt.key}.field` as I18nKey);
  const error = answerPromptError(content, fieldLabel, prompt.required_placeholders, prompt.required_tokens);
  // 保存中は離脱を止める。
  useLeaveGuard(dirty, save.isPending);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  const inputId = `answer-prompt-${prompt.key}`;

  function submit() {
    if (save.isPending) return;
    // 空・必須の placeholder の欠けは送る前に欄の下へ出す（backend の validate_prompt と同じ規則。#1010）。
    setShowError(true);
    if (focusFirstInvalidField([[inputId, error]])) return;
    save.mutate(
      { key: prompt.key, version: edit.version, content: restoreDefault ? null : content },
      // 保存の成功は Toast、失敗は操作の行の FormStatus（messaging.md §10.2）。
      { onSuccess: (data) => {
          const saved = data.prompts.find((item) => item.key === prompt.key);
          if (saved) edit.markSaved(promptForm(saved), saved.etag, edit.form);
          toast.success(t("settings.answerPrompts.saved"));
        } }
    );
  }

  function discard() {
    save.reset();
    setShowError(false);
    edit.discard();
  }

  function reset() {
    save.reset();
    setShowError(false);
    // 変えていないプロンプトは、もともと既定の文を使っている（消すものが無い）。
    edit.setForm({ content: prompt.default_content, restoreDefault: prompt.customized });
  }

  return (
    <div className="space-y-action">
      {/* 空のままでは保存できない（既定へ戻すのは「既定に戻す」）ので必須（#531）。 */}
      {/* prompt は所属するカード・パネルの可用幅を使う。 */}
      <FormGrid columns={1} width="full">
        <TextareaField
          id={inputId}
          width="full"
          label={fieldLabel}
          required
          helper={prompt.required_placeholders.length || prompt.required_tokens?.length ? t("settings.answerPrompts.placeholders", {
            names: [...prompt.required_placeholders.map((name) => `{{${name}}}`), ...(prompt.required_tokens ?? [])].join("、"),
          }) : t("settings.answerPrompts.noPlaceholders")}
          error={showError ? (error ?? undefined) : undefined}
          value={content}
          maxLength={PROMPT_MAX}
          rows={16}
          spellCheck={false}
          monospace
          disabled={save.isPending}
          onChange={(event) => {
            save.reset();
            const value = event.target.value;
            edit.setForm((current) => ({
              content: value,
              restoreDefault: current.restoreDefault && value === prompt.default_content,
            }));
          }}
        />
      </FormGrid>
      <SaveErrorBanner
        message={reloadLatest ? saveError : null}
        attemptKey={save.submittedAt}
        onReloadLatest={reloadLatest}
        testId={`${inputId}-save-error`}
      />
      <FormActionBar
        ariaLabel={t("settings.answerPrompts.actions.label")}
        primaryActions={[
          {
            id: "save",
            label: t("settings.answerPrompts.save"),
            icon: Save,
            loading: save.isPending,
            disabled: !dirty || save.isPending,
            onClick: submit,
          },
        ]}
        secondaryActions={[
          {
            id: "discard",
            label: t("settings.answerPrompts.discard"),
            icon: RotateCcw,
            disabled: !dirty || save.isPending,
            onClick: discard,
          },
        ]}
        restoreDefaultsAction={{
          id: "restore-default",
          label: t("settings.answerPrompts.reset"),
          icon: History,
          disabled: save.isPending || (content === prompt.default_content && (!prompt.customized || restoreDefault)),
          onClick: reset,
        }}
        status={
          save.isError && !reloadLatest ? (
            <FormStatus tone="danger" message={saveError} />
          ) : dirty ? (
            <FormStatus tone="warning" message={t(restoreDefault ? "settings.answerPrompts.resetPending" : "settings.answerPrompts.unsaved")} />
          ) : (
            prompt.customized ? <StatusBadge
              variant="info"
              label={t("settings.answerPrompts.customized", {
                value: prompt.updated_at ? formatDateTime(prompt.updated_at) : "—",
              })}
            /> : null
          )
        }
      />
    </div>
  );
}

/** 各機能の設定で共通のプロンプト編集操作を示す。 */
export function FeaturePromptDisclosure({
  promptKey,
  onDirtyChange,
}: {
  promptKey: AnswerPromptKey;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  // 見出しの言い換えにしかならない説明は持たない（Wiki の案内など。D-6264）。
  const descriptionKey = `settings.answerPrompts.${promptKey}.description`;
  return (
    <Disclosure
      summary={t(`settings.answerPrompts.${promptKey}.title` as I18nKey)}
      description={descriptionKey in ja ? t(descriptionKey as I18nKey) : undefined}
      surface="sunken"
    >
      <AnswerPromptPanel promptKey={promptKey} onDirtyChange={onDirtyChange} />
      {promptKey === "image_retrieval" ? <VisionPromptRules /> : null}
    </Disclosure>
  );
}


/**
 * 図・画像の読み取りの共通の読み取り指示と、固定の指示・出力形式を同じ場所で確認する。
 * 入力テンプレートは「プロンプト」の欄で編集する（#6273）。
 */
function VisionPromptRules() {
  const query = useAnswerPrompts();
  const stage = query.data?.stages.find((item) => item.id === "picture_description");
  if (!stage?.prompts.length) return null;
  return (
    <Disclosure summary={t("settings.answerPrompts.fixedRules")} surface="sunken" data-testid="vision-prompt-parts">
      <p className="text-sm text-fg-muted">{t("settings.answerPrompts.visionInstructions.description")}</p>
      <StagePromptParts stageId={stage.id} parts={stage.prompts} editorsShownAbove={["image_retrieval"]} />
    </Disclosure>
  );
}

/**
 * 1 つの段の部品を出す（#6273）。編集できる部品は編集欄にし、読み取り専用の部品は送る順に
 * 「━━ 部品の名前（使う条件） ━━」の見出しを付けて 1 つの欄にまとめる。部品が 1 つの段は、その部品の欄だけを出す。
 * `editorsShownAbove` の key は、同じ画面のほかの場所に編集欄があるので、ここには編集欄を出さない。
 */
export function StagePromptParts({
  stageId,
  parts,
  editorsShownAbove = [],
}: {
  stageId: string;
  parts: AnswerPromptStage["prompts"];
  editorsShownAbove?: readonly AnswerPromptKey[];
}) {
  const combined = combinedReadonlyPrompt(parts, (partId) =>
    t(`settings.answerPrompts.partHeading.${stageId}.${partId}` as I18nKey)
  );
  const partLabel = (partId: string) => t(`settings.answerPrompts.part.${partId}` as I18nKey);
  return (
    <>
      {parts.map((part) =>
        part.prompt_key ? (
          editorsShownAbove.includes(part.prompt_key) ? null : (
            <AnswerPromptPanel key={part.id} promptKey={part.prompt_key} fieldLabel={partLabel(part.id)} />
          )
        ) : combined === null ? (
          // 読み取り専用の指示の文も、編集の欄と同じく区画の全幅を使う（#4847・#5851）。
          <FormGrid key={part.id} columns={1} width="full">
            <TextareaField
              id={`answer-prompt-${stageId}-${part.id}`}
              label={partLabel(part.id)}
              value={part.content}
              readOnly
              monospace
              rows={12}
            />
          </FormGrid>
        ) : null
      )}
      {combined === null ? null : (
        <FormGrid columns={1} width="full">
          <TextareaField
            id={`answer-prompt-${stageId}-readonly`}
            label={t("settings.answerPrompts.readonlyParts")}
            value={combined}
            readOnly
            monospace
            rows={16}
          />
        </FormGrid>
      )}
    </>
  );
}
