import { describe, expect, it } from "vitest";

import {
  answerAttachedImages,
  answerCitationMissing,
  answerFromApprovedFaq,
  answerModelHeading,
  answerOtherResponseModels,
  responseModelsText,
  unreadSectionLinks,
  confidenceVariant,
  outcomeBadge,
  parseAnswerDiagnostics,
  parseRunStepDetails,
} from "./answer-diagnostics";

describe("parseAnswerDiagnostics", () => {
  describe("縮退した工程（degraded_steps）", () => {
    const steps = (value: unknown) => parseAnswerDiagnostics({ degraded_steps: value })?.degradedSteps;

    it("工程の種類を利用者向けの名前にし、同じ工程は 1 行にまとめる", () => {
      expect(
        steps([
          { kind: "query_embedding", count: 1, exc_type: "SyntheticError" },
          { kind: "rerank", count: 2, exc_type: "SyntheticError" },
          { kind: "rerank", count: 1, exc_type: "TimeoutError" },
        ]),
      ).toEqual(["質問のベクトル化", "根拠の並べ替え"]);
    });

    it("未知の種類は汎用の名前にまとめ、識別子と例外の型の名前を出さない", () => {
      const labels = steps([
        { kind: "future_step_a", count: 1, exc_type: "SyntheticError" },
        { kind: "future_step_b", count: 1, exc_type: "SyntheticError" },
        { kind: "constructor", count: 1, exc_type: "SyntheticError" },
      ]);
      expect(labels).toEqual(["その他の補助の処理"]);
      expect(JSON.stringify(labels)).not.toMatch(/future_step|constructor|SyntheticError/);
    });

    it("記録が無い・壊れているときは空にする", () => {
      expect(parseAnswerDiagnostics({})?.degradedSteps).toEqual([]);
      expect(steps([])).toEqual([]);
      expect(steps("query_embedding")).toEqual([]);
      expect(steps([null, "rerank", 1, {}, { kind: "" }, { kind: 1 }])).toEqual([]);
    });
  });

  it("回答フローの診断を表示用に正規化する", () => {
    const parsed = parseAnswerDiagnostics({
      confidence: "high",
      needs_human_review: false,
      insufficient_reason: "",
      reasoning_summary: "引用照合済みの説明 2 件。",
      external_data_required: true,
      external_data_items: ["対象の受注の登録状態", ""],
      question_type: ["操作方法"],
      rewritten_question: "受注入力画面での受注の登録方法は？",
      generated_queries: ["受注 登録"],
      models: {
        llm: { model_id: "model-a", label: "Model A" },
        attached_images: 2,
        embedding: "cohere.embed-v4.0",
        rerank: "",
      },
      execution_steps: [
        {
          name: "質問の理解",
          status: "complete",
          elapsed_seconds: 0.2,
          llm_calls: 1,
        },
      ],
      evidence_tree: [
        {
          parent_id: "doc-1:p1",
          source: "manual.pdf",
          page: 1,
          children: [
            {
              chunk_id: "doc-1:c1",
              role: "retrieved_anchor",
              is_model_used: true,
              answer_use: "reference",
              page: 1,
            },
          ],
        },
      ],
    });
    expect(parsed?.rewrittenQuestion).toBe("受注入力画面での受注の登録方法は？");
    expect(parsed?.reasoningSummary).toBe("引用照合済みの説明 2 件。");
    expect(parsed?.externalDataRequired).toBe(true);
    expect(parsed?.externalDataItems).toEqual(["対象の受注の登録状態"]);
    expect(parsed?.questionType).toEqual(["操作方法"]);
    expect(parsed?.models).toEqual({
      llm: { modelId: "model-a", label: "Model A", responseModelIds: null, unreportedResponseModelCalls: 0 },
      attachedImages: 2,
      embedding: "cohere.embed-v4.0",
      rerank: "",
    });
    expect(parsed?.steps[0]).toEqual({
      name: "質問の理解",
      status: "complete",
      elapsedSeconds: 0.2,
      llmCalls: 1,
    });
    expect(parsed?.tree[0].children[0]).toEqual({
      chunkId: "doc-1:c1",
      role: "retrieved_anchor",
      modelUsed: true,
      // 回答での使われ方（#2040）。
      answerUse: "reference",
      page: 1,
    });
  });

  // #737
  it("登録済み Q&A から回答したときは、FAQ の原文を出典として読む", () => {
    expect(
      parseAnswerDiagnostics({
        answer_source: "approved_faq",
        approved_faq_question: "出張の日当はいくらですか？",
        approved_faq_answer: "一般は 1 泊 2,000 円です。",
      })?.approvedFaq,
    ).toEqual({ question: "出張の日当はいくらですか？", answer: "一般は 1 泊 2,000 円です。" });
    // 変更前に保存した回答は本文を持たない。
    expect(
      parseAnswerDiagnostics({ answer_source: "approved_faq", approved_faq_question: "Q" })?.approvedFaq,
    ).toEqual({ question: "Q", answer: "" });
  });

  // #5107
  it("登録済み Q&A の回答かは、配信の診断か保存した会話のメッセージから読む", () => {
    expect(answerFromApprovedFaq({ answer_source: "approved_faq", approved_faq_question: "Q" }, null)).toBe(true);
    expect(answerFromApprovedFaq(null, { approved_faq_answer: true })).toBe(true);
    // いつもの回答・壊れた値は Q&A の回答ではない。
    expect(answerFromApprovedFaq({ answer_source: "grounded" }, null)).toBe(false);
    expect(answerFromApprovedFaq(null, { approved_faq_answer: "true" })).toBe(false);
    expect(answerFromApprovedFaq(null, null)).toBe(false);
  });

  // #5391
  it("本文に引用を対応付けられなかった回答かは、配信の診断か保存した会話のメッセージから読む", () => {
    expect(answerCitationMissing({ citation_missing: true }, null)).toBe(true);
    expect(answerCitationMissing(null, { answer_citation_missing: true })).toBe(true);
    // 印の無い回答・壊れた値は該当しない。
    expect(answerCitationMissing({ outcome: "answered" }, null)).toBe(false);
    expect(answerCitationMissing({ citation_missing: "true" }, { answer_citation_missing: 1 })).toBe(false);
    expect(answerCitationMissing(null, null)).toBe(false);
  });

  it("回答フローの診断が無ければ null、信頼度を variant に写す", () => {
    expect(parseAnswerDiagnostics(null)).toBeNull();
    // モデルを持たない古い回答の記録でも壊れない。
    expect(parseAnswerDiagnostics({})?.models).toEqual({ llm: null, attachedImages: 0, embedding: "", rerank: "" });
    expect(parseAnswerDiagnostics({})?.approvedFaq).toBeNull();
    expect(confidenceVariant("high")).toBe("success");
    expect(confidenceVariant("low")).toBe("danger");
    expect(confidenceVariant("")).toBe("neutral");
  });
});

