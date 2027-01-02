import { useCallback, useEffect, useMemo } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

import { appPath } from "@/lib/base-path";

/**
 * A 型（一覧 → 全画面エディタ）の編集対象を URL の検索パラメータで持つ（platform UX 契約
 * page-archetypes.md §1 A。#147）。
 *
 * - `?id=` が唯一の情報源。無い = 一覧 / `new` = 新規 / それ以外 = その ID の対象。
 * - 開く・閉じるは履歴に積む（ブラウザの戻る / 進むで同じ対象が開く）。作成に成功して作成した対象へ
 *   移るときと、アーカイブ・削除の後に一覧へ戻るときは `replace` で積まない（戻るで空のフォームや
 *   消えた対象へ戻さない）。
 * - 対象が変わったら本文のスクロールを先頭へ戻す（一覧の下の方から開いてもエディタの先頭から読める）。
 * - 他の検索パラメータは残す。
 */
export const EDITOR_PARAM = "id";
/** 編集対象の中の位置（知識のタブ・業務ガイド）。対象が変わったら外す（別の対象で開かない。#7839）。 */
export const EDITOR_TAB_PARAM = "tab";
export const EDITOR_GUIDE_PARAM = "guide";
export const NEW_TARGET = "new";

export type EditorTarget = { kind: "list" } | { kind: "new" } | { kind: "edit"; id: string };

export interface EditorRoute {
  target: EditorTarget;
  openNew: () => void;
  openItem: (id: string, options?: { replace?: boolean }) => void;
  backToList: (options?: { replace?: boolean }) => void;
  /**
   * その対象のエディタの URL（#583）。一覧の題名のリンク（`RowTitleButton` の `href`）に渡し、
   * Ctrl / ⌘ + クリック・中クリックで新しいタブに開けるようにする。他の検索パラメータは残す。
   */
  itemHref: (id: string) => string;
}

function setEditorParam(params: URLSearchParams, param: string, value: string | null) {
  if (value === null) params.delete(param);
  else params.set(param, value);
  if (param === EDITOR_PARAM) {
    params.delete(EDITOR_TAB_PARAM);
    params.delete(EDITOR_GUIDE_PARAM);
  }
}

/**
 * `pathname`（router の中の path）+ `search` に `?id=<id>` を足した文書の URL（他の検索パラメータは残す）。
 * `useLocation().pathname` は router の basename を除いた path なので、`/rag/` の下の配備では base を付ける（#4560）。
 */
export function editorItemHref(pathname: string, search: string, id: string, param = EDITOR_PARAM) {
  const next = new URLSearchParams(search);
  setEditorParam(next, param, id);
  return appPath(`${pathname}?${next.toString()}`);
}

/** `?id=` の値を編集対象へ読み替える（空白だけの値は一覧として扱う）。 */
export function parseEditorTarget(raw: string | null): EditorTarget {
  if (raw === null || raw.trim() === "") return { kind: "list" };
  if (raw === NEW_TARGET) return { kind: "new" };
  return { kind: "edit", id: raw };
}

/** `param` は、エディタの中で一覧と入れ替わる編集（業務ガイド）だけが渡す。 */
export function useEditorRoute(param = EDITOR_PARAM): EditorRoute {
  const [searchParams, setSearchParams] = useSearchParams();
  const { pathname } = useLocation();
  const raw = searchParams.get(param);
  const target = useMemo(() => parseEditorTarget(raw), [raw]);

  const setTarget = useCallback(
    (value: string | null, replace = false) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          setEditorParam(next, param, value);
          return next;
        },
        { replace }
      );
    },
    [param, setSearchParams]
  );

  useEffect(() => {
    // AppShell の本文（<main>）が scroll container。対象の切替はページの切替と同じく先頭から見せる。
    // エディタの中の編集は、開いた側が見出しへフォーカスする。
    if (param !== EDITOR_PARAM) return;
    document.querySelector("main")?.scrollTo({ top: 0 });
  }, [param, raw]);

  return useMemo(
    () => ({
      target,
      openNew: () => setTarget(NEW_TARGET),
      openItem: (id: string, options?: { replace?: boolean }) => setTarget(id, options?.replace),
      backToList: (options?: { replace?: boolean }) => setTarget(null, options?.replace),
      itemHref: (id: string) => editorItemHref(pathname, searchParams.toString(), id, param),
    }),
    [param, pathname, searchParams, setTarget, target]
  );
}
