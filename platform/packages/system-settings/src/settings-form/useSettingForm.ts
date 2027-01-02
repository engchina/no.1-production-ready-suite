import { toast, useEditableForm } from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useSettingsDraftGuard, type DraftGuardMessages } from "../guards/useSettingsDraftGuard";

export interface SettingFormOptions<Data, Form> {
  queryKey: readonly unknown[];
  get: (options?: { signal?: AbortSignal }) => Promise<Data>;
  /** `version` は編集を始めたときの版（`If-Match` で送る）。 */
  update: (form: Form, context: { version: string; data: Data }) => Promise<Data>;
  toForm: (data: Data) => Form;
  /** 読み込みの前の値。 */
  empty: Form;
  /** 応答の編集の版（D-7584）。版を持たない設定は渡さない（値が変わったことだけを見る）。 */
  versionOf?: (data: Data) => string;
  same?: (left: Form, right: Form) => boolean;
  draftGuardMessages?: Partial<DraftGuardMessages>;
}

/**
 * 設定を 1 つ読み、下書きを持ち、保存する（#7784）。画面の骨格は `SettingFormPage`。
 * 下書きと保存済みの値の比較・再取得で編集中の値を上書きしない処理・競合は `useEditableForm` に任せる。
 */
export function useSettingForm<Data, Form>({
  queryKey,
  get,
  update,
  toForm,
  empty,
  versionOf = (data) => JSON.stringify(toForm(data)),
  same,
  draftGuardMessages,
}: SettingFormOptions<Data, Form>) {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey, queryFn: ({ signal }) => get({ signal }) });
  const { data } = query;
  const edit = useEditableForm({
    saved: data === undefined ? empty : toForm(data),
    version: data === undefined ? "" : versionOf(data),
    same,
  });
  const mutation = useMutation({
    mutationFn: ({ form, ...context }: { form: Form; version: string; data: Data }) => update(form, context),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey, saved);
    },
  });
  const { isPending: saving, error: saveError, reset } = mutation;
  useSettingsDraftGuard(edit.dirty, saving, draftGuardMessages);

  return {
    query,
    data,
    form: edit.form,
    dirty: edit.dirty,
    saving,
    saveError,
    /** 保存を試みるたびに変わる値（`SaveErrorBanner` の `attemptKey`）。 */
    attemptKey: mutation.submittedAt,
    /** 欄の変更。前の保存の失敗を消す。 */
    change: (next: (current: Form) => Form) => {
      if (saving) return;
      edit.setForm(next);
      reset();
    },
    discard: () => {
      reset();
      edit.discard();
    },
    save: (savedMessage: string) => {
      if (saving || data === undefined) return;
      const { form, version } = edit;
      mutation.mutate(
        { form, version, data },
        {
          onSuccess: (saved) => {
            edit.markSaved(toForm(saved), versionOf(saved), form);
            toast.success(savedMessage);
          },
        },
      );
    },
    /** 競合で断られたときだけ、最新を読んで入力を置き換える関数（`SaveErrorBanner` の `onReloadLatest`）。 */
    reloadLatest: edit.reloadOnConflict(saveError, async () => {
      const latest = await get();
      queryClient.setQueryData(queryKey, latest);
      reset();
      return { saved: toForm(latest), version: versionOf(latest) };
    }),
  };
}

export type SettingForm<Data, Form> = ReturnType<typeof useSettingForm<Data, Form>>;
