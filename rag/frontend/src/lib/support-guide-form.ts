import type {
  DocumentSummary,
  SupportGuideContent,
  SupportGuidePageRange,
  SupportGuideReference,
  SupportGuideSheetRange,
  SupportGuideSummary,
} from "@/lib/api";
import { t } from "@/lib/i18n";

/**
 * 業務ガイドの編集画面の状態（#1237・#7229）。id は画面に出さず、足した行に自動で付ける
 * （手順の「この場合だけ」が確認の選択肢を id で指すので、名前を変えても選択は変わらない）。
 */

export const MAX_QUESTIONS = 5;
export const MAX_OPTIONS = 8;
export const MIN_OPTIONS = 2;
export const MAX_STEPS = 50;
export const MAX_STEP_REFERENCES = 10;
const MAX_RANGES = 10;
const MAX_PAGE = 100_000;
const MAX_SHEET_ROW = 1_048_576;

export type OptionForm = { key: string; id: string; label: string };
export type QuestionForm = { key: string; id: string; question: string; options: OptionForm[] };
/** location は頁（「3-5, 8」）か、表計算のシートと行（「シート名!2-10」）。空なら資料の全体。 */
export type ReferenceForm = { key: string; documentId: string; title: string; location: string };
export type CaseForm = { questionId: string; optionId: string };
export type StepForm = {
  key: string;
  id: string;
  instruction: string;
  references: ReferenceForm[];
  cases: CaseForm[];
};
export type GuideForm = {
  title: string;
  whenToUse: string;
  questions: QuestionForm[];
  steps: StepForm[];
  handoff: string;
};
/** 欄の DOM の id → 問題の文。 */
export type GuideFormErrors = Record<string, string>;

let rowSequence = 0;

/** 行の React の key（内容には入れない）。 */
function rowKey(): string {
  rowSequence += 1;
  return `r${rowSequence}`;
}

function nextId(prefix: string, rows: readonly { id: string }[]): string {
  const used = new Set(rows.map((row) => row.id));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}

export function newOption(options: readonly OptionForm[]): OptionForm {
  return { key: rowKey(), id: nextId("o", options), label: "" };
}

export function newQuestion(questions: readonly QuestionForm[]): QuestionForm {
  const first = newOption([]);
  return { key: rowKey(), id: nextId("q", questions), question: "", options: [first, newOption([first])] };
}

export function newStep(steps: readonly StepForm[]): StepForm {
  return { key: rowKey(), id: nextId("s", steps), instruction: "", references: [], cases: [] };
}

/** 選んだ文書から資料の行を作る（文書 ID と表示名は文書から入れる。#2749）。 */
export function referenceFromDocument(document: Pick<DocumentSummary, "id" | "file_name">): ReferenceForm {
  return { key: rowKey(), documentId: document.id, title: document.file_name, location: "" };
}

export function emptyGuideForm(): GuideForm {
  return { title: "", whenToUse: "", questions: [], steps: [newStep([])], handoff: "" };
}

export function guideFormFromContent(content: SupportGuideContent): GuideForm {
  return {
    title: content.title,
    whenToUse: content.when_to_use,
    questions: content.questions.map((question) => ({
      key: rowKey(),
      id: question.id,
      question: question.question,
      options: question.options.map((option) => ({ key: rowKey(), ...option })),
    })),
    steps: content.steps.map((step) => ({
      key: rowKey(),
      id: step.id,
      instruction: step.instruction,
      references: step.references.map((reference) => ({
        key: rowKey(),
        documentId: reference.document_id,
        title: reference.title,
        location: referenceLocation(reference),
      })),
      cases: step.cases.map((item) => ({ questionId: item.question_id, optionId: item.option_id })),
    })),
    handoff: content.handoff,
  };
}

/** 何も入れていない行か（保存では除く。空の行を足しただけで保存を止めない）。 */
const isBlankQuestion = (row: QuestionForm) =>
  !row.question.trim() && row.options.every((option) => !option.label.trim());
const isBlankStep = (row: StepForm) => !row.instruction.trim() && row.references.length === 0;

/** 保存で除く空の行を、画面からも外す（サーバーの「手順 N」を画面の番号と合わせる）。手順は 1 行残す。 */
export function withoutBlankRows(form: GuideForm): GuideForm {
  // 空の確認を使う「この場合だけ」も消す（残すと、同じ id で足した次の確認に付く）。
  const kept = form.questions.filter(isBlankQuestion).reduce((next, row) => removeQuestion(next, row.id), form);
  const steps = kept.steps.filter((row) => !isBlankStep(row));
  return { ...kept, steps: steps.length > 0 ? steps : kept.steps.slice(0, 1) };
}

