import { createContext, useContext } from "react";

import type { FileScopeBody } from "@/lib/api";

/**
 * 資料を選んで質問を送り直すための、画面（チャット・RAG 検索）の側の操作（#6053）。
 *
 * 評価の部品（`FeedbackControls`）は資料の選択だけを持ち、送り直しと外した資料の保存先は画面が持つ: チャットは会話
 * （会話の全体に効く）、RAG 検索は画面の状態（質問を打ち直して検索するまで効く）。
 */
export interface FileScopeActions {
  /** 外している資料（文書 ID → ファイル名）。 */
  excluded: Record<string, string>;
  /** 同じ質問を、検索の範囲を付けて送り直す。送れないときは理由を throw する。 */
  resend: (question: string, scope: FileScopeBody) => void;
  /** 外した資料を戻し、残りを返す。 */
  restore: (documentIds: string[]) => Promise<Record<string, string>>;
}

export const FileScopeContext = createContext<FileScopeActions | null>(null);

/** 画面が送り直しを持たない場所（他の利用者の会話など）では null。 */
export function useFileScope() {
  return useContext(FileScopeContext);
}

/** 一覧に出ている資料（文書 ID → ファイル名。出た順）。外している資料は除く。 */
export function shownDocuments(
  citations: readonly { document_id: string; file_name?: string | null }[],
  excluded: Record<string, string>,
) {
  const shown = new Map<string, string>();
  for (const hit of citations) {
    if (!hit.document_id || Object.hasOwn(excluded, hit.document_id) || shown.has(hit.document_id)) continue;
    shown.set(hit.document_id, hit.file_name || hit.document_id);
  }
  return shown;
}

/** 面で選んだ資料から、送り直しの検索の範囲を作る（選ばなかった資料は外す）。 */
export function fileScopeBody(
  method: "only" | "mix",
  selected: readonly string[],
  shown: ReadonlyMap<string, string>,
  sourceTraceId: string,
): FileScopeBody {
  const chosen = new Set(selected);
  const documents = [...shown].map(([document_id, file_name]) => ({ document_id, file_name }));
  return {
    method,
    selected: documents.filter((item) => chosen.has(item.document_id)),
    excluded: documents.filter((item) => !chosen.has(item.document_id)),
    source_trace_id: sourceTraceId,
  };
}
