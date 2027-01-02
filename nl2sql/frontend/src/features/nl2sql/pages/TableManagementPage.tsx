import { WarningsBanner } from "@/components/WarningsBanner";
import {
  useWorkspaceState,
  useResetExecutionConsent,
  useTransientDraftGuard,
} from "@production-ready/system-settings/sql-screens/components/WorkspaceState";
import { Fragment, useEffect, useRef, useState } from "react";
import { Eye, Table2, Upload } from "lucide-react";

import {
  CodeBlock,
  Button,
  StatusBadge,
  ClearActionButton,
  ProcessingIndicator,
  ExecutionConfirmationField,
  FormGrid,
  TextField,
  ListScrollRegion,
} from "@production-ready/ui";

import { FileDropzone } from "@production-ready/system-settings";
import { apiGet, apiPost } from "@/lib/api";
import { t } from "@/lib/i18n";
import { CORE_TABULAR_FILE_FORMATS } from "@/lib/tabular-file-formats";
import { DbAdminErrorNotice, fileToBase64 } from "../components/DbAdminShared";
import { QueryResultTable } from "@production-ready/system-settings/sql-screens/components/QueryResultTable";
import { DbObjectManagementPage } from "../components/DbObjectManagementPage";
import {
  DbObjectPanelHeader,
  DbObjectStepIndicator,
  formatDbObjectName,
  parseDbAdminObjectTarget,
} from "../components/DbObjectManagementShared";
import { DbObjectName } from "@production-ready/system-settings/sql-screens/components/DbObjectName";
import type { DbAdminImportTabularData, DbAdminObjectDetail } from "../types";
import { SchemaSyncNotice } from "../components/SchemaRefreshFeedback";
import { useDbObjectManagement } from "../useDbObjectManagement";
import type { MutationSchemaSync } from "../useMutationSchemaSync";
import { listScrollLabel } from "@production-ready/system-settings/sql-screens/lib/pagination-labels";

const TABLES_PATH = "/api/nl2sql/db-admin/tables";

type ImportStep = "file" | "execute";

const IMPORT_MODE_LABEL_KEYS: Record<string, string> = {
  create: "tableMgmt.importWizard.mode.create",
  replace: "tableMgmt.importWizard.mode.replace",
  append: "tableMgmt.importWizard.mode.append",
  truncate: "tableMgmt.importWizard.mode.truncate",
};

function importModeLabel(mode: string) {
  const key = IMPORT_MODE_LABEL_KEYS[mode];
  return key ? t(key) : mode;
}

function ImportResultPanel({ result }: { result: DbAdminImportTabularData }) {
  return (
    <section
      className="grid gap-block text-sm"
      aria-label={t(result.preview ? "tableMgmt.importWizard.previewResult" : "tableMgmt.importWizard.result")}
      data-testid="table-import-result-panel"
    >
      <div className="flex flex-wrap items-center gap-action">
        <DbObjectName
          object={{ owner: result.owner, name: result.table_name, qualified_name: result.qualified_name }}
          size="sm"
          data-testid="table-import-result-table-name"
        />
        {/* 実行の状態・モードは API の内部値（executed / create）を出さず、文言で出す（#935）。 */}
        <StatusBadge
          variant={result.executed ? "success" : "warning"}
          label={t(result.preview ? "tableMgmt.importWizard.previewResult" : result.executed ? "dbAdmin.result.summary.executed" : "dbAdmin.result.summary.notExecuted")}
        />
        <StatusBadge icon={false} variant="info" label={t("tableMgmt.importWizard.rows", { count: result.row_count })} />
        <StatusBadge icon={false} variant="neutral" label={importModeLabel(result.mode)} />
      </div>
      <WarningsBanner warnings={result.warnings} />
      <CodeBlock language="sql" label={t("common.sqlText")}>{`${result.ddl}\n\n${result.insert_sql}`}</CodeBlock>
      {result.sample_rows.length > 0 && (
        <QueryResultTable
          results={{
            columns: Object.keys(result.sample_rows[0] ?? {}),
            rows: result.sample_rows,
            total: result.sample_rows.length,
          }}
          name={t("queryResults.name.importPreview")}
          csvFilePrefix="nl2sql-table-import-preview"
          testId="table-import-preview"
        />
      )}
    </section>
  );
}