/** 「この場合だけ」で選べる確認（質問と、名前のある選択肢）。 */
export function caseQuestions(form: GuideForm): QuestionForm[] {
  return form.questions
    .filter((row) => row.question.trim())
    .map((row) => ({ ...row, options: row.options.filter((option) => option.label.trim()) }))
    .filter((row) => row.options.length > 0);
}

export function guideContentFromForm(form: GuideForm): SupportGuideContent {
  const known = new Set(
    caseQuestions(form).flatMap((row) => row.options.map((option) => `${row.id}:${option.id}`)),
  );
  return {
    schema_version: 3,
    title: form.title.trim(),
    when_to_use: form.whenToUse.trim(),
    questions: form.questions
      .filter((row) => !isBlankQuestion(row))
      .map((row) => ({
        id: row.id,
        question: row.question.trim(),
        options: row.options
          .filter((option) => option.label.trim())
          .map((option) => ({ id: option.id, label: option.label.trim() })),
      })),
    steps: form.steps
      .filter((row) => !isBlankStep(row))
      .map((row) => ({
        id: row.id,
        instruction: row.instruction.trim(),
        references: row.references.map((reference) => ({
          document_id: reference.documentId,
          title: reference.title,
          page_ranges: [],
          sheet_ranges: [],
          ...parseLocation(reference),
        })),
        cases: row.cases
          .filter((item) => known.has(`${item.questionId}:${item.optionId}`))
          .map((item) => ({ question_id: item.questionId, option_id: item.optionId })),
      })),
    handoff: form.handoff.trim(),
  };
}

/** 未保存の変更の判定に使う（行の key と、空の行の違いは変更にしない）。 */
export function guideFormSnapshot(form: GuideForm): string {
  // 位置は読める形になる前の入力も変更として数える。
  const locations = form.steps.flatMap((step) => step.references.map((reference) => reference.location.trim()));
  return JSON.stringify([guideContentFromForm(form), locations]);
}

/** 欄の DOM の id（行の欄は index ではなく行の key で引く）。 */
export function fieldId(
  kind: "title" | "when" | "handoff" | "question" | "option" | "step" | "location",
  key?: string,
): string {
  return ["support-guide", kind, key].filter(Boolean).join("-");
}

/** 保存（publish なら公開）の前に画面で分かる問題。欄の順に並ぶ。 */
export function guideFormErrors(form: GuideForm, { publish }: { publish: boolean }): GuideFormErrors {
  const errors: GuideFormErrors = {};
  const need = (id: string, field: string) => {
    errors[id] = t("supportGuides.check.required", { field });
  };
  if (!form.title.trim()) need(fieldId("title"), t("supportGuides.field.title"));
  if (publish && !form.whenToUse.trim()) need(fieldId("when"), t("supportGuides.field.whenToUse"));
  for (const row of form.questions) {
    if (isBlankQuestion(row)) continue;
    if (!row.question.trim()) need(fieldId("question", row.key), t("supportGuides.field.question"));
    // 答えの照合と同じく、全角・大小・空白だけの違いは同じ選択肢とみなす。
    const labels = row.options.map((option) => option.label.normalize("NFKC").toLowerCase().replace(/\s+/g, ""));
    const filled = labels.filter(Boolean);
    if (filled.length < MIN_OPTIONS) {
      const target = row.options.find((option) => !option.label.trim()) ?? row.options[0];
      errors[fieldId("option", target.key)] = t("supportGuides.check.options", { count: MIN_OPTIONS });
    }
    row.options.forEach((option, index) => {
      if (labels[index] && labels.indexOf(labels[index]) < index) {
        errors[fieldId("option", option.key)] = t("supportGuides.check.duplicate");
      }
    });
  }
  for (const row of form.steps) {
    if (isBlankStep(row)) continue;
    if (!row.instruction.trim()) need(fieldId("step", row.key), t("supportGuides.field.instruction"));
    for (const reference of row.references) {
      if (parseLocation(reference) === null) {
        errors[fieldId("location", reference.key)] = t(
          isSpreadsheet(reference) ? "supportGuides.check.sheets" : "supportGuides.check.pages",
        );
      }
    }
  }
  if (publish && form.steps.every(isBlankStep) && form.steps[0]) {
    need(fieldId("step", form.steps[0].key), t("supportGuides.field.instruction"));
  }
  return errors;
}

export function removeQuestion(form: GuideForm, id: string): GuideForm {
  return {
    ...form,
    questions: form.questions.filter((row) => row.id !== id),
    steps: form.steps.map((step) => ({
      ...step,
      cases: step.cases.filter((item) => item.questionId !== id),
    })),
  };
}

export function removeOption(form: GuideForm, questionId: string, optionId: string): GuideForm {
  return {
    ...form,
    questions: form.questions.map((row) =>
      row.id === questionId ? { ...row, options: row.options.filter((option) => option.id !== optionId) } : row,
    ),
    steps: form.steps.map((step) => ({
      ...step,
      cases: step.cases.filter((item) => item.questionId !== questionId || item.optionId !== optionId),
    })),
  };
}

