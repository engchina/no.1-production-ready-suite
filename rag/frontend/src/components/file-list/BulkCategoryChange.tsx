import { Button, SideSheet } from "@production-ready/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Tags } from "lucide-react";
import { useRef, useState } from "react";

import { CATEGORY_KEYS, CategorySelectFields, type CategoryValues } from "@production-ready/system-settings/rag-screens/documents/CategorySelectFields";
import { OperationErrorBanner } from "@/components/OperationErrorBanner";
import { api, type BulkClassificationResult } from "@/lib/api";
import { formatNumber } from "@production-ready/system-settings/rag-screens/lib/format";
import { t } from "@/lib/i18n";
import { queryKeys } from "@/lib/queries";
import { toast } from "@/lib/toast";

const NONE: CategoryValues = { large_category: "", middle_category: "", small_category: "" };

/** 選んだ文書の分類をまとめて変えるボタンとシート（#7271）。有効期間は変えない。 */
export function BulkCategoryChange({ count, disabled, loadDocumentIds, onDone }: {
  count: number;
  disabled: boolean;
  loadDocumentIds: () => Promise<string[]>;
  /** 変え終わったとき。変えられなかった文書があれば `rejected_count` が 1 以上。 */
  onDone: (result: BulkClassificationResult) => void;
}) {
  const qc = useQueryClient();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(NONE);
  const change = useMutation({
    mutationFn: async () => api.changeDocumentClassifications(await loadDocumentIds(), values),
    onSuccess: (result) => {
      setOpen(false);
      if (!result.rejected_count) toast.success(t("fileList.bulkCategory.done", { count: formatNumber(result.updated_count) }));
      onDone(result);
    },
    // 途中で切れたときも、変わった分を一覧に出す。
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["documents"] });
      void qc.invalidateQueries({ queryKey: queryKeys.documentCategories });
    },
  });
  const close = () => { if (!change.isPending) setOpen(false); };
  const total = formatNumber(count);
  const chosen = CATEGORY_KEYS.some((key) => values[key]);
  return <>
    <Button ref={trigger} variant="secondary" size="sm" icon={Tags} disabled={disabled} aria-haspopup="dialog" aria-expanded={open}
      data-testid="file-list-bulk-category" onClick={() => { change.reset(); setValues(NONE); setOpen(true); }}>
      {`${t("fileList.bulkCategory")} (${total})`}
    </Button>
    <SideSheet open={open} onClose={close} side="right" title={t("fileList.bulkCategory")} closeLabel={t("common.dismiss")}
      returnFocusRef={trigger} data-testid="file-list-bulk-category-sheet"
      footer={<div className="flex flex-wrap items-center gap-action">
        <Button size="md" icon={Tags} loading={change.isPending} onClick={() => change.mutate()}>
          {t(chosen ? "fileList.bulkCategory.apply" : "fileList.bulkCategory.clear", { count: total })}
        </Button>
        <Button size="md" variant="secondary" disabled={change.isPending} onClick={close}>{t("common.cancel")}</Button>
      </div>}>
      {open ? <div className="grid gap-block">
        <p className="text-xs leading-relaxed text-fg-muted">{t("fileList.bulkCategory.hint")}</p>
        <CategorySelectFields idPrefix="bulk" values={values} onChange={setValues} disabled={change.isPending} labels={{
          large_category: t("search.filters.large_category"),
          middle_category: t("search.filters.middle_category"),
          small_category: t("search.filters.small_category"),
        }} />
        <OperationErrorBanner error={change.isError ? change.error : null} operation={t("fileList.bulkCategory.failed")}
          onRetry={() => change.mutate()} testId="file-list-bulk-category-error" />
      </div> : null}
    </SideSheet>
  </>;
}
