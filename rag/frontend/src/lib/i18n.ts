import { TRACE_DETAILS_JA, FILE_REVIEW_JA } from "@production-ready/ui";
import { commonJa } from "./i18n/common";
import { answerJa } from "./i18n/answer";
import { chatJa } from "./i18n/chat";
import { documentCategoriesJa } from "./i18n/documentCategories";
import { documentsJa } from "./i18n/documents";
import { evaluationJa } from "./i18n/evaluation";
import { failureJa } from "./i18n/failure";
import { feedbackJa } from "./i18n/feedback";
import { fileListJa } from "./i18n/fileList";
import { categoryFilterJa } from "./i18n/categoryFilter";
import { fileScopeJa } from "./i18n/fileScope";
import { flowJa } from "./i18n/flow";
import { graphJa } from "./i18n/graph";
import { historyJa } from "./i18n/history";
import { knowledgeBasesJa } from "./i18n/knowledgeBases";
import { navJa } from "./i18n/nav";
import { personalDocumentsJa } from "./i18n/personalDocuments";
import { searchJa } from "./i18n/search";
import { searchAnswerProfilesJa } from "./i18n/searchAnswerProfiles";
import { sectionRulesJa } from "./i18n/sectionRules";
import { sectionsJa } from "./i18n/sections";
import { settingsJa } from "./i18n/settings";
import { settingsAnswerPromptsJa } from "./i18n/settingsAnswerPrompts";
import { settingsLanguageJa } from "./i18n/settingsLanguage";
import { sourceProfileJa } from "./i18n/sourceProfile";
import { supportGuidesJa } from "./i18n/supportGuides";
import { uploadJa } from "./i18n/upload";
import { wikiJa } from "./i18n/wiki";

/**
 * 日本語文言。文言はハードコードせずここを経由する。
 *
 * 定義は `i18n/` の下の module に名前空間ごとに分けてある（#6140）。新しいキーは、キーの先頭から 1 語以上を
 * camelCase でつないだ名前の module のうち、最も長く一致するものに足す（`settings.language.x` →
 * `i18n/settingsLanguage.ts`。無ければ `i18n/settings.ts`）。どれにも一致しなければ `i18n/common.ts`。
 * module が 800 行を超えたら、次の語の名前空間を別の module に出し、ここに展開を足す。
 * 同じキーを 2 つの module に書かない（後の展開が黙って勝つ。置き場所と重複は `i18n.test.ts` が確かめる）。
 */
export const ja = {
  ...FILE_REVIEW_JA,
  ...TRACE_DETAILS_JA,
  ...commonJa,
  ...answerJa,
  ...chatJa,
  ...documentCategoriesJa,
  ...documentsJa,
  ...evaluationJa,
  ...failureJa,
  ...feedbackJa,
  ...fileListJa,
  ...categoryFilterJa,
  ...fileScopeJa,
  ...flowJa,
  ...graphJa,
  ...historyJa,
  ...knowledgeBasesJa,
  ...navJa,
  ...personalDocumentsJa,
  ...searchJa,
  ...searchAnswerProfilesJa,
  ...sectionRulesJa,
  ...sectionsJa,
  ...settingsJa,
  ...settingsAnswerPromptsJa,
  ...settingsLanguageJa,
  ...sourceProfileJa,
  ...supportGuidesJa,
  ...uploadJa,
  ...wikiJa,
} as const;

export type I18nKey = keyof typeof ja;

/** 文言を取得する。`{name}` 形式のプレースホルダを params で置換する。 */
export function t(key: I18nKey, params?: Record<string, string | number>): string {
  const template = ja[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    name in params ? String(params[name]) : `{${name}}`
  );
}
