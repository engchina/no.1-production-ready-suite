import { Save, Sparkles } from "lucide-react";
import { useState } from "react";

import {
  Banner,
  Button,
  Disclosure,
  FieldError,
  FieldLabel,
  FormGrid,
  FormStatus,
  ListScrollRegion,
  ProcessingIndicator,
  SearchableSelectField,
  TextareaField,
  TextField,
  ToggleChip,
  toast,
} from "@production-ready/ui";

import { OperationErrorBanner } from "@/components/OperationErrorBanner";
import {
  api,
  ApiError,
  type SupportGuideContent,
  type SupportGuideProcessItem,
  type SupportGuideProcessRow,
  type SupportGuideProcessWorkbookData,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import { confirmPendingLeave, useLeaveGuard } from "@/lib/leave-guard";
import { listScrollLabel } from "@/lib/pagination-labels";
import { useCreateSupportGuides } from "@/lib/queries";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";

import { SupportGuideContentView } from "./SupportGuideContentView";
import { SupportGuideEditor, SupportGuideHeader } from "./SupportGuideEditor";

type Source = "text" | "excel" | "manual";
type Draft = { content: SupportGuideContent; notes: string[] };

/**
 * 新しい業務ガイド（#7229）。文章か Excel から AI で下書きを作るか、自分で入力する。
 * 下書きが 1 件なら、そのまま編集画面で確かめて保存する。
 */
export function SupportGuideCreate({
  searchAnswerProfileId,
  onClose,
}: {
  searchAnswerProfileId: string;
  onClose: () => void;
}) {
  const [source, setSource] = useState<Source>("text");
  const [draft, setDraft] = useState<Draft | null>(null);
  if (draft) {
    return (
      <SupportGuideEditor
        searchAnswerProfileId={searchAnswerProfileId}
        guideId={null}
        initial={draft}
        onClose={onClose}
      />
    );
  }
  const chooser = (
    <div className="flex flex-wrap gap-2" role="group" aria-label={t("supportGuides.create.source")}>
      {(["text", "excel", "manual"] as const).map((item) => (
        <ToggleChip
          key={item}
          selected={source === item}
          onClick={async () => {
            if (item !== source && (await confirmPendingLeave())) setSource(item);
          }}
        >
          {t(`supportGuides.create.${item}`)}
        </ToggleChip>
      ))}
    </div>
  );
  if (source === "manual") {
    return (
      <SupportGuideEditor
        searchAnswerProfileId={searchAnswerProfileId}
        guideId={null}
        chooser={chooser}
        onClose={onClose}
      />
    );
  }
  return (
    <SupportGuideDraftSource
      // 作り方を替えたら入力を作り直す。
      key={source}
      source={source}
      chooser={chooser}
      searchAnswerProfileId={searchAnswerProfileId}
      onDraft={setDraft}
      onClose={onClose}
    />
  );
}

function SupportGuideDraftSource({
  source,
  chooser,
  searchAnswerProfileId,
  onDraft,
  onClose,
}: {
  source: "text" | "excel";
  chooser: React.ReactNode;
  searchAnswerProfileId: string;
  onDraft: (draft: Draft) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [workbook, setWorkbook] = useState<SupportGuideProcessWorkbookData | null>(null);
  const [sheet, setSheet] = useState("");
  const [processColumn, setProcessColumn] = useState("");
  const [questionColumn, setQuestionColumn] = useState("");
  const [startRow, setStartRow] = useState("2");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"reading" | "drafting" | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [readResult, setReadResult] = useState<SupportGuideProcessWorkbookData | null>(null);
  const [items, setItems] = useState<SupportGuideProcessItem[] | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [saveError, setSaveError] = useState<unknown>(null);
  const create = useCreateSupportGuides(searchAnswerProfileId);
  const working = busy !== null || create.isPending;
  const confirmLeave = useLeaveGuard(Boolean(text.trim() || file || items), working);

  const currentSheet = workbook?.sheets.find((item) => item.name === sheet) ?? null;
  const columns = (currentSheet?.columns ?? []).map((column) => ({
    value: String(column.index),
    label: column.header
      ? t("supportGuides.create.columnLabel", { letter: column.letter, header: column.header })
      : column.letter,
  }));

  const clearResult = () => {
    setItems(null);
    setReadResult(null);
    setRequestError(null);
    setSaveError(null);
  };

  const readFile = async (next: File | null) => {
    setFile(next);
    setWorkbook(null);
    setProcessColumn("");
    setQuestionColumn("");
    setErrors({});
    clearResult();
    if (!next) return;
    setBusy("reading");
    try {
      const data = await api.readSupportGuideProcessWorkbook(searchAnswerProfileId, next);
      setWorkbook(data);
      setSheet(data.sheets[0]?.name ?? "");
    } catch (error) {
      setRequestError(error instanceof ApiError ? error.message : t("supportGuides.create.readError"));
    } finally {
      setBusy(null);
    }
  };

  const validate = (): Record<string, string> => {
    const required = (field: string) => t("supportGuides.check.required", { field });
    if (source === "text") return text.trim() ? {} : { text: required(t("supportGuides.create.process")) };
    if (!workbook) return { file: t("supportGuides.create.fileRequired") };
    const found: Record<string, string> = {};
    if (!processColumn) found.process = required(t("supportGuides.create.processColumn"));
    const start = Number(startRow);
    if (!Number.isInteger(start) || start < 2) found.start = t("supportGuides.create.startRowInvalid");
    return found;
  };

  /** 下書きにする行と、読めなかった行があるか。 */
  const loadRows = async (): Promise<{ rows: SupportGuideProcessRow[]; partial: boolean }> => {
    if (source === "text" || !file) {
      return { rows: [{ row: 1, question: "", process: text.trim() }], partial: false };
    }
    const data = await api.readSupportGuideProcessWorkbook(searchAnswerProfileId, file, {
      sheet,
      process_column: Number(processColumn),
      question_column: questionColumn ? Number(questionColumn) : null,
      start_row: Number(startRow),
    });
    const partial = data.issues.length > 0 || data.truncated;
    if (partial) setReadResult(data);
    return { rows: data.rows, partial };
  };

  const runDraft = async () => {
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    clearResult();
    setBusy("drafting");
    try {
      const { rows, partial } = await loadRows();
      if (rows.length === 0) {
        setRequestError(t("supportGuides.create.noRows"));
        return;
      }
      const data = await api.previewSupportGuideProcessImport(searchAnswerProfileId, rows);
      // 読めなかった行があるときは、その案内を残すために 1 件でも一覧に出す。
      const only = data.items.length === 1 && !partial ? data.items[0] : null;
      if (only?.content) {
        onDraft({ content: only.content, notes: only.notes });
        return;
      }
      setItems(data.items);
      setSelected(new Set(data.items.filter((item) => item.content).map((item) => item.row)));
    } catch (error) {
      setRequestError(error instanceof ApiError ? error.message : t("supportGuides.create.draftError"));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    const drafts = (items ?? []).flatMap((item) =>
      item.content && selected.has(item.row) ? [{ row: item.row, content: item.content }] : [],
    );
    setSaveError(null);
    const { created, error } = await create.mutateAsync(drafts);
    if (error) {
      // 作れた分は一覧から外し、残りだけをもう一度保存できるようにする。
      setItems((current) => (current ?? []).filter((item) => !created.includes(item.row)));
      setSelected((current) => new Set([...current].filter((row) => !created.includes(row))));
      setSaveError(error);
      return;
    }
    toast.success(t("supportGuides.create.saved", { count: created.length }));
    onClose();
  };

  return (
    <section className="min-w-0 space-y-5" aria-labelledby="support-guide-editor-title" data-testid="support-guide-create">
      <SupportGuideHeader
        title={t("supportGuides.editor.newTitle")}
        onBack={async () => {
          if (await confirmLeave()) onClose();
        }}
      />
      {chooser}
      <FormGrid columns={1}>
        {source === "text" ? (
          <TextareaField
            id="support-guide-create-text"
            label={t("supportGuides.create.process")}
            placeholder={t("supportGuides.create.processPlaceholder")}
            width="full"
            rows={10}
            maxLength={8000}
            required
            value={text}
            error={errors.text}
            disabled={working}
            onChange={(event) => {
              setText(event.target.value);
              setErrors({});
            }}
          />
        ) : (
          <>
            <div className="space-y-1.5">
              <FieldLabel
                htmlFor="support-guide-create-file"
                label={t("supportGuides.create.file")}
                required
                className="block"
              />
              <input
                id="support-guide-create-file"
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                aria-required
                aria-invalid={errors.file ? true : undefined}
                aria-describedby={errors.file ? "support-guide-create-file-error" : undefined}
                disabled={working}
                onChange={(event) => void readFile(event.target.files?.[0] ?? null)}
                className="block w-full text-sm text-fg file:mr-3 file:rounded-md file:border file:border-border-control file:bg-surface file:px-3 file:py-1.5 file:text-sm"
              />
              <FieldError id="support-guide-create-file-error" message={errors.file} />
            </div>
            {workbook ? (
              <>
                {workbook.sheets.length > 1 ? (
                  <SearchableSelectField
                    labels={searchableSelectLabels()}
                    id="support-guide-create-sheet"
                    label={t("supportGuides.create.sheet")}
                    width="md"
                    required
                    value={sheet}
                    options={workbook.sheets.map((item) => ({
                      value: item.name,
                      label: t("supportGuides.create.sheetLabel", { name: item.name, count: item.row_count }),
                    }))}
                    disabled={working}
                    onValueChange={(value) => {
                      setSheet(value);
                      setProcessColumn("");
                      setQuestionColumn("");
                    }}
                  />
                ) : null}
                <SearchableSelectField
                  labels={searchableSelectLabels()}
                  id="support-guide-create-process-column"
                  label={t("supportGuides.create.processColumn")}
                  width="md"
                  required
                  value={processColumn}
                  placeholder={t("supportGuides.create.columnPlaceholder")}
                  options={columns}
                  error={errors.process}
                  disabled={working}
                  onValueChange={(value) => {
                    setProcessColumn(value);
                    setErrors({});
                  }}
                />
                <SearchableSelectField
                  labels={searchableSelectLabels()}
                  id="support-guide-create-question-column"
                  label={t("supportGuides.create.questionColumn")}
                  width="md"
                  value={questionColumn}
                  options={[{ value: "", label: t("supportGuides.create.noColumn") }, ...columns]}
                  disabled={working}
                  onValueChange={setQuestionColumn}
                />
                {/* 1 回で作れる行の数を超えるシートだけ、続きの行を選べるようにする。 */}
                {(currentSheet?.row_count ?? 0) > workbook.max_rows ? (
                  <TextField
                    id="support-guide-create-start-row"
                    label={t("supportGuides.create.startRow")}
                    helper={t("supportGuides.create.startRowHelper", { max: workbook.max_rows })}
                    type="number"
                    inputMode="numeric"
                    min={2}
                    width="xs"
                    value={startRow}
                    error={errors.start}
                    disabled={working}
                    onChange={(event) => setStartRow(event.target.value)}
                  />
                ) : null}
              </>
            ) : null}
          </>
        )}
      </FormGrid>
      <Button
        icon={Sparkles}
        variant={items ? "secondary" : "primary"}
        className="w-full sm:w-auto"
        loading={busy === "drafting"}
        disabled={working && busy !== "drafting"}
        onClick={() => void runDraft()}
      >
        {t("supportGuides.create.draft")}
      </Button>
      <div aria-live="polite" className="space-y-3" data-testid="support-guide-create-result">
        {requestError ? <FormStatus tone="danger" message={requestError} /> : null}
        {busy ? (
          <ProcessingIndicator
            active
            label={t(`supportGuides.create.${busy}`)}
            operationKey={`support-guide-create-${busy}`}
            placement="action"
            activityIcon="none"
          />
        ) : null}
        {readResult ? (
          <Banner severity="warning">
            <ul className="list-inside list-disc space-y-1">
              {readResult.truncated && readResult.next_start_row ? (
                <li>
                  {t("supportGuides.create.truncated", {
                    max: readResult.max_rows,
                    next: readResult.next_start_row,
                  })}
                </li>
              ) : null}
              {readResult.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          </Banner>
        ) : null}
        {items ? (
          <>
            <ListScrollRegion size="card" label={listScrollLabel(t("supportGuides.create.listLabel"))}>
              <ul className="space-y-2">
                {items.map((item) => (
                  <DraftItem
                    key={item.row}
                    item={item}
                    selected={selected.has(item.row)}
                    disabled={working}
                    onSelect={(checked) =>
                      setSelected((current) => {
                        const next = new Set(current);
                        if (checked) next.add(item.row);
                        else next.delete(item.row);
                        return next;
                      })
                    }
                  />
                ))}
              </ul>
            </ListScrollRegion>
            {items.some((item) => item.content) ? (
              <Button
                icon={Save}
                className="w-full sm:w-auto"
                loading={create.isPending}
                disabled={selected.size === 0 || busy !== null}
                onClick={() => void save()}
              >
                {t("supportGuides.create.save", { count: selected.size })}
              </Button>
            ) : null}
            <OperationErrorBanner
              error={saveError}
              operation={t("supportGuides.create.saveError")}
              testId="support-guide-create-save-error"
            />
          </>
        ) : null}
      </div>
    </section>
  );
}

/** AI が作った下書き 1 件（選ぶ・直すところ・内容）。作れなかった行は選べない。 */
function DraftItem({
  item,
  selected,
  disabled,
  onSelect,
}: {
  item: SupportGuideProcessItem;
  selected: boolean;
  disabled: boolean;
  onSelect: (checked: boolean) => void;
}) {
  return (
    <li
      className="min-w-0 space-y-2 rounded-md border border-border p-3"
      data-testid={`support-guide-create-item-${item.row}`}
    >
      {item.content ? (
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-fg">
          <input
            type="checkbox"
            className="h-4 w-4 rounded-sm border-border accent-accent-emphasis"
            checked={selected}
            disabled={disabled}
            onChange={(event) => onSelect(event.target.checked)}
          />
          <span className="min-w-0 break-words">
            {t("supportGuides.create.rowTitle", { row: item.row, title: item.content.title })}
          </span>
        </label>
      ) : (
        <p className="text-sm font-medium text-fg">{t("supportGuides.create.row", { row: item.row })}</p>
      )}
      {item.notes.length > 0 ? (
        <ul className="list-inside list-disc space-y-1 text-sm text-warning-fg">
          {item.notes.map((note) => (
            <li key={note} className="break-words">
              {note}
            </li>
          ))}
        </ul>
      ) : null}
      {item.content ? (
        <Disclosure size="sm" variant="plain" summary={t("supportGuides.create.content")}>
          <SupportGuideContentView content={item.content} />
        </Disclosure>
      ) : null}
    </li>
  );
}
