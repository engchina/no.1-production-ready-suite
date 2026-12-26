import { describe, expect, it } from "vitest";

import type { SupportGuideContent } from "./api";
import {
  caseQuestions,
  emptyGuideForm,
  fieldId,
  guideContentFromForm,
  guideFormErrors,
  guideFormFromContent,
  guideFormSnapshot,
  moveItem,
  newQuestion,
  newStep,
  parseLocation,
  referenceLocation,
  removeOption,
  removeQuestion,
  withoutBlankRows,
} from "./support-guide-form";

const CONTENT: SupportGuideContent = {
  schema_version: 3,
  title: "備品の申請",
  when_to_use: "備品を申請する方法を知りたいとき",
  questions: [
    { id: "q1", question: "新規ですか、変更ですか？", options: [{ id: "o1", label: "新規" }, { id: "o2", label: "変更" }] },
  ],
  steps: [
    {
      id: "s1",
      instruction: "申請書を作る",
      references: [
        { document_id: "d1", title: "手引き.pdf", page_ranges: [{ page_start: 3, page_end: 5 }, { page_start: 8, page_end: 8 }], sheet_ranges: [] },
        { document_id: "d2", title: "一覧.xlsx", page_ranges: [], sheet_ranges: [{ sheet_name: "品目, 単価", row_start: 2, row_end: 10 }, { sheet_name: "備考", row_start: null, row_end: null }] },
      ],
      cases: [{ question_id: "q1", option_id: "o1" }],
    },
  ],
  handoff: "",
};

describe("業務ガイドのフォーム", () => {
  it("内容 → フォーム → 内容で変わらない（記号を含むシート名も）", () => {
    const form = guideFormFromContent(CONTENT);
    expect(form.steps[0].references.map((row) => row.location)).toEqual(["3-5, 8", "'品目, 単価'!2-10, 備考"]);
    expect(guideContentFromForm(form)).toEqual(CONTENT);
  });

  it("空の行は保存に入れず、変更にも数えない", () => {
    const form = emptyGuideForm();
    const added = { ...form, questions: [newQuestion([])], steps: [...form.steps, newStep(form.steps)] };
    expect(guideFormSnapshot(added)).toBe(guideFormSnapshot(form));
    expect(guideFormErrors({ ...added, title: "A" }, { publish: false })).toEqual({});
  });

  it("公開には、どんなときに使うかと手順が要る", () => {
    const form = { ...emptyGuideForm(), title: "A" };
    expect(Object.keys(guideFormErrors(form, { publish: true }))).toEqual([
      fieldId("when"),
      fieldId("step", form.steps[0].key),
    ]);
  });

  it("選択肢は 2 つ以上で、重複を許さない", () => {
    const question = newQuestion([]);
    question.question = "どちらですか？";
    question.options[0].label = "新規";
    const form = { ...emptyGuideForm(), title: "A", questions: [question] };
    expect(Object.keys(guideFormErrors(form, { publish: false }))).toEqual([fieldId("option", question.options[1].key)]);
    question.options[1].label = "新規";
    expect(guideFormErrors(form, { publish: false })).toHaveProperty(fieldId("option", question.options[1].key));
  });

  it("確認・選択肢を消すと、それを使う「この場合だけ」も消える", () => {
    const form = guideFormFromContent(CONTENT);
    expect(removeOption(form, "q1", "o2").steps[0].cases).toHaveLength(1);
    expect(removeOption(form, "q1", "o1").steps[0].cases).toEqual([]);
    expect(removeQuestion(form, "q1").steps[0].cases).toEqual([]);
    expect(caseQuestions(removeQuestion(form, "q1"))).toEqual([]);
  });

  it("保存で除く空の確認は、「この場合だけ」と一緒に外す", () => {
    const form = guideFormFromContent(CONTENT);
    form.questions[0].question = "";
    form.questions[0].options.forEach((option) => (option.label = ""));
    const tidy = withoutBlankRows({ ...form, steps: [...form.steps, newStep(form.steps)] });
    expect(tidy.questions).toEqual([]);
    expect(tidy.steps).toHaveLength(form.steps.length);
    expect(tidy.steps[0].cases).toEqual([]);
    expect(withoutBlankRows(emptyGuideForm()).steps).toHaveLength(1);
  });
});

describe("資料の位置", () => {
  const pdf = (location: string) => parseLocation({ title: "a.pdf", location })?.page_ranges;
  const excel = (location: string) => parseLocation({ title: "a.XLSX", location })?.sheet_ranges;

  it("頁は全角・列挙・範囲を読み、読めなければ undefined", () => {
    expect(pdf("")).toEqual([]);
    expect(pdf("３〜５、8")).toEqual([{ page_start: 3, page_end: 5 }, { page_start: 8, page_end: 8 }]);
    for (const text of ["5-3", "0", "三頁", "A!2"]) expect(pdf(text)).toBeUndefined();
  });

  it("シートは行の範囲か全体を読み、行の番号だけの書き方は名前として扱う", () => {
    expect(excel("")).toEqual([]);
    expect(excel("品目！2-10、備考")).toEqual([
      { sheet_name: "品目", row_start: 2, row_end: 10 },
      { sheet_name: "備考", row_start: null, row_end: null },
    ]);
    expect(excel("品目!B2")).toBeUndefined();
    expect(excel("品目!10-2")).toBeUndefined();
    const quoted = { page_ranges: [], sheet_ranges: [{ sheet_name: "It's!", row_start: 1, row_end: 1 }] };
    expect(excel(referenceLocation(quoted))).toEqual(quoted.sheet_ranges);
  });
});

it("moveItem は端を越えない", () => {
  expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
  expect(moveItem([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
});
