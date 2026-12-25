import { createContext, useContext } from "react";

import { api, type FileScopeBody } from "@/lib/api";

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

/** 一度に選べるファイルの上限（backend の設定）。 */
export const fileScopeLimitsQuery = { queryKey: ["file-scope-limits"], queryFn: api.getFileScopeLimits, staleTime: 5 * 60_000 };

/** 画面が送り直しを持たない場所（他の利用者の会話など）では null。 */
export function useFileScope() {
  return useContext(FileScopeContext);
}
