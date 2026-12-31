import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * 応答を待ってから URL を変える処理（始めた対象を開く・消えた対象を閉じる）を、画面の描画が URL に追い付いてから、
 * この画面にいるときだけ行う（#7499・#7531）。戻り値を `onSuccess` などから呼ぶ。
 *
 * React Router は URL を先に変え、画面は後から（transition で）描く。応答が届いた時点の描画の値は URL より古いことが
 * あり、`useMutation` の `onSuccess` は画面を離れた後も動く。同じ transition に積むので、`run` は今の URL を描いた後の
 * 値で動き、離れた（離れる途中の）画面では動かない。
 */
export function useAfterNavigation<T>(run: (value: T) => void): (value: T) => void {
  const [queue, setQueue] = useState<readonly T[]>([]);
  const latest = useRef(run);
  useLayoutEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    if (queue.length === 0) return;
    setQueue((current) => current.slice(queue.length));
    queue.forEach((value) => latest.current(value));
  }, [queue]);
  return useCallback((value: T) => startTransition(() => setQueue((current) => [...current, value])), []);
}

/**
 * 開いている対象を削除したら `close` で閉じる。応答が届いたときにほかの対象・画面へ移っていれば何もしない。
 * 応答の後に「戻る」などで消えた対象を開いたときも閉じない（画面が「見つからない」を出す）。
 *
 * `removed` を削除の成功で呼ぶ。`removedId` は閉じるまでの間の、削除した対象の ID（取り直し・覚え直しをしない）。
 */
export function useRemovedTarget(selectedId: string | null, close: () => void) {
  const [removedId, setRemovedId] = useState<string | null>(null);
  const closeRemoved = useAfterNavigation(({ id, href }: { id: string; href: string }) => {
    if (id === selectedId && href === window.location.href) close();
    // 閉じた URL の描画と同時に外す（先に外すと、消えた対象を取りに行く）。
    startTransition(() => setRemovedId(null));
  });
  const removed = useCallback(
    (id: string) => {
      setRemovedId(id);
      closeRemoved({ id, href: window.location.href });
    },
    [closeRemoved]
  );
  return { removed, removedId };
}

/**
 * URL の検索パラメータを書き換える関数（React Router の `setSearchParams` と同じ形）。`packages/ui` は router に
 * 依存しないので、製品が `useSearchParams()` の戻り値を渡す。
 */
export type UrlSelectionSetSearchParams = (
  next: (previous: URLSearchParams) => URLSearchParams,
  options?: { replace?: boolean }
) => void;

export interface UseUrlSelectionOptions {
  /** 選んだ対象を持つ検索パラメータの名前（例: `object`・`user`・`feedback`）。 */
  param: string;
  /** 今の URL の検索パラメータ（`useSearchParams()[0]`）。 */
  searchParams: URLSearchParams;
  setSearchParams: UrlSelectionSetSearchParams;
  /**
   * 1 ペイン（`ListDetailLayout` の xl 未満）か。1 ペインで一覧から詳細へ入るときは履歴に積み（push）、
   * ブラウザの「戻る」と「一覧へ戻る」で一覧へ戻れるようにする。2 ペインで選び直すときは置き換える（replace）。
   */
  singlePane: boolean;
  /**
   * この選択が URL を持っているか（既定 true）。画面・タブを離れている間は false を渡す。離れた後の選択は URL を置き換えて
   * 戻すので、履歴の 1 つ前は一覧ではない。「一覧へ戻る」で `history.back()` を使わない（#7570）。
   */
  active?: boolean;
  /** `history.back()` の代わり（テスト用）。既定は `window.history.back()`。 */
  goBack?: () => void;
}

export interface UrlSelection {
  /** 選んでいる対象の ID（URL に無ければ null）。先頭の行を自動で選ばない。 */
  selectedId: string | null;
  /** 一覧から対象を選ぶ。1 ペインで未選択から選ぶときだけ push、それ以外は replace。 */
  select: (id: string) => void;
  /**
   * 選択を外して一覧へ戻る（1 ペインの「一覧へ戻る」）。この画面で push して詳細へ入ったときは `history.back()`
   * （ブラウザの「戻る」と同じ履歴の位置へ戻る）、URL から直接開いたときは検索パラメータを消して置き換える。
   */
  clear: () => void;
  /** 選択を置き換える（削除の後に外す・作成の後に選ぶなど）。履歴に積まない。 */
  replace: (id: string | null) => void;
  /** 対象を削除した。応答が届いたときにその対象を開いていれば、選択を外す（ほかの対象・画面へ移っていれば何もしない）。 */
  removed: (id: string) => void;
}

function withParam(previous: URLSearchParams, param: string, value: string | null) {
  const next = new URLSearchParams(previous);
  if (value) next.set(param, value);
  else next.delete(param);
  return next;
}

/**
 * 一覧 + 詳細（`ListDetailLayout`）の選択を URL の検索パラメータに持つ（URL を唯一の情報源にする。#2281）。
 *
 * - 再読込・戻る / 進む・リンクの共有で同じ対象が開く。
 * - 先頭の行を自動で選ばない（未選択は詳細の空の状態。利用者の操作なしに詳細の取得を走らせない）。
 * - 1 ペインで一覧から詳細へ入るときは push（戻るで一覧）、2 ペインで選び直す・前へ / 次へは replace
 *   （行を見比べるたびに履歴を積まない）。
 */
export function useUrlSelection({
  param,
  searchParams,
  setSearchParams,
  singlePane,
  active = true,
  goBack,
}: UseUrlSelectionOptions): UrlSelection {
  const raw = searchParams.get(param);
  const selectedId = raw && raw.trim() ? raw : null;
  // この画面の操作で push して詳細へ入ったか（「一覧へ戻る」を history.back() にできるか）。
  const pushedRef = useRef(false);
  useEffect(() => {
    if (!active) pushedRef.current = false;
  }, [active]);

  const select = useCallback(
    (id: string) => {
      if (id === selectedId) return;
      const push = singlePane && selectedId === null;
      if (push) pushedRef.current = true;
      setSearchParams((previous) => withParam(previous, param, id), { replace: !push });
    },
    [param, selectedId, setSearchParams, singlePane]
  );

  const clear = useCallback(() => {
    if (selectedId === null) return;
    if (pushedRef.current) {
      pushedRef.current = false;
      (goBack ?? (() => window.history.back()))();
      return;
    }
    setSearchParams((previous) => withParam(previous, param, null), { replace: true });
  }, [goBack, param, selectedId, setSearchParams]);

  const replace = useCallback(
    (id: string | null) => {
      if (id === selectedId) return;
      if (id === null) pushedRef.current = false;
      setSearchParams((previous) => withParam(previous, param, id), { replace: true });
    },
    [param, selectedId, setSearchParams]
  );

  const { removed } = useRemovedTarget(selectedId, () => replace(null));

  return { selectedId, select, clear, replace, removed };
}
