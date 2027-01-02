import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, RefreshCw, type LucideIcon } from "lucide-react";

import {
  apiErrorMessage,
  Button,
  DEFAULT_PAGE_SIZE,
  EmptyState,
  toast,
  type DataTableColumn,
  type DataTableSort,
  ListToolbar,
  PageHeader,
  PageBody,
  ProcessingIndicator,
  PagedDataTable,
  useConfirm,
} from "@production-ready/ui";

import { OperationErrorBanner, PageNotice } from "@production-ready/system-settings/sql-screens/components/page-notice";
import { FileDropzone } from "@production-ready/system-settings";
import { apiFetch, apiGet, isAbortError } from "@/lib/api";
import { t } from "@/lib/i18n";
import { listCountLabels, listScrollLabel } from "@production-ready/system-settings/sql-screens/lib/pagination-labels";
import { useWorkspacePaging } from "@/lib/use-workspace-paging";
import { LEARNING_MATERIAL_MAX_BYTES, XLSX_TEMPLATE_FILE_FORMATS } from "@/lib/tabular-file-formats";
import { downloadBlob } from "./DbAdminShared";
import { DbManagementLoadingSkeleton, DbObjectManagementPanelShell, DbObjectPanelHeader } from "./DbObjectManagementShared";
import type { LegacyLearningMaterialData } from "../types";

const MATERIAL_PATH = "/api/nl2sql/legacy-learning-material";

/** 「用語・同義語」と「共通ルール」で違うもの（項目・path・文言・表の列）。 */
export interface LearningMaterial<Row> {
  /** 取込（`/<resource>/import`）と書き出し（`/<resource>/export.xlsx`）の path とファイル名。 */
  resource: "terms" | "rules";
  /** 応答からこの画面の行を取り出す（module の関数を渡す）。 */
  rowsOf: (data: LegacyLearningMaterialData) => Row[];
  icon: LucideIcon;
  idPrefix: string;
  panelId: string;
  fileTestId: string;
  /**
   * 書き出し中の書き出しのボタンを、`loading` に加えて `disabled` にもする。フォーカスがボタンから外れる（buttons.md §8 と違う）が、
   * 1 つにまとめる前の「用語・同義語」の動きをそのまま残している（#7781）。
   */
  disableExportWhileExporting?: boolean;
  text: {
    title: string;
    subtitle: string;
    panelTitle: string;
    hint: string;
    workspace: string;
    loading: string;
    import: string;
    export: string;
    unavailableTitle: string;
    unavailableHint: string;
    loadError: string;
    importError: string;
    exportError: string;
    confirmTitle: string;
    confirmDescription: (count: number, filename: string) => string;
    confirmDescriptionUnknown: (filename: string) => string;
    confirmLabel: string;
    imported: (count: number) => string;
  };
  table: LearningMaterialTable<Row>;
}

interface LearningMaterialTable<Row> {
  idPrefix: string;
  /** ページ番号・表示件数・並べ替えを残す作業状態の項目。 */
  pagingField: string;
  /** 見出しで並べ替える列と既定の並び（並べ替えない一覧は渡さない）。 */
  sortKeys?: readonly string[];
  defaultSort?: DataTableSort;
  columns: DataTableColumn<Row & { number: number }>[];
  empty: string;
  emptyHint: string;
  scrollLabel: string;
  paginationLabel: string;
}

/**
 * 読み込み・取込・書き出しと、その失敗の状態。
 *
 * TanStack Query は使わない（#7781）: 再取得の途中で画面を離れると前の内容で成功として終わる（「更新しました」を誤って出す）、
 * 再取得の間も前の失敗が残る、StrictMode で初回に 2 回読む、の 3 つが今の動きと違い、合わせる処理の方が増える。
 */
