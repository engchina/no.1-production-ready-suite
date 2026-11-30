/** 製品の画面で同じ回答・資料を確かめる合成データ。 */
import type { FileReviewState } from "../src/components/feedback/file-review-model";

export const reviewQuestion = "操作 A の順序と確認方法を教えてください。";
export const firstAnswer = "操作 A は設定画面から開始します。確認方法は資料から特定できませんでした。";
export const nextAnswer = "操作 A は設定画面から開始し、保存後に確認画面で結果を確認します。";
function hit(id: string, file: string, n: number, p: number, text: string, cited = false) {
  return {
    document_id: id,
    chunk_id: id + ":" + n,
    file_name: file,
    score: 0.8,
    rerank_score: 0.85,
    text,
    excerpt: text,
    cited,
    used_in_answer: cited,
    metadata: { page_number: p, evidence_model_used: cited, evidence_retrieval_rank: n },
    locator: { page_start: p, source_line_start: n },
    section_title: "操作 A",
  };
}
export const originalHits = [
  hit("doc-a", "操作ガイド A.pdf", 2, 2, "設定画面から操作 A を開始します。", true),
  hit("doc-a", "操作ガイド A.pdf", 1, 2, "設定画面を開きます。"),
  hit("doc-a", "操作ガイド A.pdf", 3, 5, "保存した画面に戻ります。"),
  hit("doc-b", "一覧 B.txt", 1, 1, "画面 B の項目を一覧表示します。"),
];

/**
 * 選べる数の上限を確かめる合成の状態（#5981）。`count` 件の資料を根拠に持つ回答の、資料を選ぶ面の状態。
 */
export const limitFileNames = (count: number) =>
  Array.from({ length: count }, (_, index) => "合成資料 " + String(index + 1).padStart(2, "0") + ".pdf");
export function limitSnapshot(count: number, options: { limit?: number | null; excluded?: Record<string, string> } = {}) {
  const citations = limitFileNames(count).map((name, index) =>
    hit("doc-" + (index + 1), name, 1, index + 1, "合成資料 " + (index + 1) + " の手順の説明です。", index === 0),
  );
  const state: FileReviewState = {
    citations,
    excluded: options.excluded ?? {},
    selection_limit: options.limit === undefined ? 5 : options.limit,
  };
  return { state, citations };
}