type ImportColumnEdit = { name: string; type: string };
/** key は見出しから自動で付けた列名（API の `default_column_name`）。 */
type ImportColumnEdits = Record<string, ImportColumnEdit>;

/** 列名の形と重複の誤り（backend も同じ条件で確かめる）。 */
function importColumnNameErrors(edits: ImportColumnEdits): Record<string, string> {
  const names = Object.values(edits).map((edit) => edit.name.trim().toUpperCase());
  const errors: Record<string, string> = {};
  for (const [key, edit] of Object.entries(edits)) {
    const name = edit.name.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(name)) errors[key] = t("tableMgmt.importWizard.columnNameInvalid");
    else if (names.filter((other) => other === name).length > 1) errors[key] = t("tableMgmt.importWizard.columnNameDuplicate");
  }
  return errors;
}

/** 画面の列名と型が、直前のプレビューの結果と同じか（違えば実行させない）。 */
function importColumnsPreviewed(result: DbAdminImportTabularData | null, edits: ImportColumnEdits): boolean {
  return Boolean(result?.columns.every((column) => {
    const edit = edits[column.default_column_name];
    return edit?.name === column.column_name && edit.type === column.data_type;
  }));
}

function ImportWizard({
  table,
  sheet,
  filename,
  fileResetSignal,
  fileReady,
  result,
  step,
  confirmation,
  loading,
  previewing,
  canClear,
  error,
  schemaSync,
  pageSchemaSyncOwnsProgress,
  onTableChange,
  onSheetChange,
  onFilePick,
  onFileClear,
  onClear,
  onExecute,
  onPreview,
  columnEdits,
  onColumnEdit,
  onConfirmationChange,
  onReturnToList,
}: {
  table: string;
  sheet: string;
  filename: string;
  fileResetSignal: number;
  fileReady: boolean;
  result: DbAdminImportTabularData | null;
  step: ImportStep;
  confirmation: string;
  loading: boolean;
  previewing: boolean;
  canClear: boolean;
  error: unknown;
  schemaSync: MutationSchemaSync;
  /** ページの先頭の案内が進行を出している（取込の画面に同じ進行を重ねない）。 */
  pageSchemaSyncOwnsProgress: boolean;
  onTableChange: (value: string) => void;
  onSheetChange: (value: string) => void;
  onFilePick: (file: File | undefined) => void;
  onFileClear: () => void;
  onClear: () => void;
  onExecute: () => void;
  onPreview: () => void;
  columnEdits: ImportColumnEdits;
  onColumnEdit: (column: string, edit: Partial<ImportColumnEdit>) => void;
  onConfirmationChange: (value: string) => void;
  onReturnToList: () => void;
}) {
  const steps: Array<{ id: ImportStep; label: string }> = [
    { id: "file", label: t("tableMgmt.importWizard.stepFile") },
    { id: "execute", label: t("tableMgmt.importWizard.stepExecute") },
  ];
  const activeIndex = steps.findIndex((item) => item.id === step);
  const isConfirmed = confirmation.trim() === "ADMIN_EXECUTE";
  const lowerFilename = filename.trim().toLowerCase();
  const sheetRequired = lowerFilename ? !lowerFilename.endsWith(".csv") : true;
  const nameErrors = importColumnNameErrors(columnEdits);
  const canExecute =
    Boolean(table.trim()) &&
    fileReady &&
    (!sheetRequired || Boolean(sheet.trim())) &&
    isConfirmed && Boolean(result) &&
    importColumnsPreviewed(result, columnEdits);

  return (
    <div className="grid gap-block">
      <DbObjectPanelHeader
        icon={Upload}
        title={t("dataTools.dbAdmin.importTitle")}
      />

      <DbObjectStepIndicator
        steps={steps.map((item) => item.label)}
        activeIndex={activeIndex}
        ariaLabel={t("tableMgmt.importWizard.steps")}
        dataTestId="table-import-steps"
      />

      {/* フォームの本文は FormGrid（最大 60rem・置き場所 42rem 以上で 2 列。#1891）。表名・シート名は名前なので md。 */}
      <FormGrid>
        <TextField
          id="table-import-table-name"
          label={t("dataTools.dbAdmin.tableName")}
          required
          value={table}
          disabled={loading}
          onValueChange={onTableChange}
          placeholder="IMPORTED_ORDERS"
          width="md"
          className="min-w-0"
        />
        <TextField
          id="table-import-sheet-name"
          label={t("dataTools.dbAdmin.sheet")}
          required={sheetRequired}
          value={sheet}
          disabled={loading}
          onValueChange={onSheetChange}
          placeholder="Sheet1"
          width="md"
          className="min-w-0"
        />
      </FormGrid>
      <FileDropzone
        label={t("dataTools.dbAdmin.file")}
        accept={CORE_TABULAR_FILE_FORMATS.accept}
        selectedText={filename}
        formatLabel={CORE_TABULAR_FILE_FORMATS.formatLabel}
        resetSignal={fileResetSignal}
        required
        clearAriaLabel={t("tableMgmt.importWizard.clearFile")}
        icon="spreadsheet"
        dataTestId="table-import-file-field"
        disabled={loading}
        onFiles={([file]) => onFilePick(file)}
        onClear={onFileClear}
      />

      <div className="grid gap-block">
        <Button type="button" icon={Eye} onClick={onPreview} loading={loading}
          disabled={!table.trim() || !fileReady || (sheetRequired && !sheet.trim()) || Object.keys(nameErrors).length > 0}
          data-testid="table-import-preview-button">
          {t("tableMgmt.importWizard.preview")}
        </Button>
        {result && !result.executed && (
          // 取り込むファイルの列の数だけ欄が増えるので、高い行の一覧の高さで止める（上限の無いフォームの繰り返し。#4636）。
          <div className="grid gap-block">
          <p className="text-xs text-fg-muted">{t("tableMgmt.importWizard.columnsHint")}</p>
          <ListScrollRegion size="card" label={listScrollLabel(t("tableMgmt.importWizard.columnsLabel"))} testId="table-import-columns">
          <FormGrid>
            {result.columns.map((column) => {
              const key = column.default_column_name;
              return (
                <Fragment key={key}>
                  <TextField id={`table-import-column-name-${key}`}
                    label={t("tableMgmt.importWizard.columnName", { header: column.source_name })}
                    value={columnEdits[key]?.name ?? column.column_name}
                    disabled={loading} width="md" error={nameErrors[key]}
                    onValueChange={(name) => onColumnEdit(key, { name })} />
                  <TextField id={`table-import-column-type-${key}`}
                    label={t("tableMgmt.importWizard.columnType", { header: column.source_name })}
                    value={columnEdits[key]?.type ?? column.data_type}
                    disabled={loading} width="md"
                    onValueChange={(type) => onColumnEdit(key, { type })} />
                </Fragment>
              );
            })}
          </FormGrid>
          </ListScrollRegion>
          </div>
        )}
      </div>

      <fieldset
        className="grid gap-block"
        data-testid="table-import-execution-fieldset"
      >
        <legend className="pb-block text-sm font-semibold text-fg">{t("tableMgmt.importWizard.executeTitle")}</legend>
        <ExecutionConfirmationField
          value={confirmation}
          disabled={loading}
          onChange={onConfirmationChange}
          confirmed={isConfirmed}
          placeholder="ADMIN_EXECUTE"
          expectedLabel="ADMIN_EXECUTE"
          helper={t("tableMgmt.importWizard.executeHint")}
          actions={
            <div className="flex min-w-0 flex-wrap items-center gap-action">
              <Button
                type="button"
                variant="danger"
                size="lg"
                className="w-full sm:w-auto"
                loading={loading}
                disabled={!canExecute}
                onClick={onExecute} icon={Upload}>
                <span>{t("dataTools.dbAdmin.import")}</span>
              </Button>
              <ClearActionButton size="lg"
                label={t("dbAdmin.import.actions.clear")}
                className="w-full sm:w-auto"
                disabled={!canClear || loading}
                onClick={onClear}
              />
              <div className="w-full">
                {Boolean(error) && <DbAdminErrorNotice error={error} onReturnToList={onReturnToList} />}
              </div>
            </div>
          }
        />
        {loading ? (
          // 表の作成と行の投入を行うため、行数が多いと数十秒かかる（messaging.md §3.7）。
          <ProcessingIndicator
            active
            label={t(previewing ? "tableMgmt.importWizard.progress.previewing" : "tableMgmt.importWizard.progress.importing")}
            operationKey="table-import"
            placement="action"
            activityIcon="none"
            testId="table-import-processing"
          />
        ) : null}
        {result && <ImportResultPanel result={result} />}
        {/* 取込の後の DB 構造の同期の案内と進行は、取込の結果の直下の 1 か所（#2031）。 */}
        <SchemaSyncNotice
          sync={schemaSync}
          testId="table-import-schema-sync-notice"
          processingTestId="table-import-schema-refresh-processing"
          fallbackProgress={!pageSchemaSyncOwnsProgress}
        />
      </fieldset>
    </div>
  );
}