function useLearningMaterial<Row>({ resource, rowsOf, text }: LearningMaterial<Row>) {
  // null は、まだ一度も取得できていない。
  const [data, setData] = useState<LegacyLearningMaterialData | null>(null);
  const [loading, setLoading] = useState(false);
  // 取込と書き出しで、スピナーを出すのは操作した側だけにする（同じ処理のスピナーは 1 つ。messaging §3.7、#416）。
  const [busyAction, setBusyAction] = useState<"import" | "export" | null>(null);
  const busy = busyAction !== null;
  // danger（原因+対処）のみ Banner で常設表示。成功の「瞬間」は toast で 1 回通知する（messaging-spec §9 P1）。
  // ページ先頭の案内は、登録内容の読み込みの失敗だけ。
  const [errorText, setErrorText] = useState<string | null>(null);
  // 取込・出力の失敗は操作ごとの文で、押した操作の行の直下に出す（messaging.md §3.3・§10.1。#6213）。
  const [operationError, setOperationError] = useState<{ kind: "import" | "export"; error: unknown } | null>(null);
  // 読込に失敗したか。一度も取得できていないときは、件数 0・空の案内を出さない（取得の失敗を空と取り違えさせない。#953）。
  const [loadFailed, setLoadFailed] = useState(false);
  const [filename, setFilename] = useState("");
  const confirm = useConfirm();
  const loadControllerRef = useRef<AbortController | null>(null);
  const initialLoadStartedRef = useRef(false);
  const cleanupTimerRef = useRef<number | null>(null);

  const rows = useMemo(() => (data ? rowsOf(data) : []), [data, rowsOf]);
  const unavailable = loadFailed && !data;

  const load = async (announce = false) => {
    if (loading || busy) return;
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    setLoading(true);
    setErrorText(null);
    try {
      const loaded = await apiGet<LegacyLearningMaterialData>(MATERIAL_PATH, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setData(loaded);
      setLoadFailed(false);
      if (announce) toast.success(t("common.action.refreshed"));
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setLoadFailed(true);
      setErrorText(apiErrorMessage(err, text.loadError));
    } finally {
      if (loadControllerRef.current === controller) loadControllerRef.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  // 初回ロードは mount 時だけ行う。最新の load を commit 時に ref へ入れて呼ぶ（load は毎レンダーで作り直される）。
  const loadRef = useRef(load);
  useLayoutEffect(() => {
    loadRef.current = load;
  });
  useEffect(() => {
    if (cleanupTimerRef.current !== null) {
      window.clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = null;
    }
    if (!initialLoadStartedRef.current) {
      initialLoadStartedRef.current = true;
      void loadRef.current();
    }
    return () => {
      // StrictMode の付け直しでは中断しないよう、次の task まで待つ。
      cleanupTimerRef.current = window.setTimeout(() => {
        cleanupTimerRef.current = null;
        loadControllerRef.current?.abort();
      }, 0);
    };
  }, []);

  const runOperation = async (kind: "import" | "export", operation: () => Promise<void>) => {
    setBusyAction(kind);
    setErrorText(null);
    setOperationError(null);
    try {
      await operation();
    } catch (err) {
      setOperationError({ kind, error: err });
    } finally {
      setBusyAction(null);
    }
  };

  const importFile = async (file: File) => {
    if (loading || busy) return;
    // 取込は登録済みの内容をすべて置き換える。0 件と分かっているとき以外は確認する
    // （上書きは確認ダイアログ。messaging.md §3、#953）。
    if (unavailable || rows.length > 0) {
      const ok = await confirm({
        title: text.confirmTitle,
        description: unavailable
          ? text.confirmDescriptionUnknown(file.name)
          : text.confirmDescription(rows.length, file.name),
        confirmLabel: text.confirmLabel,
        tone: "danger",
        dismissOnOverlay: false,
      });
      if (!ok) return;
    }
    loadControllerRef.current?.abort();
    setFilename(file.name);
    await runOperation("import", async () => {
      const imported = await uploadMaterialFile(`${MATERIAL_PATH}/${resource}/import`, file, text.importError);
      setData(imported);
      setLoadFailed(false);
      toast.success(text.imported(rowsOf(imported).length));
    });
  };

  const exportFile = async () => {
    if (loading || busy) return;
    await runOperation("export", async () => {
      const response = await apiFetch(`${MATERIAL_PATH}/${resource}/export.xlsx`, {
        headers: { Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
      });
      if (!response.ok) throw new Error(text.exportError);
      downloadBlob(`${resource}.xlsx`, await response.blob());
      toast.success(t("common.action.downloaded"));
    });
  };

  return {
    rows,
    loaded: data !== null,
    loading,
    unavailable,
    busyAction,
    errorText,
    operationError,
    filename,
    load,
    importFile,
    exportFile,
  };
}

/** Excel で全件を置き換える一覧の画面（用語・同義語 / 共通ルール）。 */
export function LearningMaterialPage<Row>({ material }: { material: LearningMaterial<Row> }) {
  const { idPrefix, text, table } = material;
  const { rows, loaded, loading, unavailable, busyAction, errorText, operationError, filename, load, importFile, exportFile } =
    useLearningMaterial(material);
  const headingId = `${idPrefix}-panel-heading`;
  const disabled = loading || busyAction !== null;

  return (
    <>
      <PageHeader
        title={text.title}
        subtitle={text.subtitle}
        actions={[
          {
            id: "refresh",
            kind: "utility",
            label: t("common.action.refresh"),
            icon: RefreshCw,
            onClick: () => load(true),
            loading,
            disabled: busyAction !== null,
          },
        ]}
      />
      <PageBody className="grid">
        <PageNotice notice={errorText ? { tone: "danger", message: errorText } : null} />

        <DbObjectManagementPanelShell
          id={material.panelId}
          labelledBy={headingId}
          idPrefix={idPrefix}
          ariaLabel={text.workspace}
          processing={
            loading && loaded ? (
              <ProcessingIndicator
                active
                label={t("common.processing.refreshing")}
                operationKey={`${idPrefix}-refresh`}
                placement="workspace"
                testId={`${idPrefix}-workspace-processing`}
                activityIcon="none"
              />
            ) : undefined
          }
        >
          <section className="grid min-w-0 content-start gap-block">
            <DbObjectPanelHeader
              headingId={headingId}
              title={text.panelTitle}
              description={text.hint}
              icon={material.icon}
            />
            <FileDropzone
              label={text.import}
              labelAside={
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={Download}
                  loading={busyAction === "export"}
                  disabled={loading || busyAction === "import" || (busyAction === "export" && material.disableExportWhileExporting)}
                  onClick={() => void exportFile()}
                >
                  {text.export}
                </Button>
              }
              accept={XLSX_TEMPLATE_FILE_FORMATS.accept}
              selectedText={filename}
              formatLabel={XLSX_TEMPLATE_FILE_FORMATS.formatLabel}
              maxBytes={LEARNING_MATERIAL_MAX_BYTES}
              icon="spreadsheet"
              required
              disabled={disabled}
              loading={busyAction === "import"}
              dataTestId={material.fileTestId}
              onFiles={([file]) => void importFile(file)}
            />
            {/* 取込・出力の失敗は、押した操作の行の直下に操作の文で出す（ページ先頭の案内へ送らない。
                messaging.md §3.3・§10.1。#6213）。 */}
            <OperationErrorBanner
              error={operationError?.error}
              operation={operationError?.kind === "export" ? text.exportError : text.importError}
              testId={`${idPrefix}-operation-error`}
            />
            {loading && !loaded ? (
              <DbManagementLoadingSkeleton
                idPrefix={table.idPrefix}
                ariaLabel={text.loading}
                variant="list"
                rows={6}
                // 初回の読込は PageHeader の「再読み込み」の loading がスピナーを出す（同じ処理のスピナーは 1 つ。
                // messaging §3.7、#416）。
                activityIcon="none"
              />
            ) : unavailable ? (
              // 取得の失敗を空（0 件）と取り違えさせない。再試行はヘッダーの「最新情報を取得」（#953）。
              <div className="rounded-md border border-border bg-surface p-frame" data-testid={`${table.idPrefix}-unavailable`}>
                <EmptyState title={text.unavailableTitle} hint={text.unavailableHint} />
              </div>
            ) : (
              <MaterialTable rows={rows} table={table} />
            )}
          </section>
        </DbObjectManagementPanelShell>
      </PageBody>
    </>
  );
}

async function uploadMaterialFile(path: string, file: File, fallback: string): Promise<LegacyLearningMaterialData> {
  const form = new FormData();
  form.append("file", file);
  const response = await apiFetch(path, { method: "POST", body: form, headers: { Accept: "application/json" } });
  const payload = (await response.json().catch(() => ({}))) as {
    data?: LegacyLearningMaterialData;
    error?: unknown;
    detail?: unknown;
    error_messages?: unknown;
  };
  if (!response.ok || !payload.data) throw new Error(importErrorMessage(payload, fallback));
  return payload.data;
}

function importErrorMessage(
  payload: { error?: unknown; detail?: unknown; error_messages?: unknown },
  fallback: string
): string {
  if (Array.isArray(payload.error_messages) && payload.error_messages.length > 0) {
    return payload.error_messages.map(String).join(" ");
  }
  const message = payload.error ?? payload.detail;
  return typeof message === "string" && message.trim() ? message : fallback;
}

function MaterialTable<Row>({ rows, table }: { rows: Row[]; table: LearningMaterialTable<Row> }) {
  // ページ番号・表示件数・並べ替えは作業状態に残す（再読込・画面の移動のあとも同じページに戻る。#1891・#7461）。
  const paging = useWorkspacePaging(table.pagingField, DEFAULT_PAGE_SIZE, table.sortKeys);
  // 番号は取り込んだファイルの順の通し番号。
  const numberedRows = rows.map((row, index) => ({ ...row, number: index + 1 }));

  if (rows.length === 0) {
    return (
      <div className="rounded-md border border-border bg-surface p-frame">
        <EmptyState title={table.empty} hint={table.emptyHint} />
      </div>
    );
  }

  return (
    <div className="grid gap-action" data-testid={`${table.idPrefix}-preview`}>
      {/* 件数はツールバーの ListCount 1 か所（見出しのバッジに出さない。#1891）。 */}
      <ListToolbar count={{ total: rows.length, labels: listCountLabels() }} testId={`${table.idPrefix}-toolbar`} />
      <PagedDataTable
        columns={table.columns}
        rows={numberedRows}
        sort={paging.sort ?? table.defaultSort}
        onSortChange={paging.setSort}
        getRowKey={(row) => row.number}
        tableClassName="w-full table-fixed"
        // セルが最大 15rem まで高くなるので、実測の 10 行ではなく共通の高さの上限で止める（page-archetypes.md の例外
        // 「長い文章を持つ一覧」。#4636）。
        viewport="bounded"
        scrollAriaLabel={listScrollLabel(table.scrollLabel)}
        page={paging.page}
        onPageChange={paging.setPage}
        pageSize={paging.pageSize}
        onPageSizeChange={paging.setPageSize}
        paginationAriaLabel={table.paginationLabel}
        paginationTestId={`${table.idPrefix}-pagination`}
      />
    </div>
  );
}
