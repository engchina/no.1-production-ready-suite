import { isChatQuestionEdit, type FileScopeDocument } from "@production-ready/ui";

import type { RunFileScopeBody, RunState } from "./api";
import { readWorkspaceValue, removeWorkspaceValue, useWorkspaceState, writeWorkspaceValue } from "./workspace-state";

/**
 * チャットの「選んだファイル」（D-7188・#7352）。RAG の Wiki 検索・Graph 検索と同じ 1 つの選択で、送った後も残る。
 * `profileId` はファイルを選んだ検索・回答プロファイル（分からなければ空）。
 */
export interface FileSelection {
  profileId: string;
  files: { id: string; name: string | null }[];
}
export const NO_FILE_SELECTION: FileSelection = { profileId: "", files: [] };

export function isFileSelection(value: unknown): value is FileSelection {
  const saved = value as Partial<FileSelection> | null;
  return (
    typeof saved?.profileId === "string" &&
    Array.isArray(saved.files) &&
    saved.files.every((file) => typeof file?.id === "string" && (file.name === null || typeof file.name === "string"))
  );
}

/** 選んだファイルの読み書き。Wiki 検索・Graph 検索とチャットが同じ値を使う。 */
export const useFileSelection = () => useWorkspaceState("chat", "fileSelection", NO_FILE_SELECTION, isFileSelection);

/** 質問に付ける範囲（選んでいなければ undefined）。 */
export function selectionScope({ profileId, files }: FileSelection): RunFileScopeBody | undefined {
  if (!files.length) return undefined;
  return {
    method: "only",
    selected: files.map((file) => ({ document_id: file.id, file_name: file.name ?? "" })),
    ...(profileId ? { search_answer_profile_id: profileId } : {}),
  };
}

/** Run が使った検索・回答プロファイル（最後の RAG の検索。分からなければ空）。 */
function runProfileId(run: RunState): string {
  // 渡した ID が使えず RAG が選び直したときは、実際に使った方（#7352）。
  const ids = run.steps.map((step) => {
    const output = step.tool_result?.output as { auto_selected_search_answer_profile?: { id?: unknown } | null } | null | undefined;
    return output?.auto_selected_search_answer_profile?.id ?? step.tool_call?.arguments.search_answer_profile_id;
  });
  return ids.filter((id): id is string => typeof id === "string" && id !== "").at(-1) ?? "";
}

export function selectionOf(run: RunState, documents: readonly FileScopeDocument[]): FileSelection {
  return {
    profileId: runProfileId(run),
    files: documents.map((item) => ({ id: item.document_id, name: item.file_name || null })),
  };
}

/** 「選んだ資料の中だけ」で答えた Run の選択（過去の質問を編集するときに戻す。#7236）。 */
export function runSelection(run: RunState): FileSelection {
  const scope = run.metadata.file_scope as
    | { method?: unknown; selected?: FileScopeDocument[]; search_answer_profile_id?: string | null }
    | undefined;
  if (scope?.method !== "only" || !Array.isArray(scope.selected)) return NO_FILE_SELECTION;
  const selection = selectionOf(run, scope.selected);
  return { ...selection, profileId: scope.search_answer_profile_id || selection.profileId };
}

/** 新しい会話で質問を始める用意（Wiki 検索・Graph 検索の「チャットで質問する」）。選んだファイルはそのまま使う。 */
export function prepareNewChat({ agentId, question }: { agentId: string; question?: string }): void {
  // 過去の質問を編集していたら、編集していた質問ではなく、書きかけの質問と個人用の資料の扱いに戻す（#7236）。
  const edit = readWorkspaceValue("chat", "questionEdit", null, isChatQuestionEdit);
  const draft = question || edit?.previousDraft;
  const personal = (edit?.previousExtras as { includePersonal?: boolean } | undefined)?.includePersonal;
  if (draft !== undefined) writeWorkspaceValue("chat", "draft", draft, "");
  if (personal !== undefined) writeWorkspaceValue("chat", "includePersonalDocuments", personal, true);
  writeWorkspaceValue("chat", "agentId", agentId, "");
  for (const field of ["threadId", "sharedChat", "modelChoice", "questionEdit"] as const) removeWorkspaceValue("chat", field);
}