export function TableManagementPage() {
  // 進行中の操作（出力・削除・取込・正確な件数の取得）の名前。同時に 1 つだけ。
  const [operation, setOperation] = useState("");
  const management = useDbObjectManagement({
    kind: "table",
    collectionPath: TABLES_PATH,
    dropPath: "/api/nl2sql/db-admin/drop-table",
    listErrorKey: "tableMgmt.error.load",
    detailError: t("tableMgmt.error.detail"),
    exportError: t("tableMgmt.error.export"),
    dropSuccess: (name) => t("tableMgmt.drop.success", { name }),
    operation,
    setOperation,
  });
  const { list, selection, selectedName, detailRequest, schemaSync, taskSchemaSync, setOperationError } = management;
  const { detail, setDetail } = detailRequest;
  const [importTable, setImportTable] = useWorkspaceState("importTable", "");
  const [importFilename, setImportFilename] = useState("");
  const [importFileResetSignal, setImportFileResetSignal] = useState(0);
  const [importBase64, setImportBase64] = useState("");
  const [importSheet, setImportSheet] = useState("");
  const [importStep, setImportStep] = useState<ImportStep>("file");
  const [importConfirmation, setImportConfirmation] = useState("");
  const [importResult, setImportResult] = useState<DbAdminImportTabularData | null>(null);
  const [importColumnEdits, setImportColumnEdits] = useState<ImportColumnEdits>({});
  useTransientDraftGuard(Boolean(importBase64) && !importResult?.executed);
  const [importError, setImportError] = useState<unknown>(null);
  // 取込の入力が変わったら、取込の確認語と、開いている削除の確認を戻す。
  useResetExecutionConsent(() => { management.drop.close(); setImportConfirmation(""); }, JSON.stringify([importTable, importBase64, importSheet]));

  // 行数バッジは既定で num_rows 統計(一覧と統一・高速)。正確な件数は明示操作で COUNT(*)。
  const handleExactCount = async (name: string) => {
    setOperation("count");
    setOperationError(null);
    try {
      const target = parseDbAdminObjectTarget(name);
      const params = new URLSearchParams({ include_ddl: "0", exact_count: "1" });
      if (target.owner) params.set("owner", target.owner);
      const full = await apiGet<DbAdminObjectDetail>(
        `${TABLES_PATH}/${encodeURIComponent(target.name)}?${params.toString()}`,
      );
      setDetail((current) =>
        current && formatDbObjectName(current) === target.qualifiedName
          ? { ...current, row_count: full.row_count }
          : current,
      );
    } catch (err) {
      setOperationError({ error: err, summary: t("tableMgmt.error.exactCount") });
    } finally {
      setOperation("");
    }
  };

  // 一覧の行の「正確な件数を取得」は、そのテーブルの詳細を開き、詳細を読み終えてから数える（結果は詳細に出す）。
  const pendingExactCountRef = useRef("");
  useEffect(() => {
    const pending = pendingExactCountRef.current;
    if (!pending || detailRequest.loading || !detail || formatDbObjectName(detail) !== pending) return;
    pendingExactCountRef.current = "";
    void handleExactCount(pending);
  });

  const importReadSequence = useRef(0);
  useEffect(() => {
    return () => { importReadSequence.current += 1; };
  }, []);

  const pickImportFile = async (file: File | undefined) => {
    if (!file) return;
    const sequence = ++importReadSequence.current;
    setImportFilename(file.name);
    setImportConfirmation("");
    setImportBase64("");
    setImportResult(null);
    setImportColumnEdits({});
    setImportError(null);
    taskSchemaSync.reset();
    setImportStep("file");
    try {
      const content = await fileToBase64(file);
      if (sequence === importReadSequence.current) setImportBase64(content);
    } catch {
      if (sequence === importReadSequence.current) setImportError(t("dbAdmin.runner.fileErrorRead"));
    }
  };

  const clearImportFile = () => {
    importReadSequence.current += 1;
    setImportConfirmation("");
    setImportFilename("");
    setImportBase64("");
    setImportResult(null);
    setImportColumnEdits({});
    setImportError(null);
    taskSchemaSync.reset();
    setImportStep("file");
    setImportFileResetSignal((value) => value + 1);
  };

  const canClearImportWizard = Boolean(
    importTable ||
      importSheet ||
      importFilename ||
      importBase64 ||
      importConfirmation ||
      importResult ||
      importError ||
      taskSchemaSync.view
  );

  const clearImportWizard = () => {
    setImportTable("");
    setImportSheet("");
    setImportConfirmation("");
    clearImportFile();
  };

  const importTabular = async (preview = false) => {
    if (
      Boolean(operation) || !importTable.trim() || !importBase64 ||
      (!preview && (importConfirmation.trim() !== "ADMIN_EXECUTE" || !importResult ||
        !importColumnsPreviewed(importResult, importColumnEdits))) ||
      (!importFilename.toLowerCase().endsWith(".csv") && !importSheet.trim())
    ) return;
    setOperation(preview ? "import-preview" : "import-tabular");
    list.setMessage("");
    setImportError(null);
    taskSchemaSync.reset();
    try {
      const result = await apiPost<DbAdminImportTabularData>("/api/nl2sql/db-admin/import-tabular", {
        table_name: importTable,
        content_base64: importBase64,
        filename: importFilename || "upload.csv",
        sheet_name: importSheet,
        mode: "create",
        preview,
        column_types: Object.fromEntries(Object.entries(importColumnEdits).map(([key, edit]) => [key, edit.type])),
        column_names: Object.fromEntries(Object.entries(importColumnEdits).map(([key, edit]) => [key, edit.name])),
        confirmation: preview ? "" : importConfirmation,
        reason: "ui-table-management-import-tabular",
      });
      setImportResult(result);
      setImportColumnEdits(Object.fromEntries(
        result.columns.map((column) => [column.default_column_name, { name: column.column_name, type: column.data_type }])
      ));
      setImportStep("execute");
      if (result.executed && !taskSchemaSync.track(result)) {
        void list.refresh();
      }
    } catch (err) {
      setImportError(err instanceof Error ? err : new Error(t("dataTools.error.import")));
    } finally {
      setOperation("");
    }
  };

  return (
    <DbObjectManagementPage
      management={management}
      icon={Table2}
      labels={{
        title: t("nav.tableManagement"),
        backToList: t("tableMgmt.action.backToList"),
        headerActions: t("tableMgmt.tabs.label"),
        listRegion: t("tableMgmt.workspace.label"),
        detailRegion: t("tableMgmt.detail.label"),
        taskRegion: t("tableMgmt.toolbar.taskPanel"),
        refreshing: t("tableMgmt.workspace.refreshing"),
        retryHint: t("tableMgmt.error.retryHint"),
        list: {
          title: t("tableMgmt.list.title"),
          comment: t("tableMgmt.grid.comment"),
          actions: t("tableMgmt.grid.actions"),
          loading: t("tableMgmt.list.loading"),
          emptyTitle: t("tableMgmt.list.emptyTitle"),
          emptyHint: t("tableMgmt.list.emptyHint"),
          noResultsTitle: t("tableMgmt.list.noResultsTitle"),
          noResultsHint: t("tableMgmt.list.noResultsHint"),
          objectName: t("tableMgmt.grid.tableName"),
          rows: t("tableMgmt.grid.rows"),
          owner: t("tableMgmt.grid.owner"),
          showObject: (name) => t("tableMgmt.grid.showTable", { name }),
        },
        detail: {
          actions: t("tableMgmt.grid.actions"),
          loading: t("tableMgmt.detail.loading"),
          ddlLoading: t("tableMgmt.detail.ddlLoading"),
          tabsLabel: t("tableMgmt.detailTabs.label"),
          columns: t("tableMgmt.detailTabs.columns"),
          ddl: t("tableMgmt.detailTabs.ddl"),
          export: t("tableMgmt.export"),
          exactCount: t("tableMgmt.exactCount"),
          exactCountAria: t("tableMgmt.exactCountAria"),
          drop: t("tableMgmt.grid.drop"),
        },
        dropError: t("tableMgmt.error.drop"),
        drop: {
          title: t("tableMgmt.dropDialog.title"),
          subtitle: t("tableMgmt.dropDialog.subtitle"),
          close: t("tableMgmt.dropDialog.close"),
          target: t("tableMgmt.dropDialog.target"),
          executeTitle: t("tableMgmt.dropDialog.executeTitle"),
          executeHint: t("tableMgmt.dropDialog.executeHint"),
          cancel: t("tableMgmt.dropDialog.cancel"),
          run: t("tableMgmt.drop.run"),
        },
        create: {
          title: t("tableMgmt.create.title"),
          description: t("tableMgmt.create.note"),
          placeholder: t("tableMgmt.create.placeholder"),
          steps: t("tableMgmt.create.steps"),
          stepSql: t("tableMgmt.create.stepSql"),
          stepExecute: t("tableMgmt.create.stepExecute"),
          executeTitle: t("tableMgmt.create.executeTitle"),
        },
      }}
      taskActions={[
        {
          id: "import-table",
          kind: "secondary",
          label: t("dataTools.dbAdmin.importTitle"),
          icon: Upload,
          onClick: () => management.setActiveView("import"),
        },
      ]}
      taskContent={
        <ImportWizard
          table={importTable}
          sheet={importSheet}
          filename={importFilename}
          fileResetSignal={importFileResetSignal}
          fileReady={Boolean(importBase64)}
          result={importResult}
          step={importStep}
          confirmation={importConfirmation}
          loading={operation === "import-tabular" || operation === "import-preview"}
          previewing={operation === "import-preview"}
          canClear={canClearImportWizard}
          error={importError}
          schemaSync={taskSchemaSync}
          pageSchemaSyncOwnsProgress={schemaSync.ownsProgress}
          onTableChange={(value) => {
            setImportTable(value);
            setImportResult(null);
            setImportColumnEdits({});
            setImportError(null);
            taskSchemaSync.reset();
            setImportStep("file");
          }}
          onSheetChange={(value) => {
            setImportSheet(value);
            setImportResult(null);
            setImportColumnEdits({});
            setImportError(null);
            taskSchemaSync.reset();
            setImportStep("file");
          }}
          onFilePick={(file) => void pickImportFile(file)}
          onFileClear={clearImportFile}
          onClear={clearImportWizard}
          onExecute={() => void importTabular()}
          onPreview={() => void importTabular(true)}
          columnEdits={importColumnEdits}
          onColumnEdit={(column, edit) => setImportColumnEdits((current) => ({
            ...current,
            [column]: { ...current[column], ...edit },
          }))}
          onConfirmationChange={(value) => {
            setImportConfirmation(value);
            setImportError(null);
            if (value.trim()) setImportStep("execute");
          }}
          onReturnToList={management.returnToList}
        />
      }
      rowActions={(name) => [
        {
          id: "exact-count",
          label: t("tableMgmt.exactCount"),
          ariaLabel: t("tableMgmt.exactCountAria"),
          onSelect: () => {
            pendingExactCountRef.current = name;
            if (name === selectedName) void handleExactCount(name);
            else selection.select(name);
          },
        },
      ]}
      exactCount={{ running: operation === "count", onSelect: (name) => void handleExactCount(name) }}
    />
  );
}