describe("回答の対応と業務ガイド（issue 1252）", () => {
  it("回答の対応と業務ガイドを読み、未知の値・欠けた値は null にする", () => {
    const parsed = parseAnswerDiagnostics({
      outcome: "needs_clarification",
      guide: { guide_id: "g1", title: "権限の付与", revision: 2 },
    });
    expect(parsed?.outcome).toBe("needs_clarification");
    // 条件を持たない古い記録（#1238）も、名前と版だけで読む。
    expect(parsed?.guide).toEqual({
      guideId: "g1",
      title: "権限の付与",
      revision: 2,
      known: [],
      unresolved: [],
      applicability: [],
    });
    expect(parsed?.guideLoadFailed).toBe(false);
    expect(parseAnswerDiagnostics({ outcome: "other", guide: { title: "x" } })).toMatchObject({
      outcome: null,
      guide: null,
    });
    expect(parseAnswerDiagnostics({})).toMatchObject({ outcome: null, guide: null });
  });

  it("業務ガイドの条件の状態（分かっている・分からない・候補が複数）と適用範囲を読む（issue 1287）", () => {
    const parsed = parseAnswerDiagnostics({
      outcome: "conditional",
      guide: {
        guide_id: "g1",
        revision: 3,
        title: "権限の付与",
        decision: "branch",
        known_conditions: [
          { id: "role", label: "ロール", value: "管理者", source: "question", state: "known" },
          { id: "tenant", label: "テナント", value: "本社", source: "user", state: "known" },
          { id: "kind", label: "項目の種類", value: "選択", source: "document", state: "known" },
          { id: "", label: "", value: "x" },
        ],
        unknown_conditions: [
          { id: "plan", label: "契約プラン", handling: "branch", state: "unknown", candidates: [] },
          {
            id: "version",
            label: "製品の版",
            handling: "ask",
            state: "conflicting",
            candidates: ["v1", "v2"],
          },
          // 古い記録（#1238）は state を持たない。候補が 1 つだけの矛盾も「分からない」に寄せる。
          { id: "region", label: "地域" },
          { id: "os", label: "OS", handling: "other", state: "conflicting", candidates: ["Linux"] },
        ],
        applicability: { business_domains: "matched", versions: "unverified", other: "matched" },
      },
    });
    expect(parsed?.guide).toEqual({
      guideId: "g1",
      title: "権限の付与",
      revision: 3,
      known: [
        { id: "role", label: "ロール", value: "管理者", source: "question" },
        { id: "tenant", label: "テナント", value: "本社", source: "user" },
        { id: "kind", label: "項目の種類", value: "選択", source: "document" },
      ],
      unresolved: [
        { id: "plan", label: "契約プラン", state: "unknown", candidates: [], handling: "branch" },
        { id: "version", label: "製品の版", state: "conflicting", candidates: ["v1", "v2"], handling: "ask" },
        { id: "region", label: "地域", state: "unknown", candidates: [], handling: null },
        { id: "os", label: "OS", state: "unknown", candidates: [], handling: null },
      ],
      applicability: [
        { key: "business_domains", state: "matched" },
        { key: "versions", state: "unverified" },
      ],
    });
  });

  it("公開の業務ガイドを読み込めなかった記録を読む（issue 1287）", () => {
    expect(parseAnswerDiagnostics({ guide_load_failed: true })).toMatchObject({
      guide: null,
      guideLoadFailed: true,
    });
    expect(parseAnswerDiagnostics({ guide_load_failed: "true" })?.guideLoadFailed).toBe(false);
  });

  it("「答えた」以外の対応だけをバッジにする", () => {
    expect(outcomeBadge("answered")).toBeNull();
    expect(outcomeBadge(null)).toBeNull();
    expect(outcomeBadge("insufficient_evidence")).toEqual({
      variant: "danger",
      key: "search.answerDetails.outcome.insufficient_evidence",
    });
    expect(outcomeBadge("needs_clarification")?.variant).toBe("info");
    expect(outcomeBadge("conditional")?.variant).toBe("warning");
  });
});


