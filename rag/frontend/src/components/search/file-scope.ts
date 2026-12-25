import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { t } from "@/lib/i18n";
import { useWorkspaceState } from "@/lib/workspace-state";

/** 原文のファイル。`id` は文書 ID（Graph・Wiki・チャットの引用で同じ）。名前を出せないときは null。 */
export type PickedFile = { id: string; name: string | null };
/** 画面に出すファイル名。 */
export const pickedFileName = (file: PickedFile) => file.name || t("fileScope.unnamed");
/** 検索に当たったファイルと、当たった数。 */
export type FileCount = PickedFile & { count: number };

type Saved = { profileId: string; files: PickedFile[] };
const none: Saved = { profileId: "", files: [] };
function isSaved(value: unknown): value is Saved {
  const saved = value as Partial<Saved> | null;
  return typeof saved?.profileId === "string" && Array.isArray(saved.files) &&
    saved.files.every((file) => typeof file?.id === "string" && (file.name === null || typeof file.name === "string"));
}

/**
 * 選んだファイル（D-7187・D-7188）。Graph 検索・Wiki 検索・チャットで共有し、検索・回答プロファイルを変えると外れる。
 * `limit` は backend が返す上限（読み込む前は undefined）。
 */
export function useFileScope(profileId: string, limit: number | undefined) {
  const [saved, setSaved] = useWorkspaceState("fileScope.selection", none, isSaved);
  // 選び直して検索したあと、作り直された欄へフォーカスを戻す。
  const returning = useRef<"changed" | "searching">(undefined);
  const stale = !!profileId && !!saved.profileId && saved.profileId !== profileId;
  useEffect(() => { if (stale) setSaved(none); }, [stale, setSaved]);
  const files = useMemo(() => saved.profileId === profileId ? saved.files.slice(0, limit) : [], [saved, profileId, limit]);
  const chosen = useMemo(() => new Set(files.map((file) => file.id)), [files]);
  /** 選んでいないファイルだけのものか（何も選んでいなければ、いつも false）。 */
  const outside = useCallback((ids: readonly string[]) => chosen.size > 0 && ids.every((id) => !chosen.has(id)), [chosen]);
  const ids = useMemo(() => files.map((file) => file.id), [files]);
  /** 選択を変える。続く検索の後に、フォーカスを欄へ戻す。 */
  const set = (next: PickedFile[]) => {
    setSaved({ profileId, files: next });
    returning.current = "changed";
  };
  /** 選び直した検索が終わったときだけ、1 度 true を返す（検索が始まる前の描画では返さない）。 */
  const takeFocus = useCallback((busy: boolean) => {
    if (busy && returning.current) returning.current = "searching";
    if (busy || returning.current !== "searching") return false;
    returning.current = undefined;
    return true;
  }, []);
  return { files, ids, chosen, outside, limit, set, takeFocus };
}
export type FileScope = ReturnType<typeof useFileScope>;
/** 選択と、選択を変えて検索し直す操作。`candidates` は、いまの対象で検索に当たったファイル。 */
export type FileScopeControl = { scope: FileScope; candidates: FileCount[]; onChange: (files: PickedFile[]) => void; busy: boolean;
  /** 欄の右端に置く操作（「チャットで質問する」）。 */
  action?: ReactNode };
