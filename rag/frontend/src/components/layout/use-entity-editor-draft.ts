import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { t } from "@/lib/i18n";
import { useCustomLeaveGuard } from "@/lib/leave-guard";
import {
  readWorkspace,
  removeWorkspace,
  writeWorkspace,
  type WorkspaceField,
} from "@production-ready/system-settings/rag-screens/lib/workspace-state";

/**
 * A 型の全画面エディタ（一覧 → 作成 / 編集）の未保存の下書き（platform UX 契約 workspace-state.md、
 * RAG の docs/frontend-workspace-state-spec.md）。検索・回答プロファイルとナレッジベースのエディタで共有する（#555）。
 *
 * - 下書きは同じタブの sessionStorage に、対象ごとの scope（`new` または対象の ID）で残す。
 *   開き直すと復元し、`discard` か保存（`markSaved`）で消す。編集を始めたときの基準も残し、復元では
 *   利用者が変えた項目だけを最新の値に重ねる（ほかの画面で変わった項目を、下書きの古い値で戻さない。#7235）。
 * - 開いている間にサーバーの値が変わったとき（取り直し）も、同じ重ね方で取り込む（`followInitial`）。
 * - dirty は `signature` で比べる（前後の空白や、順序に意味のない集合を正規化するのは呼び出し側）。
 * - dirty の間は、サイドナビ・内部リンク・再読込・ブラウザの戻る / 進むで確認する。下書きはこのタブに
 *   残るため、確認は「破棄」ではなく「移動する」。画面内の「一覧へ戻る」は `confirmLeave` を先に通す。
 */
export interface EntityEditorDraftOptions<T> {
  field: WorkspaceField;
  /** `?id=` の値（新規は `new`、編集は対象の ID）。 */
  scope: string;
  /** サーバーの値（新規は空の値）。dirty の基準。中身が変わったら下書きに取り込む。 */
  initial: T;
  /** 保存の要求の途中か。終わるまで `initial` を取り込まない（保存した値と取り違えないため）。 */
  saving: boolean;
  isDraft: (value: unknown) => value is T;
  signature: (value: T) => string;
  /** 離脱の確認の説明（対象ごとの文言。タイトルと確定のラベルは共通）。 */
  leaveDescription: string;
}

export interface EntityEditorDraft<T> {
  draft: T;
  setDraft: Dispatch<SetStateAction<T>>;
  dirty: boolean;
  /** 保存していない下書きを復元して開いたか（dirty の間だけ true）。 */
  restored: boolean;
  /** 変更を元に戻す（基準の値へ戻し、下書きを消す）。 */
  discard: () => void;
  /** 保存に成功した値を新しい基準にする（下書きも消える）。 */
  markSaved: (saved: T) => void;
  /** 画面内の移動（一覧へ戻る など）の前に呼ぶ。dirty でなければ確認せずに true。 */
  confirmLeave: () => Promise<boolean>;
}

/**
 * エディタの初期値に使う詳細。開いた後に取得した値だけを返す（取得し終わるまでは undefined）。
 *
 * エディタは開いたときの値を下書きと基準にして全体を保存するので、cache の古い値で開くと、ほかの画面・
 * ほかの人が変えた項目を保存で元に戻してしまう（モデルの切り替えの後の回答モデルなど。#7235）。
 * 対象ごとに `key` を付けて使う。
 */
export function useFreshEditorTarget<T>(detail: {
  data: T | undefined;
  isFetchedAfterMount: boolean;
  isSuccess: boolean;
}): T | undefined {
  // 一度取得できたら、後の読み直しが失敗しても編集中のエディタを閉じない。
  const [opened, setOpened] = useState(false);
  const fetched = detail.isFetchedAfterMount && detail.isSuccess;
  if (fetched && !opened) setOpened(true);
  return opened || fetched ? detail.data : undefined;
}

