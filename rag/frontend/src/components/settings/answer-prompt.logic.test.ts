import { describe, expect, it } from "vitest";

import { answerPromptError, combinedReadonlyPrompt, groupStagesByPhase, isRetrievalPromptStage } from "./answer-prompt.logic";

// #1010: 編集できるプロンプトは backend の validate_prompt と同じ規則で、送る前に欄の下へ出す。
describe("編集できるプロンプトの欄の検証", () => {
  const placeholders = ["question", "answer_context"];

  it("必須の placeholder がすべてあればエラーにしない", () => {
    expect(answerPromptError("独自 {{question}} {{answer_context}}", "テンプレート", placeholders)).toBeNull();
  });

  it("空・空白だけは入力を求める", () => {
    expect(answerPromptError("  \n", "テンプレート", placeholders)).toBe("テンプレートを入力してください。");
  });

  it("欠けた placeholder を backend と同じ書き方で示す", () => {
    expect(answerPromptError("質問だけ {{question}}", "テンプレート", placeholders)).toBe(
      "必須の placeholder がありません: {{answer_context}}"
    );
    expect(answerPromptError("何もない", "テンプレート", placeholders)).toBe(
      "必須の placeholder がありません: {{question}}、{{answer_context}}"
    );
  });
});

// #2054: 各段は処理の順のまま、区分ごとに見出しを付けてまとめる。
describe("各段のプロンプトの区分ごとのまとめ", () => {
  it("続く同じ区分を 1 つにまとめ、順を変えない", () => {
    const stages = [
      { id: "a", phase: "ingestion" },
      { id: "b", phase: "ingestion" },
      { id: "c", phase: "question" },
      { id: "d", phase: "generation" },
    ];
    expect(groupStagesByPhase(stages)).toEqual([
      { phase: "ingestion", stages: [stages[0], stages[1]] },
      { phase: "question", stages: [stages[2]] },
      { phase: "generation", stages: [stages[3]] },
    ]);
  });

  it("飛び飛びの区分は並べ替えずに別のまとまりにする", () => {
    const stages = [
      { id: "a", phase: "audit" },
      { id: "b", phase: "evaluation" },
      { id: "c", phase: "audit" },
    ];
    expect(groupStagesByPhase(stages).map((group) => group.phase)).toEqual(["audit", "evaluation", "audit"]);
  });

  it("空なら空", () => {
    expect(groupStagesByPhase([])).toEqual([]);
  });
});


describe("プロンプトの表示先", () => {
  it("条件認識だけを回答プロンプトに置き、他の質問解釈は検索方法に残す", () => {
    expect(isRetrievalPromptStage({ id: "support_guide_conditions", phase: "question" })).toBe(false);
    for (const id of ["history_rewrite", "routing", "expansion"]) {
      expect(isRetrievalPromptStage({ id, phase: "question" })).toBe(true);
    }
    expect(isRetrievalPromptStage({ id: "audit", phase: "audit" })).toBe(false);
    expect(isRetrievalPromptStage({ id: "retrieval", phase: "retrieval" })).toBe(true);
  });
});


it("単一括弧の入力テンプレートの差し込み口も保存前に検査する", () => {
  expect(answerPromptError("## Step 1: {question}", "指示", [], ["{question}", "{context}"]))
    .toBe("必須の placeholder がありません: {context}");
  expect(answerPromptError("## Step 1: {question} {context}", "指示", [], ["{question}", "{context}"]))
    .toBeNull();
});

// #6273: 部品が 2 つ以上の段は、読み取り専用の部品を送る順に見出しつきで 1 つの欄にまとめる。
describe("読み取り専用の部品のまとめ", () => {
  const heading = (id: string) => `部品 ${id}（条件 ${id}）`;

  it("送る順に並べ、各部品の前に本文の見出しと違う形の見出しを置き、編集欄の部品は見出しだけにする", () => {
    const parts = [
      { id: "system", content: "## Step 1: 合成の system\n", prompt_key: null },
      { id: "role", content: "## Step 1: 合成の役割", prompt_key: "generation.role" },
      { id: "fixed", content: "## Step 2: 合成の固定" },
    ];
    expect(combinedReadonlyPrompt(parts, heading)).toBe(
      "━━ 部品 system（条件 system） ━━\n## Step 1: 合成の system\n\n" +
        "━━ 部品 role（条件 role） ━━\n\n" +
        "━━ 部品 fixed（条件 fixed） ━━\n## Step 2: 合成の固定"
    );
  });

  it("部品が 1 つの段と、読み取り専用の部品が無い段はまとめない", () => {
    expect(combinedReadonlyPrompt([{ id: "system", content: "## Step 1: 合成" }], heading)).toBeNull();
    expect(
      combinedReadonlyPrompt(
        [
          { id: "template", content: "合成", prompt_key: "image_retrieval" },
          { id: "rules", content: "合成", prompt_key: "picture_description.rules" },
        ],
        heading
      )
    ).toBeNull();
  });
});
