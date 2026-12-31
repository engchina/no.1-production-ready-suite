import { Button, SearchableMultiSelect } from "@production-ready/ui";
import { FileText, Info, Minus, Plus } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { formatNumber } from "../lib/format";
import { t } from "../lib/i18n";
import { pickedFileName as nameOf, type FileScopeControl, type PickedFile } from "./file-scope";

const FIELD = "file-scope";
const LIMIT = "file-scope-limit";

function LimitNote({ id, limit, status }: { id: string; limit: number; status?: boolean }) {
  return <p id={id} role={status ? "status" : undefined} className="flex items-start gap-text text-xs text-fg-muted">
    <span className="pr-icon-line"><Info size={14} aria-hidden /></span>
    <span>{t("fileScope.limit", { count: formatNumber(limit) })}</span>
  </p>;
}

/** 結果のすぐ上の「ファイル」の欄。選び終えて一覧を閉じたときに、1 回だけ検索し直す（D-7187）。 */
export function FileScopeBar({ scope, candidates, onChange, busy, action }: FileScopeControl) {
  const { files, limit, takeFocus } = scope;
  // 一覧を開いている間の選択。閉じている間は、反映済みの選択を出す。
  const [draft, setDraft] = useState<string[]>();
  const value = draft ?? scope.ids;
  const known = useMemo(() => {
    const all = new Map<string, PickedFile & { count?: number }>(files.map((file) => [file.id, { ...file, count: 0 }]));
    for (const file of candidates) all.set(file.id, { ...file, name: file.name ?? all.get(file.id)?.name ?? null });
    return all;
  }, [files, candidates]);
  const options = useMemo(() => [...known.values()]
    .map((file) => ({ value: file.id, label: nameOf(file), meta: t("fileScope.count", { count: formatNumber(file.count ?? 0) }) }))
    .sort((a, b) => a.label.localeCompare(b.label, "ja", { numeric: true })), [known]);
  useEffect(() => {
    if (!takeFocus(busy)) return;
    const active = document.activeElement;
    if (!active || active === document.body || active.matches(":disabled")) document.getElementById(FIELD)?.focus();
  }, [busy, takeFocus]);
  function apply(ids: string[]) {
    if (ids.length === files.length && ids.every((id) => scope.chosen.has(id))) return;
    onChange(ids.map((id) => ({ id, name: known.get(id)?.name ?? null })));
  }
  const pick = (ids: string[]) => {
    const kept = ids.slice(0, limit);
    if (draft) setDraft(kept);
    else apply(kept);
  };
  const full = limit !== undefined && value.length >= limit;
  return <div className="flex min-w-0 flex-wrap items-start gap-x-block gap-y-text border-b border-border px-frame py-action" data-testid="file-scope">
    <span id="file-scope-label" className="flex min-h-[var(--control-height-md)] items-center gap-text text-sm font-medium">
      <FileText size={14} aria-hidden />{t("fileScope.label")}
    </span>
    <div className="min-w-0 flex-1 basis-60 space-y-text">
      <SearchableMultiSelect id={FIELD} label={t("fileScope.label")} labelHidden labelledBy="file-scope-label" width="lg"
        options={options} value={value} disabled={busy} describedBy={full ? LIMIT : undefined}
        onValueChange={pick}
        onOpenChange={(open) => {
          if (open) return setDraft(scope.ids);
          setDraft(undefined);
          if (draft) apply(draft);
        }}
        labels={{
          noneSelected: t("fileScope.all"), searchPlaceholder: t("fileScope.search"),
          selectedCount: (count) => t(full ? "fileScope.selectedFull" : "fileScope.selected", { count: formatNumber(count), limit: formatNumber(limit ?? 0) }),
        }} />
      {full && <LimitNote id={LIMIT} limit={limit} status />}
    </div>
    {action}
  </div>;
}

/** 図の詳細と原文の一覧から、そのファイルを選ぶ・外す。押すと、すぐ検索し直す。 */
export function PickFileButton({ control: { scope, onChange, busy }, file }: { control: FileScopeControl; file: PickedFile }) {
  const on = scope.chosen.has(file.id);
  const full = !on && scope.limit !== undefined && scope.files.length >= scope.limit;
  const note = useId(); // 同じファイルの原文が並ぶことがある。
  return <div className="space-y-text">
    <Button size="sm" variant="secondary" icon={on ? Minus : Plus} disabled={busy || full} aria-describedby={full ? note : undefined}
      aria-label={t(on ? "fileScope.removeNamed" : "fileScope.addNamed", { name: nameOf(file) })}
      onClick={() => onChange(on ? scope.files.filter((item) => item.id !== file.id) : [...scope.files, file])}>
      {t(on ? "fileScope.remove" : "fileScope.add")}
    </Button>
    {full && scope.limit !== undefined && <LimitNote id={note} limit={scope.limit} />}
  </div>;
}