describe("unreadSectionLinks", () => {
  it("回答に未反映の関連章節の行と、その章節の文書・頁を読む", () => {
    const line = "「a.pdf」の「第2章」（p.3〜5）は、読み込み量の上限に達したため未反映です。";
    expect(
      unreadSectionLinks({
        section_expansion: {
          unread: [
            { document_id: "doc-1", section_id: "s2", label: "「a.pdf」の「第2章」（p.3〜5）", page: 3, line },
            // 本文の行か文書の分からない記録は使わない。
            { document_id: "doc-1", section_id: "s3", label: "x" },
            { section_id: "s4", line: "行" },
          ],
        },
      })
    ).toEqual([{ line, label: "「a.pdf」の「第2章」（p.3〜5）", documentId: "doc-1", page: 3 }]);
    expect(unreadSectionLinks(null)).toEqual([]);
  });
});

// 処理の経過の段の詳細（#2341）。
describe("parseRunStepDetails", () => {
  it("見出しと値・行・省略の印を読み、値の無い見出しと空の行は捨てる", () => {
    expect(
      parseRunStepDetails({
        fields: [
          { label: "検索の候補", value: "4 件" },
          { label: "空", value: "" },
          { label: "ID", value: "id-1", mono: true },
          "壊れた値",
        ],
        lines: ["1. 文書 A", "", 3],
        truncated: true,
      })
    ).toEqual({
      fields: [
        { label: "検索の候補", value: "4 件" },
        { label: "ID", value: "id-1", mono: true },
      ],
      lines: ["1. 文書 A"],
      truncated: true,
    });
  });

  it("旧い記録の行の配列は行として読み、中身が無ければ undefined", () => {
    expect(parseRunStepDetails(["検索文: 2 本", ""])).toEqual({ lines: ["検索文: 2 本"] });
    expect(parseRunStepDetails([])).toBeUndefined();
    expect(parseRunStepDetails({ fields: [], lines: [], truncated: true })).toBeUndefined();
    expect(parseRunStepDetails(null)).toBeUndefined();
    expect(parseRunStepDetails("行")).toBeUndefined();
  });

  it("回答の記録の工程の詳細を読む", () => {
    const diagnostics = parseAnswerDiagnostics({
      execution_steps: [
        { name: "文書検索", status: "complete", details: { fields: [{ label: "結果", value: "根拠 2 件" }] } },
        { name: "質問の理解", status: "complete" },
      ],
    });
    expect(diagnostics?.steps.map((step) => step.details)).toEqual([
      { fields: [{ label: "結果", value: "根拠 2 件" }] },
      undefined,
    ]);
  });
});