/** 一覧の index の行を delta（-1 / +1）だけ動かす。端を越えるときはそのまま。 */
export function moveItem<T>(items: readonly T[], index: number, delta: number): T[] {
  const target = index + delta;
  const next = [...items];
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return next;
}

// ---- 資料の位置 --------------------------------------------------------------------------

/** 表計算の資料か（頁ではなくシートと行で位置を書く。#2663）。 */
export function isSpreadsheet(reference: Pick<ReferenceForm, "title">): boolean {
  return /\.(xls[xmb]?|xlt[xm]|csv|tsv|ods)$/i.test(reference.title.trim());
}

function rangeText(start: number, end: number): string {
  return start === end ? `${start}` : `${start}-${end}`;
}

/** 資料の位置の文字（「3-5, 8」「シート名!2-10, シート名2」）。区切りと同じ記号を含むシート名は ' で囲む。 */
export function referenceLocation(
  reference: Pick<SupportGuideReference, "page_ranges" | "sheet_ranges">,
): string {
  const pages = reference.page_ranges.map((range) => rangeText(range.page_start, range.page_end));
  const sheets = reference.sheet_ranges.map((range) => {
    const name = /[,、!！'\n]/.test(range.sheet_name)
      ? `'${range.sheet_name.replaceAll("'", "''")}'`
      : range.sheet_name;
    return range.row_start == null
      ? name
      : `${name}!${rangeText(range.row_start, range.row_end ?? range.row_start)}`;
  });
  return [...pages, ...sheets].join(", ");
}

function readRange(text: string, max: number): [number, number] | null {
  const match = /^(\d+)(?:\s*[-~〜–]\s*(\d+))?$/.exec(text.normalize("NFKC").trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] === undefined ? start : Number(match[2]);
  return start < 1 || end < start || end > max ? null : [start, end];
}

function parsePages(text: string): SupportGuidePageRange[] | null {
  const ranges = text.split(/[,，、\s]+/).filter(Boolean).map((token) => readRange(token, MAX_PAGE));
  if (ranges.length > MAX_RANGES || ranges.includes(null)) return null;
  return (ranges as [number, number][]).map(([page_start, page_end]) => ({ page_start, page_end }));
}

/** 1 つのシートの書き方（' で囲んだ名前か、区切りを含まない名前。任意で「!行」）。 */
const SHEET = /\s*(?:'((?:[^']|'')+)'|([^,，、\n!！]+))\s*(?:[!！]([^,，、\n]*))?(?:[,，、\n]|$)/y;

function parseSheets(text: string): SupportGuideSheetRange[] | null {
  const ranges: SupportGuideSheetRange[] = [];
  const source = text.trim();
  SHEET.lastIndex = 0;
  while (SHEET.lastIndex < source.length) {
    const match = SHEET.exec(source);
    if (!match) return null;
    const sheet_name = (match[1]?.replaceAll("''", "'") ?? match[2]).trim();
    if (!sheet_name || sheet_name.length > 200) return null;
    if (match[3] === undefined) {
      ranges.push({ sheet_name, row_start: null, row_end: null });
      continue;
    }
    const rows = readRange(match[3], MAX_SHEET_ROW);
    if (!rows) return null;
    ranges.push({ sheet_name, row_start: rows[0], row_end: rows[1] });
  }
  return ranges.length > MAX_RANGES ? null : ranges;
}

/** 位置の文字を頁かシートの行の範囲にする（読めなければ null。空なら資料の全体）。 */
export function parseLocation(
  reference: Pick<ReferenceForm, "title" | "location">,
): Pick<SupportGuideReference, "page_ranges" | "sheet_ranges"> | null {
  if (isSpreadsheet(reference)) {
    const sheet_ranges = parseSheets(reference.location);
    return sheet_ranges && { page_ranges: [], sheet_ranges };
  }
  const page_ranges = parsePages(reference.location);
  return page_ranges && { page_ranges, sheet_ranges: [] };
}

// ---- 表示 --------------------------------------------------------------------------------

export type SupportGuideState = "published" | "unpublished" | "draftOnly" | "archived";

/** 一覧・見出しの状態（アーカイブ > 未公開 > 未公開の変更あり > 公開中）。 */
export function supportGuideState(
  summary: Pick<SupportGuideSummary, "status" | "published_revision" | "has_unpublished_changes">,
): SupportGuideState {
  if (summary.status === "archived") return "archived";
  if (summary.published_revision == null) return "draftOnly";
  return summary.has_unpublished_changes ? "unpublished" : "published";
}

export const SUPPORT_GUIDE_STATE_VARIANT = {
  published: "success",
  unpublished: "warning",
  draftOnly: "info",
  archived: "neutral",
} as const satisfies Record<SupportGuideState, string>;
