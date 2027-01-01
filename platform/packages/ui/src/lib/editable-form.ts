import { useState, type Dispatch, type SetStateAction } from "react";

import { EDIT_CONFLICT_CODE } from "../components/feedback/save-error-banner";

/** 編集を始めた後にほかの人が保存していて、保存を断られたか（製品ごとの `ApiError` の `errorCode` を見る）。 */
export function isEditConflict(error: unknown): boolean {
  return (error as { errorCode?: unknown } | null | undefined)?.errorCode === EDIT_CONFLICT_CODE;
}

export interface EditableFormOptions<T> {
  /** サーバーの最新の値（フォームの形）。読み込みの前は空の値。 */
  saved: T;
  /** `saved` の編集の版（応答の `etag`）。新規・読み込みの前は空文字。 */
  version: string;
  /** 変更の有無の比べ方（既定は中身の JSON）。画面だけの key などを除くときに渡す。 */
  same?: (left: T, right: T) => boolean;
}

export interface EditableForm<T> {
  form: T;
  setForm: Dispatch<SetStateAction<T>>;
  /** 編集を始めたときの値（「変更を破棄」で戻る値）。 */
  baseline: T;
  dirty: boolean;
  /** 保存で `If-Match` に送る版。`baseline` を読んだときの版。 */
  version: string;
  discard: () => void;
  /** 保存に成功した値と応答の版を基準にする。`submitted` から後に変えた入力は残す。 */
  markSaved: (saved: T, version: string, submitted: T) => void;
  /**
   * `SaveErrorBanner` の `onReloadLatest`。競合のときだけ、最新を読んで入力を置き換える関数を返す。
   * `load` は最新の値と版を返し、読めなければ reject する（入力は残る）。
   */
  reloadOnConflict: (
    error: unknown,
    load: () => Promise<{ saved: T; version: string }>
  ) => (() => Promise<void>) | undefined;
}

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * 複数の項目をまとめて保存するフォームの、入力・基準・版（D-7584、#7588）。
 *
 * - 変更が無い間は、サーバーの最新の値に従う。変更がある間は取り直しが届いても入力を残し、版も進めない。
 *   その間にほかの人が保存していたら、サーバーが保存を断る（黙って上書きしない）。
 * - 入力・基準・版は 1 つの state で持つ。版だけが先に進むと、見ていない変更を上書きできてしまう。
 */
export function useEditableForm<T>({
  saved,
  version,
  same = sameJson,
}: EditableFormOptions<T>): EditableForm<T> {
  const open = (value: T, valueVersion: string) => ({
    form: value,
    baseline: value,
    version: valueVersion,
    // 最後に見たサーバーの版。保存・読み直しの直後に、前の値が残る cache へ戻さない。
    seen: version,
  });
  const [state, setState] = useState(() => open(saved, version));
  const dirty = !same(state.form, state.baseline);
  if (version !== state.seen && !dirty) setState(open(saved, version));

  return {
    form: state.form,
    setForm: (next) =>
      setState((current) => ({
        ...current,
        form: typeof next === "function" ? (next as (value: T) => T)(current.form) : next,
      })),
    baseline: state.baseline,
    dirty,
    version: state.version,
    discard: () => setState((current) => ({ ...current, form: current.baseline })),
    markSaved: (value, valueVersion, submitted) =>
      setState((current) => ({
        ...open(value, valueVersion),
        form: same(current.form, submitted) ? value : current.form,
      })),
    reloadOnConflict: (error, load) =>
      isEditConflict(error)
        ? async () => {
            const latest = await load();
            setState(open(latest.saved, latest.version));
          }
        : undefined,
  };
}