// #3444
describe("answerAttachedImages", () => {
  it("作成した直後は配信の診断、保存した回答は会話のメッセージから、回答モデルへ添付した画像の件数を読む", () => {
    expect(answerAttachedImages({ models: { llm: { model_id: "m1" }, attached_images: 2 } }, null)).toBe(2);
    expect(answerAttachedImages(null, { answer_attached_images: 3 })).toBe(3);
  });

  it("画像を添付しなかった回答・記録の無い回答・形の違う値は 0", () => {
    expect(answerAttachedImages({ models: { llm: { model_id: "m1" }, attached_images: 0 } }, null)).toBe(0);
    expect(answerAttachedImages(null, { answer_attached_images: 0 })).toBe(0);
    expect(answerAttachedImages(null, { answer_attached_images: "2" })).toBe(0);
    expect(answerAttachedImages(null, { answer_attached_images: -1 })).toBe(0);
    expect(answerAttachedImages(null, null)).toBe(0);
    expect(answerAttachedImages(undefined, { content: "回答" })).toBe(0);
  });
});

describe("応答のモデル（issue 5699）", () => {
  const llm = (extra: Record<string, unknown>) => parseAnswerDiagnostics({ models: { llm: { model_id: "model-a", label: "A", ...extra } } })?.models.llm;

  it("要求したモデルと違う応答のモデルを見出しに添え、同じなら添えない", () => {
    const diagnostics = { models: { llm: { model_id: "model-a", response_model_ids: ["model-b"] } } };
    expect(answerOtherResponseModels(diagnostics, null)).toEqual(["model-b"]);
    expect(answerModelHeading("A", 0, ["model-b"])).toBe("回答モデル: A（応答のモデル: model-b）");
    expect(answerOtherResponseModels({ models: { llm: { model_id: "model-a", response_model_ids: ["model-a"] } } }, null)).toEqual([]);
    expect(answerModelHeading("A", 0, [])).toBe("回答モデル: A");
  });

  it("保存した回答は会話のメッセージから読む", () => {
    expect(answerOtherResponseModels(null, { answer_other_response_models: ["model-b"] })).toEqual(["model-b"]);
    expect(answerOtherResponseModels(null, { content: "回答" })).toEqual([]);
  });

  it("処理の詳細は、応答のモデル・応答に無い呼び出し・記録の無い旧い回答を書き分ける", () => {
    expect(responseModelsText(llm({ response_model_ids: ["model-b"] })!)).toBe("model-b");
    expect(responseModelsText(llm({ response_model_ids: ["model-b"], unreported_response_model_calls: 2 })!)).toBe(
      "model-b（ほか 2 回は応答に記載なし）"
    );
    expect(responseModelsText(llm({ response_model_ids: [], unreported_response_model_calls: 1 })!)).toBe("応答に記載なし");
    expect(responseModelsText(llm({})!)).toBe("記録なし");
  });
});

describe("retrievalCounts（検索の件数）", () => {
  const counts = { candidate_count: 12, found: 5, passed_to_model: 3 };

  it("絞り込む前・基準を通過・回答に使用の件数を読む", () => {
    expect(parseAnswerDiagnostics({ retrieval_counts: counts })?.retrievalCounts).toEqual({ candidates: 12, found: 5, used: 3 });
  });

  it("候補 0 件の記録も行として読む", () => {
    expect(parseAnswerDiagnostics({ retrieval_counts: { candidate_count: 0, found: 0, passed_to_model: 0 } })?.retrievalCounts).toEqual({ candidates: 0, found: 0, used: 0 });
  });

  it("項目が無い・数でない記録は null（行を出さない）", () => {
    expect(parseAnswerDiagnostics({})?.retrievalCounts).toBeNull();
    expect(parseAnswerDiagnostics({ retrieval_counts: { found: 5, passed_to_model: 3 } })?.retrievalCounts).toBeNull();
    expect(parseAnswerDiagnostics({ retrieval_counts: { ...counts, found: "5" } })?.retrievalCounts).toBeNull();
  });
});
