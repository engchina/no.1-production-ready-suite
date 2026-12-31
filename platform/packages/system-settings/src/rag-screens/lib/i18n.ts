import { FILE_REVIEW_JA, TRACE_DETAILS_JA } from "@production-ready/ui";

import { answerJa } from "./i18n/answer";
import { categoryFilterJa } from "./i18n/categoryFilter";
import { commonJa } from "./i18n/common";
import { documentCategoriesJa } from "./i18n/documentCategories";
import { documentsJa } from "./i18n/documents";
import { evaluationJa } from "./i18n/evaluation";
import { failureJa } from "./i18n/failure";
import { feedbackJa } from "./i18n/feedback";
import { fileListJa } from "./i18n/fileList";
import { fileScopeJa } from "./i18n/fileScope";
import { flowJa } from "./i18n/flow";
import { graphJa } from "./i18n/graph";
import { historyJa } from "./i18n/history";
import { navJa } from "./i18n/nav";
import { personalDocumentsJa } from "./i18n/personalDocuments";
import { searchJa } from "./i18n/search";
import { searchAnswerProfilesJa } from "./i18n/searchAnswerProfiles";
import { settingsJa } from "./i18n/settings";
import { sourceProfileJa } from "./i18n/sourceProfile";
import { uploadJa } from "./i18n/upload";
import { wikiJa } from "./i18n/wiki";

/**
 * 「AI 活用」の RAG の 4 画面の文言（#7518）。RAG の辞書（`rag/frontend/src/lib/i18n.ts`）はこれを展開して使う。
 * module の名前とキーの置き場所の規則は RAG の辞書と同じで、RAG の `i18n.test.ts` が確かめる。
 */
export const ragScreensJa = {
  ...FILE_REVIEW_JA,
  ...TRACE_DETAILS_JA,
  ...answerJa,
  ...categoryFilterJa,
  ...commonJa,
  ...documentCategoriesJa,
  ...documentsJa,
  ...evaluationJa,
  ...failureJa,
  ...feedbackJa,
  ...fileListJa,
  ...fileScopeJa,
  ...flowJa,
  ...graphJa,
  ...historyJa,
  ...navJa,
  ...personalDocumentsJa,
  ...searchJa,
  ...searchAnswerProfilesJa,
  ...settingsJa,
  ...sourceProfileJa,
  ...uploadJa,
  ...wikiJa,
} as const;

export type I18nKey = keyof typeof ragScreensJa;

/** 文言を取得する。`{name}` 形式のプレースホルダを params で置換する。 */
export function t(key: I18nKey, params?: Record<string, string | number>): string {
  const template = ragScreensJa[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => (name in params ? String(params[name]) : `{${name}}`));
}
