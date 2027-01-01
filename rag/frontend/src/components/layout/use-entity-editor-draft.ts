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
 * - `version` は、画面の値が取り込んだサーバーの版。利用者が変えた項目をほかの人も変えていたら進めない。古い版で
 *   保存した要求をサーバーが断り、ほかの人の変更を黙って上書きしない（#7584）。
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
  /** `initial` の編集の版（詳細の `etag`。新規は無い）。 */
  version?: string;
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
  /** 保存で `If-Match` に送る版。 */
  version: string;
  /** 変更を元に戻す（基準の値へ戻し、下書きを消す）。 */
  discard: () => void;
  /** 変更を捨て、サーバーの最新の値と版を、前に取り込んだ値と同じでも取り込む（競合の後の読み直し）。 */
  acceptLatest: () => void;
  /** 保存に成功した値と、応答の版を新しい基準にする（下書きも消える）。 */
  markSaved: (saved: T, version?: string) => void;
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

/** 下書きと、その基準・版を消す。 */
function removeEditorDraft(field: WorkspaceField, scope: string) {
  for (const key of [scope, baselineScope(scope), versionScope(scope)]) removeWorkspace(field, key);
}

/** 下書きの基準と、その版を残す scope。 */
const baselineScope = (scope: string) => `${scope}:baseline`;
const versionScope = (scope: string) => `${scope}:version`;

const isStoredVersion = (value: unknown): value is { version: string; conflicted: boolean } =>
  isPlainObject(value) && typeof value.version === "string" && typeof value.conflicted === "boolean";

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

/** 利用者が変えた項目を、`latest` でも別の値に変えているか（`rebaseDraft` と同じ単位で比べる）。 */
function changesOverlap(base: unknown, draft: unknown, latest: unknown): boolean {
  if (isPlainObject(base) && isPlainObject(draft) && isPlainObject(latest)) {
    return [...new Set([...Object.keys(latest), ...Object.keys(draft), ...Object.keys(base)])].some((key) =>
      changesOverlap(base[key], draft[key], latest[key])
    );
  }
  const [from, mine, theirs] = [base, draft, latest].map((value) => JSON.stringify(value));
  return mine !== from && theirs !== from && mine !== theirs;
}

interface DraftState<T> {
  baseline: T;
  draft: T;
  /** 最後に取り込んだサーバーの値（中身で比べる）。 */
  source: string;
  /** 保存で送る版。 */
  version: string;
  /** 同じ項目をほかの人も変えた（`version` を進めず、保存はサーバーが断る）。 */
  conflicted: boolean;
  /** 最後に見たサーバーの版。 */
  sourceVersion: string;
}

const openedState = <T>(initial: T, version: string): DraftState<T> => ({
  baseline: initial,
  draft: initial,
  source: JSON.stringify(initial),
  version,
  conflicted: false,
  sourceVersion: version,
});

/**
 * 残していた下書きの state。版を残していない下書きは、今の版から始めたとは扱わない（同じ項目が変わっていれば、
 * 保存をサーバーが断る）。
 */
export function restoredState<T>(
  base: T,
  draft: T,
  started: { version: string; conflicted: boolean } | null
): DraftState<T> {
  const { version, conflicted } = started ?? { version: "unknown", conflicted: false };
  return { ...openedState(base, version), draft, conflicted };
}

/** サーバーの値が変わっていたら、利用者が変えた項目を残して取り込む。同じなら `state` をそのまま返す。 */
export function followInitial<T>(
  state: DraftState<T>,
  initial: T,
  latestVersion = "",
  signature: (value: T) => string = (value) => JSON.stringify(value)
): DraftState<T> {
  const source = JSON.stringify(initial);
  if (source === state.source && latestVersion === state.sourceVersion) return state;
  const draft = rebaseDraft(state.baseline, state.draft, initial);
  const conflicted =
    // 前後の空白などの違いだけで最新と同じなら、断る理由が無い。
    signature(draft) !== signature(initial) &&
    (state.conflicted ||
      // 保存した版をサーバーが整えて返しただけなら、ほかの人の変更ではない。
      (latestVersion !== state.version && changesOverlap(state.baseline, state.draft, initial)));
  return {
    baseline: initial,
    draft,
    source,
    version: conflicted ? state.version : latestVersion,
    conflicted,
    sourceVersion: latestVersion,
  };
}

export function useEntityEditorDraft<T>({
  field,
  scope,
  initial,
  version: initialVersion = "",
  saving,
  isDraft,
  signature,
  leaveDescription,
}: EntityEditorDraftOptions<T>): EntityEditorDraft<T> {
  const confirm = useConfirm();
  const [restored] = useState(() => readEditorDraft(field, scope, isDraft));
  const [stored, setStored] = useState<DraftState<T>>(() => {
    const opened = openedState(initial, initialVersion);
    if (restored === null) return opened;
    const base = readEditorDraft(field, baselineScope(scope), isDraft);
    if (base === null) return { ...opened, draft: restored };
    const started = readEditorDraft(field, versionScope(scope), isStoredVersion);
    return followInitial(restoredState(base, restored, started), initial, initialVersion, signature);
  });
  const state = saving ? stored : followInitial(stored, initial, initialVersion, signature);
  if (state !== stored) setStored(state);
  const { baseline, draft, version, conflicted } = state;
  const latest = useRef({ initial, version: initialVersion });
  useEffect(() => {
    latest.current = { initial, version: initialVersion };
  }, [initial, initialVersion]);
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
      writeWorkspace(field, { version, conflicted }, versionScope(scope));
    } else {
      removeEditorDraft(field, scope);
    }
  }, [baseline, conflicted, dirty, draft, field, scope, version]);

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
    version,
    discard: () =>
      setStored((current) => ({
        ...current,
        draft: current.baseline,
        version: current.conflicted ? current.sourceVersion : current.version,
        conflicted: false,
      })),
    acceptLatest: () =>
      setStored((current) => ({ ...current, draft: current.baseline, source: "", conflicted: false })),
    markSaved: (saved, savedVersion = "") => {
      // 保存の途中に届いた値は保存で上書きした前の値なので、取り込まない。
      const source = JSON.stringify(latest.current.initial);
      setStored((current) => ({
        ...current,
        baseline: saved,
        source,
        version: savedVersion,
        conflicted: false,
        sourceVersion: latest.current.version,
      }));
      removeEditorDraft(field, scope);
    },
    confirmLeave: async () => !dirty || (await confirmNavigation()),
  };
}
