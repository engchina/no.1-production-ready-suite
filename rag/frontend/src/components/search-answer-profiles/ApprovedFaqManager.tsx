import { Download, FileSpreadsheet, Plus, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";

import {
  MessageText,
  Button,
  EmptyState,
  FieldLabel,
  FormActionBar,
  FormGrid,
  FormStatus,
  ListToolbar,
  PAGE_SIZE_OPTIONS,
  ProcessingIndicator,
  RowActionMenu,
  SelectField,
  SideSheet,
  TableSkeleton,
  TextareaField,
  Switch,
  TimedLoadingState,
  toast,
  useConfirm,
  type SelectFieldOption,
  PagedDataTable,
} from "@production-ready/ui";

import {
  api,
  ApiError,
  type ApprovedFaqImportMode,
  type ApprovedFaqImportPreviewData,
  type ApprovedFaqRecordData,
  type ApprovedFaqSettingsUpdate,
} from "@/lib/api";
import { saveDownloadedFile } from "@/lib/download";
import { listCountProps, useClientListPaging } from "@/lib/list-paging";
import { paginationLabels } from "@/lib/pagination-labels";
import { OperationErrorBanner } from "@/components/OperationErrorBanner";
import { ErrorState } from "@/components/StateViews";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { focusFirstInvalidField, requiredTextError } from "@/lib/required-fields";
import { initialLoadError, useApprovedFaq, useApprovedFaqMutation } from "@/lib/queries";

const IMPORT_MODE_OPTIONS: SelectFieldOption<ApprovedFaqImportMode>[] = [
  { value: "INSERT", label: t("searchAnswerProfiles.faq.importMode.INSERT") },
  {
    value: "DELETE_THEN_INSERT",
    label: t("searchAnswerProfiles.faq.importMode.DELETE_THEN_INSERT"),
  },
];

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

/**
 * 検索・回答プロファイルの登録済みQ&A（質問と回答だけ）の一覧・削除と、追加・Excel 取込のシートの起点（#5107・#7066）。
 * このプロファイルの権限を持つ人は全員が見られる（ナレッジベースの権限では判定しない）。
 */
export function ApprovedFaqManager({
  searchAnswerProfileId,
}: {
  searchAnswerProfileId: string;
}) {
  const query = useApprovedFaq(searchAnswerProfileId);
  const records = query.data?.records ?? [];
  const paging = useClientListPaging("approvedFaqs.listPaging", searchAnswerProfileId);
  // 初回の読み込みの失敗は、空（0 件・既定のオン）と見せずに失敗と再試行を出す。
  const loadError = initialLoadError(query);
  const remove = useApprovedFaqMutation(searchAnswerProfileId, (ids: string[]) =>
    api.deleteApprovedFaq(searchAnswerProfileId, ids),
  );
  const saveSettings = useApprovedFaqMutation(searchAnswerProfileId, (settings: ApprovedFaqSettingsUpdate) =>
    api.setApprovedFaqSettings(searchAnswerProfileId, settings),
  );
  const [sheet, setSheet] = useState<"add" | "import" | null>(null);
  const confirm = useConfirm();

  // FAQ の削除は取り消せないため、行のメニューから確認ダイアログを通す（buttons.md §5.1）。
  const handleDelete = async (row: ApprovedFaqRecordData) => {
    const ok = await confirm({
      title: t("searchAnswerProfiles.faq.deleteConfirm.title"),
      description: t("searchAnswerProfiles.faq.deleteConfirm.description", {
        question: row.question,
      }),
      confirmLabel: t("searchAnswerProfiles.faq.delete"),
      tone: "danger",
      dismissOnOverlay: false,
    });
    if (!ok) return;
    // 失敗は一覧の直下に出す（下の OperationErrorBanner。Toast に重ねない。#6212）。
    remove.mutate([row.id], {
      onSuccess: () => toast.success(t("searchAnswerProfiles.faq.deleted")),
    });
  };

  return (
    <div className="space-y-5">
      {/* 見える範囲（プロファイルの権限だけで判定する。#5107）。 */}
      <p className="text-xs leading-relaxed text-fg-muted" data-testid="approved-faq-visibility">
        <MessageText text={t("searchAnswerProfiles.faq.visibility")} />
      </p>
      {/* 回答の前に関連するQ&Aを提示するか（検索・回答プロファイルごと。既定はオン。#684・#5107）。 */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p id="approved-faq-enabled-label" className="text-sm font-medium text-fg">
            {t("searchAnswerProfiles.faq.enabled.label")}
          </p>
          <p id="approved-faq-enabled-help" className="mt-0.5 text-xs leading-relaxed text-fg-muted">
            {typeof query.data?.min_score === "number" && typeof query.data.max_suggestions === "number"
              ? t("searchAnswerProfiles.faq.enabled.help", {
                  min: Math.round(query.data.min_score * 100),
                  count: query.data.max_suggestions,
                })
              : t("searchAnswerProfiles.faq.enabled.helpLoading")}
          </p>
        </div>
        <Switch
          checked={query.data?.enabled ?? true}
          // 読み込めていない間（読み込み中・失敗）は今の設定が分からないので切り替えさせない。
          disabled={!query.data || saveSettings.isPending}
          onCheckedChange={(checked) =>
            saveSettings.mutate(
              { enabled: checked },
              {
                onError: (error) =>
                  toast.error(errorMessage(error, t("searchAnswerProfiles.faq.enabled.error"))),
              },
            )
          }
          aria-labelledby="approved-faq-enabled-label"
          aria-describedby="approved-faq-enabled-help"
          data-testid="approved-faq-enabled"
        />
      </div>
      {/* 件数と一覧への操作は一覧の上の右（#1891）。追加・取込のフォームは常に出さず、右から出すシートで開く（#7066）。 */}
      <ListToolbar
        actions={
          // 狭い画面では件数の下に 2 つを並べる（1 つずつ折り返さない）。
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              icon={FileSpreadsheet}
              aria-haspopup="dialog"
              aria-controls="approved-faq-import-sheet"
              onClick={() => setSheet("import")}
              data-testid="approved-faq-import-open"
            >
              {t("searchAnswerProfiles.faq.importTitle")}
            </Button>
            <Button
              icon={Plus}
              aria-haspopup="dialog"
              aria-controls="approved-faq-add-sheet"
              onClick={() => setSheet("add")}
              data-testid="approved-faq-add-open"
            >
              {t("searchAnswerProfiles.faq.addTitle")}
            </Button>
          </div>
        }
        count={query.data ? listCountProps({ matchedTotal: records.length, filtered: false, live: true }) : undefined}
        testId="approved-faq-toolbar"
      />
      {query.isPending ? (
        <TimedLoadingState
          label={t("searchAnswerProfiles.faq.loading")}
          operationKey={`approved-faq-${searchAnswerProfileId}`}
          testId="approved-faq-loading"
        >
          <TableSkeleton columns={3} />
        </TimedLoadingState>
      ) : loadError ? (
        <ErrorState
          message={errorMessage(loadError, t("searchAnswerProfiles.faq.loadError"))}
          onRetry={() => void query.refetch()}
        />
      ) : (
      <PagedDataTable<ApprovedFaqRecordData>
        // 0 件・1 ページでもページ送りを出す例外（#3719。page-archetypes.md「基準から外す例外」）。
        showSinglePagePagination
        paginationLabels={paginationLabels()}
        {...paging}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        paginationAriaLabel={t("searchAnswerProfiles.faq.paginationLabel")}
        columns={[
          {
            key: "question",
            header: t("searchAnswerProfiles.faq.question"),
            sortable: true,
            sortValue: (row) => row.question,
            rowHeader: true,
            render: (row) => (
              <div className="min-w-0" data-testid={`approved-faq-row-${row.id}`}>
                <span className="break-words">{row.question}</span>
              </div>
            ),
          },
          {
            key: "answer",
            header: t("searchAnswerProfiles.faq.answer"),
            render: (row) => (
              // 回答は詳細の画面が無く、ほかで全文を読めないので省略せずに折り返す（#6320）。
              <span className="whitespace-pre-wrap break-words">
                {row.answer}
              </span>
            ),
          },
          {
            key: "actions",
            header: t("searchAnswerProfiles.faq.actions"),
            align: "right",
            render: (row) => (
              <RowActionMenu
                actions={[
                  {
                    id: "delete",
                    label: t("searchAnswerProfiles.faq.delete"),
                    icon: Trash2,
                    tone: "danger",
                    loading: remove.isPending && remove.variables?.includes(row.id),
                    onSelect: () => handleDelete(row),
                  },
                ]}
                ariaLabel={t("common.objectActions.aria", { name: row.question })}
                loading={remove.isPending && remove.variables?.includes(row.id)}
                testId={`approved-faq-row-actions-${row.id}`}
              />
            ),
          },
        ]}
        rows={records}
        getRowKey={(row) => row.id}
        dense
        empty={
          <EmptyState
            title={t("searchAnswerProfiles.faq.empty")}
            hint={t("searchAnswerProfiles.faq.emptyHint")}
          />
        }
        ariaLabel={t("searchAnswerProfiles.faq.listAria")}
        scrollAriaLabel={t("searchAnswerProfiles.faq.scrollLabel")}
        scrollTestId="approved-faq-scroll-region"
        paginationTestId="approved-faq-pagination"
      />
      )}
      {/* 行メニューの削除の失敗は、起点の一覧の直下に出す（messaging.md §10.1。#6212）。 */}
      <OperationErrorBanner
        error={remove.isError ? remove.error : null}
        operation={t("searchAnswerProfiles.faq.deleteError")}
        testId="approved-faq-delete-error"
      />

      <ApprovedFaqAddSheet
        searchAnswerProfileId={searchAnswerProfileId}
        open={sheet === "add"}
        onClose={() => setSheet(null)}
      />
      <ApprovedFaqImportSheet
        searchAnswerProfileId={searchAnswerProfileId}
        open={sheet === "import"}
        onClose={() => setSheet(null)}
      />
    </div>
  );
}

type SheetProps = { searchAnswerProfileId: string; open: boolean; onClose: () => void };

/** Q&A を 1 件追加するシート。追加できたら閉じ、失敗は入力を残したまま「追加」の直下に出す（#7066）。 */
function ApprovedFaqAddSheet({ searchAnswerProfileId, open, onClose }: SheetProps) {
  const add = useApprovedFaqMutation(
    searchAnswerProfileId,
    (body: { question: string; answer: string }) => api.addApprovedFaq(searchAnswerProfileId, body),
  );
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [errors, setErrors] = useState<{ question?: string | null; answer?: string | null }>({});
  // 追加前の入力があるときは、シートを閉じる・画面を離れる前に確認する。追加の実行中は閉じない。
  const confirmDiscard = useLeaveGuard(Boolean(question.trim() || answer.trim()), add.isPending, {
    discardDescription: t("searchAnswerProfiles.knowledge.discardDescription"),
    discardConfirm: t("searchAnswerProfiles.knowledge.discardConfirm"),
  });

  const close = () => {
    setQuestion("");
    setAnswer("");
    setErrors({});
    add.reset();
    onClose();
  };
  const requestClose = async () => {
    if (await confirmDiscard()) close();
  };
  // 追加のボタンは押せる状態のまま、未入力は押したときに欄の直下へ出す（#541）。文言は backend と同じ。
  const submit = () => {
    const nextErrors = {
      question: requiredTextError(question, t("searchAnswerProfiles.faq.error.questionRequired")),
      answer: requiredTextError(answer, t("searchAnswerProfiles.faq.error.answerRequired")),
    };
    setErrors(nextErrors);
    if (
      focusFirstInvalidField([
        ["approved-faq-question", nextErrors.question],
        ["approved-faq-answer", nextErrors.answer],
      ])
    ) {
      return;
    }
    add.mutate(
      { question: question.trim(), answer: answer.trim() },
      {
        onSuccess: () => {
          close();
          toast.success(t("searchAnswerProfiles.faq.added"));
        },
      },
    );
  };

  return (
    <SideSheet
      id="approved-faq-add-sheet"
      open={open}
      onClose={() => void requestClose()}
      title={t("searchAnswerProfiles.faq.addTitle")}
      closeLabel={t("common.dismiss")}
      side="right"
      size="md"
      fullScreenBelowSm
      initialFocusRef={questionRef}
      bodyClassName="gap-4"
      data-testid="approved-faq-add-sheet"
    >
      {/* 質問・回答は文章（全幅。#1891）。 */}
      <FormGrid columns={1}>
        <TextareaField
          ref={questionRef}
          id="approved-faq-question"
          rows={3}
          width="full"
          label={t("searchAnswerProfiles.faq.question")}
          value={question}
          onChange={(event) => {
            setQuestion(event.target.value);
            setErrors((current) => ({ ...current, question: null }));
          }}
          maxLength={1000}
          error={errors.question ?? undefined}
          required
        />
        <TextareaField
          id="approved-faq-answer"
          label={t("searchAnswerProfiles.faq.answer")}
          required
          error={errors.answer ?? undefined}
          value={answer}
          onChange={(event) => {
            setAnswer(event.target.value);
            setErrors((current) => ({ ...current, answer: null }));
          }}
          rows={8}
          maxLength={20000}
          width="full"
        />
      </FormGrid>
      <FormActionBar
        ariaLabel={t("searchAnswerProfiles.faq.addActionsLabel")}
        primaryActions={[
          { id: "add", label: t("searchAnswerProfiles.faq.add"), icon: Plus, loading: add.isPending, onClick: submit },
        ]}
        secondaryActions={[
          { id: "cancel", label: t("common.cancel"), disabled: add.isPending, onClick: () => void requestClose() },
        ]}
      />
      {/* 入力を直して押し直す操作なので、失敗は「追加」の直下に残す（Toast だけにしない。messaging.md §4.2。#6212）。 */}
      <OperationErrorBanner
        error={add.isError ? add.error : null}
        operation={t("searchAnswerProfiles.faq.addError")}
        testId="approved-faq-add-error"
      />
    </SideSheet>
  );
}

/** Q&A を Excel からまとめて取り込むシート。取り込めたら閉じ、失敗は「取込」の直下に出す（#7066）。 */
function ApprovedFaqImportSheet({ searchAnswerProfileId, open, onClose }: SheetProps) {
  const importFaq = useApprovedFaqMutation(
    searchAnswerProfileId,
    (args: { file: File; mode: ApprovedFaqImportMode }) =>
      api.importApprovedFaq(searchAnswerProfileId, args.file, args.mode),
  );
  const [templateDownloading, setTemplateDownloading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  // 品質評価のテンプレートのダウンロードと同じ扱い（結果は toast、失敗はボタンの直下）。
  // 終わる前にシートを閉じたら、失敗は閉じたシートに残さず toast で知らせる。
  const session = useRef(0);
  const downloadTemplate = async () => {
    const started = session.current;
    setTemplateError(null);
    setTemplateDownloading(true);
    try {
      saveDownloadedFile(await api.downloadApprovedFaqTemplate(searchAnswerProfileId));
      toast.success(t("searchAnswerProfiles.faq.templateDone"));
    } catch (error) {
      const message = errorMessage(error, t("searchAnswerProfiles.faq.templateError"));
      if (started === session.current) setTemplateError(message);
      else toast.error(message);
    } finally {
      setTemplateDownloading(false);
    }
  };
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ApprovedFaqImportMode>("INSERT");
  const [preview, setPreview] = useState<ApprovedFaqImportPreviewData | null>(
    null,
  );
  const [previewError, setPreviewError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 選び直した・閉じた後に、前のファイルの読み取りの結果を入れないための番号。
  const previewRequest = useRef(0);
  const selectFile = async (next: File | null) => {
    const request = ++previewRequest.current;
    setFile(next);
    setPreview(null);
    setPreviewError("");
    // ファイルを選び直したら、前のファイルの取り込みの失敗は消す。
    // 取り込み中は消さない（reset は実行中の取り込みの結果の通知も外す）。
    if (!importFaq.isPending) importFaq.reset();
    if (!next) return;
    try {
      const data = await api.previewApprovedFaqImport(searchAnswerProfileId, next);
      if (request === previewRequest.current) setPreview(data);
    } catch (error) {
      if (request === previewRequest.current) {
        setPreviewError(errorMessage(error, t("searchAnswerProfiles.faq.previewError")));
      }
    }
  };

  const close = () => {
    session.current += 1;
    void selectFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setMode("INSERT");
    setTemplateError(null);
    importFaq.reset();
    onClose();
  };
  // ファイルを選んだ後は、シートを閉じる・画面を離れる前に確認する。
  // 取り込み中は閉じない（失敗がどこにも出なくなる）。
  const confirmDiscard = useLeaveGuard(Boolean(file), importFaq.isPending, {
    discardDescription: t("searchAnswerProfiles.knowledge.discardDescription"),
    discardConfirm: t("searchAnswerProfiles.knowledge.discardConfirm"),
  });
  const requestClose = async () => {
    if (await confirmDiscard()) close();
  };
  const submit = () => {
    if (!file) return;
    importFaq.mutate(
      { file, mode },
      {
        onSuccess: (data) => {
          close();
          toast.success(
            t("searchAnswerProfiles.faq.imported", {
              inserted: data.inserted_count,
              deleted: data.deleted_count,
            }),
          );
        },
      },
    );
  };

  return (
    <SideSheet
      id="approved-faq-import-sheet"
      open={open}
      onClose={() => void requestClose()}
      title={t("searchAnswerProfiles.faq.importTitle")}
      closeLabel={t("common.dismiss")}
      side="right"
      size="md"
      fullScreenBelowSm
      initialFocus="dialog"
      bodyClassName="gap-4"
      data-testid="approved-faq-import-sheet"
    >
      <p className="text-xs leading-relaxed text-fg-muted" data-testid="approved-faq-import-help">
        <MessageText text={t("searchAnswerProfiles.faq.importHelp")} />
      </p>
      {/* 品質評価の「テンプレートをダウンロード」と同じ部品・形（QUESTION・ANSWER の 2 列だけ。#5107）。 */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          icon={Download}
          loading={templateDownloading}
          onClick={() => void downloadTemplate()}
          data-testid="approved-faq-template"
        >
          {t("searchAnswerProfiles.faq.template")}
        </Button>
        <span className="text-xs text-fg-muted">{t("searchAnswerProfiles.faq.templateHint")}</span>
      </div>
      {templateError ? <FormStatus tone="danger" message={templateError} /> : null}
      {/* 取込はファイルを選ぶまで実行できない（取込モードは既定値があるので必須にしない） */}
      <FieldLabel
        htmlFor="approved-faq-import-file"
        label={t("searchAnswerProfiles.faq.importFile")}
        required
        className="block"
      />
      <input
        ref={fileInputRef}
        id="approved-faq-import-file"
        type="file"
        accept=".xlsx,.xls"
        required
        // 取り込み中は選び直せない（結果が新しいファイルのものに見える）。
        disabled={importFaq.isPending}
        onChange={(event) =>
          void selectFile(event.target.files?.[0] ?? null)
        }
        className="block w-full text-sm text-fg file:mr-3 file:rounded-md file:border file:border-border-control file:bg-surface file:px-3 file:py-1.5 file:text-sm"
      />
      <SelectField
        id="approved-faq-import-mode"
        label={t("searchAnswerProfiles.faq.importModeLabel")}
        value={mode}
        options={IMPORT_MODE_OPTIONS}
        onValueChange={(value) => value && setMode(value)}
        width="md"
      />
      {previewError ? (
        <FormStatus tone="danger" message={previewError} />
      ) : null}
      {preview ? (
        <div className="space-y-1 text-xs text-fg-muted">
          <p>
            {t("searchAnswerProfiles.faq.previewCount", { count: preview.total })}
          </p>
          <ul className="space-y-1">
            {preview.rows.map((row) => (
              <li key={row.row} className="break-words">
                {row.question}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <FormActionBar
        ariaLabel={t("searchAnswerProfiles.faq.importActionsLabel")}
        primaryActions={[
          {
            id: "import",
            label: t("searchAnswerProfiles.faq.import"),
            icon: Upload,
            loading: importFaq.isPending,
            disabled: !file || !preview,
            onClick: submit,
          },
        ]}
        secondaryActions={[
          { id: "cancel", label: t("common.cancel"), disabled: importFaq.isPending, onClick: () => void requestClose() },
        ]}
      />
      <OperationErrorBanner
        error={importFaq.isError ? importFaq.error : null}
        operation={t("searchAnswerProfiles.faq.importError")}
        testId="approved-faq-import-error"
      />
      {importFaq.isPending ? (
        <ProcessingIndicator
          active
          label={t("searchAnswerProfiles.faq.importing")}
          operationKey="approved-faq-import"
          placement="action"
          activityIcon="none"
          testId="approved-faq-import-processing"
        />
      ) : null}
    </SideSheet>
  );
}
