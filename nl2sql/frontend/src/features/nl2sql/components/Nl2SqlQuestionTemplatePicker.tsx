import { QuestionTemplatePicker, type QuestionTemplatePickerProps } from "@production-ready/system-settings";

import { questionTemplatesApi } from "@/features/security/api";
import { t } from "@/lib/i18n";

import { QUESTION_TEMPLATES } from "../questionTemplates";

const BUILT_INS = QUESTION_TEMPLATES.map(({ labelKey, body }) => ({ id: labelKey, name: t(labelKey), body }));

/** 質問テンプレートの選択（#7273）。NL2SQL の穴埋めのテンプレートを「組み込み」として足す。 */
export function Nl2SqlQuestionTemplatePicker(
  props: Pick<QuestionTemplatePickerProps, "value" | "onInsert" | "textareaRef" | "disabled">,
) {
  return <QuestionTemplatePicker api={questionTemplatesApi} product="nl2sql" builtIns={BUILT_INS} {...props} />;
}
