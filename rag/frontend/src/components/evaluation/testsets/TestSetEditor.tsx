import { MessageText, AnswerPlainText, Banner, Button, Disclosure, FormActionBar, FormGrid, FormStatus, PageBody, PageHeader, SaveErrorBanner, Section, SearchableMultiSelect, StatusBadge, Tabs, TextareaField, TextField, apiErrorMessage, useConfirm, useMediaQuery, SearchableSelectField } from "@production-ready/ui";
import { Check, ChevronLeft, ChevronRight, Download, FolderOpen, Play, Plus, Save, Trash2 } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { saveDownloadedFile } from "@/lib/download";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { blankTestSetItem, testsetApi, type TestSetDraft, type TestSetItem } from "@/lib/testset-api";
import { toast } from "@/lib/toast";
import { OperationErrorBanner } from "@/components/OperationErrorBanner";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";

const valid = (item: TestSetItem) => Boolean(item.question.trim() && item.standard_answer.trim());

/** 入力は全項目を保持し、参考と編集を切り替えても破棄しない。 */
export function DraftEditor({ initial, onClose, onEvaluate, loadNotice }: { initial: TestSetDraft; onClose: () => void; onEvaluate: () => void; loadNotice?: ReactNode }) {
  const [draft, setDraft] = useState(initial);
  const [baseline, setBaseline] = useState(initial);
  const [selected, setSelected] = useState(initial.items.find(item => !item.confirmed)?.item_id ?? initial.items[0]?.item_id ?? "");
  const [checked, setChecked] = useState<string[]>([]);
  const [tab, setTab] = useState("edit");
  const mobile = useMediaQuery("(max-width: 64rem)");
  const [downloading, setDownloading] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const referenceRef = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, [number, number]>());
  const confirm = useConfirm();
  const qc = useQueryClient();
  const onSaved = (value: TestSetDraft) => { setDraft(value); setBaseline(value); void qc.invalidateQueries({ queryKey: ["testsets"] }); void qc.invalidateQueries({ queryKey: ["testset", initial.draft_id] }); toast.success(t("evaluation.testsets.saved")); };
  const itemSave = useMutation({ mutationFn: ({ value, ids = [] }: { value: TestSetDraft; ids?: string[] }) => testsetApi.save(value, ids), onSuccess: onSaved });
  // 上端の帯の「選んだ項目を確認済みにする」は起点が違うので、mutation を分けて失敗を帯の直下に出す
  // （項目のフォームの下の保存の失敗に混ぜない。messaging.md §10.1。#6212）。
  const batchSave = useMutation({ mutationFn: ({ value, ids }: { value: TestSetDraft; ids: string[] }) => testsetApi.save(value, ids), onSuccess: onSaved });
  // 入力・操作を止める条件は、どちらの保存の間も同じ。
  const save = { isPending: itemSave.isPending || batchSave.isPending };
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const guard = useLeaveGuard(dirty, save.isPending);
  const item = draft.items.find(value => value.item_id === selected);
  const index = draft.items.findIndex(value => value.item_id === selected);
  const count = draft.items.filter(value => value.confirmed).length;
  const remember = () => { const value = positions.current.get(selected) ?? [0, 0]; if (mobile) value[tab === "edit" ? 0 : 1] = document.getElementById("pr-main")?.scrollTop ?? 0; else { value[0] = editorRef.current?.scrollTop ?? 0; value[1] = referenceRef.current?.scrollTop ?? 0; } positions.current.set(selected, value); };
  const choose = (id: string) => { remember(); setSelected(id); };
  useEffect(() => { const frame = requestAnimationFrame(() => { const [edit, reference] = positions.current.get(selected) ?? [0, 0]; if (mobile) document.getElementById("pr-main")?.scrollTo({ top: tab === "edit" ? edit : reference, behavior: "instant" }); else { if (editorRef.current) editorRef.current.scrollTop = edit; if (referenceRef.current) referenceRef.current.scrollTop = reference; } }); return () => cancelAnimationFrame(frame); }, [selected, tab, mobile]);
  const change = (patch: Partial<TestSetItem>) => setDraft(previous => ({ ...previous, items: previous.items.map(value => value.item_id === selected ? { ...value, ...patch, confirmed: false } : value) }));
  const next = () => choose(draft.items[(index + 1) % draft.items.length]?.item_id ?? "");
  const saveConfirm = async () => { if (!item || !valid(item)) return; try { batchSave.reset(); const result = await itemSave.mutateAsync({ value: draft, ids: [selected] }); const remaining = result.items.slice(index + 1).concat(result.items.slice(0, index)).find(value => !value.confirmed); if (remaining) choose(remaining.item_id); } catch { /* 保存の案内に残す。 */ } };
  const batch = async () => { const items = draft.items.filter(value => checked.includes(value.item_id)); if (!items.length) return; if (items.some(value => !valid(value))) { toast.error(t("evaluation.testsets.invalid")); return; } if (await confirm({ title: t("evaluation.testsets.batchTitle", { count: items.length }), description: t("evaluation.testsets.batchHelp"), confirmLabel: t("common.confirm"), tone: "info" })) { try { itemSave.reset(); await batchSave.mutateAsync({ value: draft, ids: items.map(value => value.item_id) }); setChecked([]); } catch { /* 帯の直下の案内に残す。 */ } } };
  const remove = async () => { if (!item || !(await confirm({ title: t("evaluation.testsets.deleteTitle"), description: t("evaluation.testsets.deleteHelp"), confirmLabel: t("common.delete") }))) return; const items = draft.items.filter(value => value.item_id !== selected); setDraft({ ...draft, items }); setChecked(values => values.filter(value => value !== selected)); choose(items[Math.min(index, items.length - 1)]?.item_id ?? ""); };
  const download = async () => { setDownloading(true); try { saveDownloadedFile(await testsetApi.download(baseline)); } catch (error) { toast.error(apiErrorMessage(error, t("evaluation.testsets.downloadError"))); } finally { setDownloading(false); } };
  return <>
    <PageHeader wide title={draft.name} subtitle={t("evaluation.testsets.progress", { confirmed: count, total: draft.items.length, pending: draft.items.length - count })} back={{ label: t("common.backToList"), onClick: async () => { if (await guard()) onClose(); } }} actions={[
      { id: "export", kind: "utility", label: t("evaluation.testsets.download"), icon: Download, loading: downloading, disabled: dirty || !count || save.isPending, onClick: () => void download() },
      { id: "run", kind: "utility", label: t("evaluation.testsets.run", { count }), icon: Play, disabled: dirty || !count || save.isPending, onClick: onEvaluate },
    ]} />
    <PageBody wide>
      {loadNotice}
      <div className="grid gap-2" data-testid="testset-toolbar">
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="w-full min-w-0 sm:w-auto">
            <TextField width="md" id="testset-draft-name" required label={t("evaluation.testsets.name")} value={draft.name} maxLength={200} disabled={save.isPending} onChange={event => setDraft({ ...draft, name: event.target.value })} />
          </div>
          <div className="flex w-full min-w-0 flex-wrap items-end gap-2 sm:w-auto">
            <SearchableMultiSelect width="md" id="testset-batch-picker" label={t("evaluation.testsets.select")} value={checked} disabled={save.isPending} options={draft.items.map((value, i) => ({ value: value.item_id, label: `${i + 1}. ${value.question || t("evaluation.testsets.missingQuestion")}` }))} onValueChange={setChecked} />
            <Button variant="secondary" icon={Check} disabled={!checked.length || save.isPending} onClick={() => void batch()}>{t("evaluation.testsets.batch")}</Button>
            <span className="pb-2 text-xs tabular-nums text-fg-muted">{t("evaluation.testsets.selected", { count: checked.length })}</span>
          </div>
        </div>
        <OperationErrorBanner error={batchSave.isError ? batchSave.error : null} operation={t("evaluation.testsets.batchError")} testId="testset-batch-error" />
        <p className="text-xs text-fg-muted"><MessageText text={t("evaluation.testsets.pendingHelp")} /></p>
      </div>
      <div className="testset-mobile-tools"><SearchableSelectField labels={searchableSelectLabels()} width="full" id="testset-item-picker" label={t("evaluation.testsets.itemSelector")} value={selected} onValueChange={choose} options={draft.items.map((value, i) => ({ value: value.item_id, label: `${i + 1}. ${value.question || t("evaluation.testsets.missingQuestion")} · ${t(value.confirmed ? "evaluation.testsets.isConfirmed" : "evaluation.testsets.unconfirmed")}` }))} /><Tabs idPrefix="testset-mobile" ariaLabel={t("evaluation.testsets.itemSelector")} value={tab} onChange={value => { remember(); setTab(value); }} items={[{ id: "edit", label: t("evaluation.testsets.editTab") }, { id: "reference", label: t("evaluation.testsets.referenceTab") }]} /></div>
      <div className="testset-review-workspace" data-testid="testset-editor">
        <aside className="testset-item-nav"><Section title={t("evaluation.testsets.items")}><div className="grid grid-cols-1 gap-3">
          {draft.items.map((value, i) => <div key={value.item_id} className="grid grid-cols-1 gap-1">
            <div className="flex items-start gap-2">
              <input
                type="checkbox"
                aria-label={t("evaluation.testsets.selectItem", { question: value.question || String(i + 1) })}
                checked={checked.includes(value.item_id)}
                disabled={save.isPending}
                onChange={() => setChecked(values => values.includes(value.item_id) ? values.filter(id => id !== value.item_id) : [...values, value.item_id])}
              />
              <Button
                variant={selected === value.item_id ? "secondary" : "ghost"}
                aria-current={selected === value.item_id ? "true" : undefined}
                tooltip={value.question || t("evaluation.testsets.missingQuestion")}
                className="min-w-0 flex-1 justify-start text-left"
                onClick={() => choose(value.item_id)}
              >
                <span>{i + 1}. {value.question || t("evaluation.testsets.missingQuestion")}</span>
              </Button>
            </div>
            <StatusBadge variant={value.confirmed ? "success" : "neutral"} label={t(value.confirmed ? "evaluation.testsets.isConfirmed" : "evaluation.testsets.unconfirmed")} />
          </div>)}
        </div></Section></aside>
        <div ref={editorRef} id="testset-mobile-panel-edit" role={mobile ? "tabpanel" : undefined} aria-labelledby={mobile ? "testset-mobile-tab-edit" : undefined} tabIndex={mobile ? 0 : undefined} className={`testset-editor-pane ${tab === "edit" ? "testset-mobile-active" : ""}`}>
          <Section title={item ? t("evaluation.testsets.itemNo", { count: index + 1 }) : t("evaluation.testsets.noItems")} actions={<Button icon={Plus} variant="secondary" disabled={save.isPending || draft.items.length >= 200} onClick={() => { const value = blankTestSetItem(); setDraft({ ...draft, items: [...draft.items, value] }); choose(value.item_id); }}>{t("evaluation.testsets.add")}</Button>}>
            {item ? <FormGrid columns={1}>
              {item.source_notice ? <Banner severity="warning">{item.source_notice}</Banner> : null}
              <TextareaField width="full" id="testset-question" required label={t("evaluation.testsets.question")} rows={3} maxLength={2000} disabled={save.isPending} value={item.question} onChange={event => change({ question: event.target.value })} />
              <TextareaField width="full" id="testset-standard" required label={t("evaluation.testsets.standard")} helper={t("evaluation.testsets.standardHelp")} rows={7} maxLength={8000} disabled={save.isPending} value={item.standard_answer} onChange={event => change({ standard_answer: event.target.value })} />
              <TextareaField width="full" id="testset-evidence" label={t("evaluation.testsets.evidence")} helper={t("evaluation.testsets.evidenceHelp")} rows={3} disabled={save.isPending} value={item.evidence.join("\n")} onChange={event => change({ evidence: event.target.value.split("\n") })} />
              <Disclosure summary={t("evaluation.testsets.advanced")}><FormGrid columns={1}>
                <TextareaField width="full" id="testset-points" label={t("evaluation.testsets.points")} rows={3} disabled={save.isPending} value={item.required_answer_points.join("\n")} onChange={event => change({ required_answer_points: event.target.value.split("\n") })} />
                <TextField width="md" id="testset-verdict" label={t("evaluation.testsets.verdict")} helper={t("evaluation.testsets.verdictHelp")} maxLength={100} disabled={save.isPending} value={item.expected_verdict} onChange={event => change({ expected_verdict: event.target.value })} />
                <TextField width="md" id="testset-group" label={t("evaluation.testsets.group")} maxLength={100} disabled={save.isPending} value={item.group} onChange={event => change({ group: event.target.value })} />
              </FormGrid></Disclosure>
            </FormGrid> : null}
            <SaveErrorBanner testId="testset-save-error" message={itemSave.isError ? apiErrorMessage(itemSave.error, t("evaluation.testsets.saveError")) : null} attemptKey={itemSave.submittedAt} />
            <FormActionBar ariaLabel={t("evaluation.testsets.save")} status={<FormStatus tone={save.isPending ? "info" : itemSave.isError ? "danger" : dirty ? "warning" : "success"} message={t(save.isPending ? "evaluation.testsets.saveState.saving" : itemSave.isError ? "evaluation.testsets.saveState.failed" : dirty ? "evaluation.testsets.saveState.unsaved" : "evaluation.testsets.saveState.saved")} />} primaryActions={[{ id: "confirm", label: t("evaluation.testsets.confirmItem"), icon: Check, loading: save.isPending, disabled: !item || !valid(item) || !draft.name.trim(), onClick: () => void saveConfirm() }]} secondaryActions={[{ id: "save", label: t("evaluation.testsets.save"), icon: Save, disabled: save.isPending || !dirty || !draft.name.trim(), onClick: () => { batchSave.reset(); itemSave.mutate({ value: draft }); } }]} />
            {item ? <div className="mt-4 flex flex-wrap gap-2"><Button variant="ghost" icon={ChevronLeft} disabled={save.isPending || index <= 0} onClick={() => choose(draft.items[index - 1].item_id)}>{t("evaluation.testsets.previous")}</Button><Button variant="ghost" icon={ChevronRight} disabled={save.isPending || draft.items.length < 2} onClick={next}>{t("evaluation.testsets.skip")}</Button><Button variant="ghost" icon={Trash2} disabled={save.isPending} onClick={() => void remove()}>{t("evaluation.testsets.deleteItem")}</Button></div> : null}
          </Section>
        </div>
        <aside ref={referenceRef} id="testset-mobile-panel-reference" role={mobile ? "tabpanel" : undefined} aria-labelledby={mobile ? "testset-mobile-tab-reference" : undefined} tabIndex={mobile ? 0 : undefined} className={`testset-reference-pane ${tab === "reference" ? "testset-mobile-active" : ""}`}><Section title={t("evaluation.testsets.reference")} description={t("evaluation.testsets.referenceHelp")}>
          <div className="grid gap-4"><AnswerPlainText text={item?.reference_answer || t("evaluation.testsets.noReference")} />
          <Button variant="secondary" icon={FolderOpen} disabled={!item?.reference_answer || save.isPending} onClick={() => { if (item) change({ standard_answer: item.reference_answer }); setTab("edit"); }}>{t("evaluation.testsets.adopt")}</Button>
          {item?.reference_evidence.map((entry, i) => <AnswerPlainText key={i} text={[entry.file_name, entry.text ?? entry.content].filter(Boolean).map(String).join("\n")} />)}
          {item ? <Disclosure summary={t("evaluation.testsets.original")}><AnswerPlainText text={[item.original.question, item.original.standard_answer, ...item.original.evidence].join("\n")} /></Disclosure> : null}</div>
        </Section></aside>
      </div>
    </PageBody>
  </>;
}
