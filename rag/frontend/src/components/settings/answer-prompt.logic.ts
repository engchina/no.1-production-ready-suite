/**
 * 編集できるプロンプトの欄の検証（#1010）。規則は backend の `validate_prompt` と同じ
 * （空白だけは空、必須の placeholder `{{name}}` がすべて含まれていること）。
 */

import { t } from "@/lib/i18n";
import { requiredTextError } from "@/lib/required-fields";

export function answerPromptError(
  content: string,
  fieldLabel: string,
  requiredPlaceholders: readonly string[],
  requiredTokens: readonly string[] = []
): string | null {
  const empty = requiredTextError(content, t("validation.required", { field: fieldLabel }));
  if (empty) return empty;
  const missing = requiredPlaceholders
    .map((name) => `{{${name}}}`)
    .concat([...requiredTokens])
    .filter((placeholder) => !content.includes(placeholder));
  return missing.length
    ? t("settings.answerPrompts.missingPlaceholders", { names: missing.join("、") })
    : null;
}

/** 処理の順の区分ごとにまとめた段（#2054）。 */
export interface AnswerPromptPhaseGroup<T extends { phase: string }> {
  phase: T["phase"];
  stages: T[];
}

/**
 * 段を処理の順のまま、続く同じ区分ごとにまとめる。backend が処理の順に並べて返すので並べ替えない
 * （区分が飛び飛びに来ても順を入れ替えず、別のまとまりにする）。
 */
export function groupStagesByPhase<T extends { phase: string }>(stages: readonly T[]): AnswerPromptPhaseGroup<T>[] {
  const groups: AnswerPromptPhaseGroup<T>[] = [];
  for (const stage of stages) {
    const last = groups.at(-1);
    if (last && last.phase === stage.phase) last.stages.push(stage);
    else groups.push({ phase: stage.phase, stages: [stage] });
  }
  return groups;
}

/** 検索方法に配置する、質問の解釈と検索の区分。 */
export function isRetrievalPromptStage(stage: { id?: string; phase: string }): boolean {
  // 条件認識だけは回答前の確認の指示として「回答プロンプト」に置く。
  return stage.id !== "support_guide_conditions" && ["question", "retrieval"].includes(stage.phase);
}

/** 段の部品（backend の `readonly_prompt_stages` の 1 件）。 */
export interface AnswerPromptPartLike {
  id: string;
  content: string;
  prompt_key?: string | null;
}

/** まとめた欄の部品の見出しを挟む罫線の文字。 */
export const PART_RULE = "━━";

/**
 * 部品が 2 つ以上の段の読み取り専用の部品を、送る順に 1 つの文にまとめる（#6273）。
 * 各部品の前に「━━ 部品の名前（使う条件） ━━」の 1 行を置く。本文の見出し（`## Step 1: …`）と
 * 区別できるよう、Markdown に出てこない罫線の文字で挟む。部品と部品の間は空行 1 つ。編集欄の部品は
 * 本文を別の欄に出すので、送る順の位置が分かるよう見出しの行だけを置く。部品が 1 つの段と、読み取り専用の部品が無い段はまとめない（null）。
 */
export function combinedReadonlyPrompt(
  parts: readonly AnswerPromptPartLike[],
  heading: (partId: string) => string
): string | null {
  if (parts.length < 2 || parts.every((part) => part.prompt_key)) return null;
  return parts
    .map((part) => {
      const line = `${PART_RULE} ${heading(part.id)} ${PART_RULE}`;
      return part.prompt_key ? line : `${line}\n${part.content.trim()}`;
    })
    .join("\n\n");
}