/** 保存している下書きを読む（一覧の「下書きを開く」の判定にも使う）。 */
export function readEditorDraft<T>(
  field: WorkspaceField,
  scope: string,
  isDraft: (value: unknown) => value is T
): T | null {
  return readWorkspace<T | null>(
    field,
    null,
    (value): value is T | null => value === null || isDraft(value),
    scope
  );
}

/** 下書きの基準を残す scope。 */
const baselineScope = (scope: string) => `${scope}:baseline`;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `base` から `draft` への変更だけを `latest` に重ねる（オブジェクトは項目ごと、配列と値は丸ごと）。 */
export function rebaseDraft<T>(base: T, draft: T, latest: T): T {
  if (isPlainObject(base) && isPlainObject(draft) && isPlainObject(latest)) {
    const keys = new Set([...Object.keys(latest), ...Object.keys(draft)]);
    return Object.fromEntries(
      [...keys]
        .map((key) => [key, rebaseDraft(base[key], draft[key], latest[key])])
        .filter(([, value]) => value !== undefined)
    ) as T;
  }
  return JSON.stringify(base) === JSON.stringify(draft) ? latest : draft;
}

interface DraftState<T> {
  baseline: T;
  draft: T;
  /** 最後に取り込んだサーバーの値（中身で比べる）。 */
  source: string;
}

/** サーバーの値の中身が変わっていたら、利用者が変えた項目を残して取り込む。同じなら `state` をそのまま返す。 */
export function followInitial<T>(state: DraftState<T>, initial: T): DraftState<T> {
  const source = JSON.stringify(initial);
  if (source === state.source) return state;
  return { baseline: initial, draft: rebaseDraft(state.baseline, state.draft, initial), source };
}

export function useEntityEditorDraft<T>({
  field,
  scope,
  initial,
  saving,
  isDraft,
  signature,
  leaveDescription,
}: EntityEditorDraftOptions<T>): EntityEditorDraft<T> {
  const confirm = useConfirm();
  const [restored] = useState(() => readEditorDraft(field, scope, isDraft));
  const [stored, setStored] = useState<DraftState<T>>(() => {
    const opened = { baseline: initial, draft: initial, source: JSON.stringify(initial) };
    if (restored === null) return opened;
    const base = readEditorDraft(field, baselineScope(scope), isDraft);
    return { ...opened, draft: base === null ? restored : rebaseDraft(base, restored, initial) };
  });
  const state = saving ? stored : followInitial(stored, initial);
  if (state !== stored) setStored(state);
  const { baseline, draft } = state;
  const latest = useRef(initial);
  useEffect(() => {
    latest.current = initial;
  }, [initial]);
  const setDraft = useCallback<Dispatch<SetStateAction<T>>>(
    (next) =>
      setStored((current) => ({
        ...current,
        draft: typeof next === "function" ? (next as (value: T) => T)(current.draft) : next,
      })),
    []
  );
  const dirty = signature(draft) !== signature(baseline);

  useEffect(() => {
    if (dirty) {
      writeWorkspace(field, draft, scope);
      writeWorkspace(field, baseline, baselineScope(scope));
    } else {
      removeWorkspace(field, scope);
      removeWorkspace(field, baselineScope(scope));
    }
  }, [baseline, dirty, draft, field, scope]);

  const confirmNavigation = () =>
    confirm({
      title: t("editor.leaveGuard.title"),
      description: leaveDescription,
      confirmLabel: t("editor.leaveGuard.confirm"),
      tone: "warning",
      dismissOnOverlay: false,
    });
  useCustomLeaveGuard(dirty, confirmNavigation);

  return {
    draft,
    setDraft,
    dirty,
    restored: restored !== null && dirty,
    discard: () => setDraft(baseline),
    markSaved: (saved) => {
      // 保存の途中に届いた値は保存で上書きした前の値なので、取り込まない。
      const source = JSON.stringify(latest.current);
      setStored((current) => ({ ...current, baseline: saved, source }));
      removeWorkspace(field, scope);
      removeWorkspace(field, baselineScope(scope));
    },
    confirmLeave: async () => !dirty || (await confirmNavigation()),
  };
}
