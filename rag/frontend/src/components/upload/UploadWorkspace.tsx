"use client";

import {
  ActionResultRegion,
  Banner,
  MessageText,
  PageBody,
  PageHeader,
  Button,
  ButtonLink,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Disclosure,
  FieldError,
  FieldLabel,
  FormStatus,
  Skeleton,
  TimedLoadingState,
} from "@production-ready/ui";
import {
  Cloud,
  Database,
  FileText,
  HardDrive,
  List,
  ListChecks,
  RotateCcw,
  Upload,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { Dropzone } from "@production-ready/system-settings/rag-screens/upload/Dropzone";
import { UPLOAD_POLICY_ERROR_ID, UploadSelectionList } from "@production-ready/system-settings/rag-screens/upload/UploadSelectionList";
import { UploadSendingState } from "@production-ready/system-settings/rag-screens/upload/UploadProgress";
import { BatchUploadFailureList } from "@production-ready/system-settings/rag-screens/upload/BatchUploadFailureList";
import { useUploadRun } from "@/components/upload/upload-run";
import { KnowledgeBaseMultiSelect } from "@/components/knowledge-bases/KnowledgeBaseMultiSelect";
import { useKnowledgeBaseSelectionHealth } from "@/components/knowledge-bases/KnowledgeBaseScopePicker";
import { useAuth } from "@/components/security/AuthProvider";
import { ErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import {
  DocumentClassificationFields,
  classificationEffectiveToId,
  classificationSummary,
} from "@production-ready/system-settings/rag-screens/documents/DocumentClassificationFields";
import { classificationPeriodIsValid } from "@/components/documents/DocumentWorkspace.logic";
import {
  type BatchUploadFailedItem,
  type DocumentClassification,
  type UploadResult,
  type UploadStorageSettingsData,
} from "@/lib/api";
import {
  isUploadCancelled,
  uploadErrorMessage,
  useKnowledgeBaseChoices,
  useUploadPolicy,
  useUploadStorageSettings,
} from "@/lib/queries";
import { DataLoadFailure } from "@production-ready/system-settings/rag-screens/DataLoadStates";
import { t } from "@/lib/i18n";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { canSubmitUpload, uploadKnowledgeBaseRequired } from "@/lib/upload-scope";
import { mergeUploadSelection } from "@production-ready/system-settings/rag-screens/lib/upload-selection";
import { APP_ROUTES } from "@/lib/routes";
import {
  parserProfileKey,
} from "@production-ready/system-settings/rag-screens/lib/source-profile-labels";

/** 1 件も保存できなかったときの失敗の表示。 */
const UPLOAD_RESULT_ID = "upload-result";

/** アップロード → 取込 → RAG 索引化を1画面で進めるワークスペース。 */
export function UploadWorkspace() {
  const run = useUploadRun();
  const { selectedFiles, setSelectedFiles, knowledgeBaseIds, classification, isBusy, result, error } = run;
  const failedItems = result?.failed_items ?? [];
  // 1 件も保存できなかったときは、選択の画面に残って送り直せるようにする（#931）。
  const uploaded = result !== null && result.items.length > 0;
  const { user, hasPermission } = useAuth();
  // KB が制限された利用者は、登録先の KB を選ばないとアップロードできない（#214）。
  const knowledgeBaseRequired = uploadKnowledgeBaseRequired(user);
  const [knowledgeBaseMissing, setKnowledgeBaseMissing] = useState(false);
  const [classificationOpen, setClassificationOpen] = useState(false);
  const [periodError, setPeriodError] = useState<string | null>(null);
  const policy = useUploadPolicy();
  const allowedContentTypes = policy.data?.allowed_content_types;
  // 1 ファイルと合計の上限（#280）。取得できるまで「アップロードを開始」は押せない（#7275）。
  const maxUploadBytes = policy.data?.max_bytes ?? Number.POSITIVE_INFINITY;
  const failed = error !== null || (!uploaded && failedItems.length > 0);

  // ほかの画面にいる間に全件が失敗していたら、戻ったときに失敗を見える位置に出す（#7975）。
  const failedOnArrival = useRef(failed);
  useEffect(() => {
    if (!failedOnArrival.current) return;
    const frame = requestAnimationFrame(() => document.getElementById(UPLOAD_RESULT_ID)?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, []);

  const handleKnowledgeBaseChange = (ids: string[]) => {
    run.setKnowledgeBaseIds(ids);
    if (ids.length > 0) setKnowledgeBaseMissing(false);
  };

  const handleFiles = (files: File[]) => {
    if (files.length === 0) return;
    if (!canSubmitUpload(knowledgeBaseRequired, knowledgeBaseIds)) {
      // 送信前に案内し、選択欄へ移動する（backend の 400 を待たない）。
      setKnowledgeBaseMissing(true);
      // 欄の直下にエラーを出し、選択欄（先頭の入力）へフォーカスを移す（UX 契約 messaging.md §3.2.1。#541）。
      const picker = document.getElementById(UPLOAD_KNOWLEDGE_BASE_PICKER_ID);
      picker?.scrollIntoView({ block: "center" });
      picker?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
      return;
    }
    setKnowledgeBaseMissing(false);
    if (!classificationPeriodIsValid(classification)) {
      // 期間の誤りは送らずに終了日の欄の直下で知らせる（閉じていれば開いてからフォーカスする）。
      setPeriodError(t("documents.classification.periodError"));
      setClassificationOpen(true);
      requestAnimationFrame(() =>
        document.getElementById(classificationEffectiveToId(UPLOAD_CLASSIFICATION_ID_PREFIX))?.focus()
      );
      return;
    }
    run.start(files, maxUploadBytes);
  };

  return (
    <div>
      <PageHeader title={t("nav.upload")} />
      <PageBody>
        {!uploaded ? (
          <>
            <UploadStorageNotice />
            <UploadKnowledgeBasePicker
              selectedIds={knowledgeBaseIds}
              onChange={handleKnowledgeBaseChange}
              disabled={isBusy}
              required={knowledgeBaseRequired}
              missing={knowledgeBaseMissing}
              canManageKnowledgeBases={hasPermission(MENU_PERMISSIONS.knowledgeBases)}
            />
            <UploadClassificationPicker
              value={classification}
              onChange={(next) => {
                run.setClassification(next);
                setPeriodError(null);
              }}
              open={classificationOpen}
              onOpenChange={setClassificationOpen}
              periodError={periodError}
              disabled={isBusy}
            />
            <Dropzone
              allowedContentTypes={allowedContentTypes}
              onFiles={(files) => setSelectedFiles((current) => mergeUploadSelection(current, files))}
              disabled={isBusy || allowedContentTypes?.length === 0}
              limits={policy.data}
            />
            {/* 受け付ける形式の設定を読み込めなかったことを、既定の案内と同じ表示にしない（messaging §3.6.1。#5925）。 */}
            {policy.isError && !policy.data ? (
              <div id={UPLOAD_POLICY_ERROR_ID}>
                <DataLoadFailure
                  layout="field"
                  error={policy.error}
                  fallback={t("upload.policy.loadError")}
                  onRetry={() => void policy.refetch()}
                  retrying={policy.isFetching}
                  testId="upload-policy-load-failed"
                />
              </div>
            ) : null}
            {isBusy ? null : (
              <UploadSelectionList
                allowedContentTypes={allowedContentTypes}
                files={selectedFiles}
                limits={policy.data}
                restoreFocus={failed}
                onRemove={(file) =>
                  setSelectedFiles((current) => current.filter((item) => item !== file))
                }
                onClear={() => setSelectedFiles([])}
                onStart={handleFiles}
              />
            )}
            {isBusy ? (
              <UploadSendingState
                fileCount={run.sentFiles.length}
                files={run.sendingFiles}
                progress={run.progress}
                note={t("upload.leaveNote")}
                onCancel={run.cancel}
                cancelling={run.cancelling}
              />
            ) : null}
            {/* 失敗が画面の外に出たら、見える位置まで最小限動かす（#7971。messaging.md §10.1）。 */}
            <div id={UPLOAD_RESULT_ID} className="empty:hidden">
              {/* 送信中にスクロールしていても、中止の結果は押した後の操作として見える位置に出す（#7985）。 */}
              <ActionResultRegion loading={isBusy} operationKey={run.cancelling ? "upload-cancel" : "upload"} preserveHeight={false} testId="upload-result">
                {isUploadCancelled(error) ? (
                  <Banner severity="info">{t("upload.cancelled")}</Banner>
                ) : error ? (
                  <ErrorState message={uploadErrorMessage(error)} />
                ) : failedItems.length > 0 ? (
                  <BatchUploadFailureList failedItems={failedItems} allFailed />
                ) : null}
              </ActionResultRegion>
            </div>
          </>
        ) : (
          <>
            {/* アップロードの画面はアップロードだけを扱い、文書詳細を埋め込まない（#707）。取込は文書
                インデックスか各文書の詳細から始める。 */}
            <BatchUploadSummary items={result.items} failedItems={failedItems} />
            <p className="text-sm text-fg-muted">{t("upload.result.nextHint")}</p>
            <div className="flex flex-wrap items-center gap-action">
              {failedItems.length > 0 ? (
                <Button
                  variant="secondary"
                  icon={RotateCcw}
                  onClick={() => {
                    const failedNames = new Set(failedItems.map((item) => item.file_name));
                    const failedFiles = run.sentFiles.filter((file) => failedNames.has(file.name));
                    run.reset();
                    setSelectedFiles(failedFiles);
                  }}
                >
                  {t("upload.reselectFailed", { count: failedItems.length })}
                </Button>
              ) : null}
              <Button variant="secondary" icon={Upload} onClick={run.reset}>
                {t("upload.uploadAnother")}
              </Button>
              <ButtonLink to={APP_ROUTES.fileList} linkComponent={Link} icon={List}>
                {t("upload.openFileList")}
              </ButtonLink>
            </div>
          </>
        )}
      </PageBody>
    </div>
  );
}

function BatchUploadSummary({
  items,
  failedItems,
}: {
  items: UploadResult[];
  failedItems: BatchUploadFailedItem[];
}) {
  // アップロードは取込ジョブを作らない（取込は文書ごとに明示して始める）。
  // そのため「処理待ち」「スキップ」ではなく、保存できた件数と重複の可能性を示す（#280）。
  const duplicateCount = items.filter((item) => item.duplicate_of_document_id).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-action">
          <ListChecks size={20} className="text-accent-fg" aria-hidden />
          {t("upload.batch.title")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid gap-block sm:grid-cols-4">
          <BatchMetric label={t("upload.batch.total")} value={items.length + failedItems.length} />
          <BatchMetric label={t("upload.batch.uploaded")} value={items.length} />
          <BatchMetric label={t("upload.batch.duplicates")} value={duplicateCount} />
          <BatchMetric label={t("upload.batch.failed")} value={failedItems.length} />
        </div>
        <div className="bounded-scroll-area divide-y divide-border rounded-md border border-border bg-surface">
          {items.map((item) => {
            return (
              <div
                key={item.id}
                className="flex flex-col gap-block px-frame py-action sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-action">
                  {/* ファイル名の 1 行目の中心にそろえる（#2371）。 */}
                  <span className="pr-icon-line text-sm text-accent-fg">
                    <FileText size={16} aria-hidden />
                  </span>
                  <div className="space-y-text min-w-0">
                    <p className="truncate text-sm font-medium text-fg" title={item.file_name}>
                      {item.file_name}
                    </p>
                    <p className="text-xs text-fg-muted">
                      {t("sourceProfile.parser")}: {t(parserProfileKey(item.source_profile.parser_profile))}
                    </p>
                    {item.parser_notice ? (
                      <FormStatus
                        tone="warning"
                        size="xs"
                        message={t(
                          OFFICE_CONVERSION_NOTICE_CODES.has(item.parser_notice.code)
                            ? "upload.parserNotice.officeConversion"
                            : "upload.parserNotice.short"
                        )}
                      />
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-action">
                  <ButtonLink
                    to={`${APP_ROUTES.documents}/${encodeURIComponent(item.id)}`}
                    linkComponent={Link}
                    size="sm"
                    icon={FileText}
                    aria-label={t("upload.batch.open", { name: item.file_name })}
                  >
                    {t("upload.batch.openShort")}
                  </ButtonLink>
                </div>
              </div>
            );
          })}
        </div>
        {failedItems.length > 0 ? <BatchUploadFailureList failedItems={failedItems} /> : null}
      </CardContent>
    </Card>
  );
}

function BatchMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="space-y-text rounded-md border border-border bg-surface px-frame py-action">
      <p className="text-xs text-fg-muted">{label}</p>
      <p className="tnum text-xl font-semibold text-fg">{value}</p>
    </div>
  );
}

/** 原本のままでは解析できず、ファイル準備で変換が要る形式の案内のコード（backend の parser_source_guard。#2470）。 */
const OFFICE_CONVERSION_NOTICE_CODES = new Set(["office_conversion_required", "office_to_pdf_spreadsheet_not_supported"]);

const UPLOAD_CLASSIFICATION_ID_PREFIX = "upload-classification";

/**
 * アップロードするファイルの分類と有効期間（任意。#5464）。文書の詳細の「文書の分類と有効期間」と同じ欄・
 * 検証・閉じたときの要約（見出しの下の description。#397）で、使う場面が限られるので最初は閉じる。保存ボタンは置かない。
 */
function UploadClassificationPicker({
  value,
  onChange,
  open,
  onOpenChange,
  periodError,
  disabled,
}: {
  value: DocumentClassification;
  onChange: (value: DocumentClassification) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  periodError: string | null;
  disabled: boolean;
}) {
  return (
    <Disclosure
      summary={t("documents.classification.title")}
      description={<span data-testid="upload-classification-current">{classificationSummary(value)}</span>}
      open={open}
      onOpenChange={onOpenChange}
      data-testid="upload-classification"
    >
      <p className="text-xs text-fg-muted">{t("upload.classification.description")}</p>
      <DocumentClassificationFields
        idPrefix={UPLOAD_CLASSIFICATION_ID_PREFIX}
        value={value}
        onChange={onChange}
        periodError={periodError}
        disabled={disabled}
      />
    </Disclosure>
  );
}

const UPLOAD_KNOWLEDGE_BASE_PICKER_ID = "upload-knowledge-base-picker";
const UPLOAD_KNOWLEDGE_BASE_INPUT_ID = "upload-knowledge-base-input";
const UPLOAD_KNOWLEDGE_BASE_LABEL_ID = "upload-knowledge-base-label";

function UploadKnowledgeBasePicker({
  selectedIds,
  onChange,
  disabled,
  required,
  missing,
  canManageKnowledgeBases,
}: {
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
  /** 登録先の KB の選択が必須か（KB が制限された利用者。#214）。 */
  required: boolean;
  /** 必須なのに未選択のままファイルを選んだ。 */
  missing: boolean;
  /** ナレッジベース管理の画面を開けるか（開けない利用者には導線を出さない）。 */
  canManageKnowledgeBases: boolean;
}) {
  // 200 件以下は全件を手元で絞り込み、超えるとサーバー側で検索する（全件を読まない。#578）。
  const [q, setQ] = useState("");
  const query = useKnowledgeBaseChoices({ status: "ACTIVE", q });
  const hasKnowledgeBases = query.total > 0;
  const selection = useKnowledgeBaseSelectionHealth(selectedIds);
  const errorId = useId();

  return (
    <Card id={UPLOAD_KNOWLEDGE_BASE_PICKER_ID} data-testid="upload-knowledge-base-picker">
      <CardHeader>
        <CardTitle>
          {/* 必須は入力欄（combobox）の aria-required で伝える。タグは FieldLabel が読み上げから外す */}
          <FieldLabel
            id={UPLOAD_KNOWLEDGE_BASE_LABEL_ID}
            htmlFor={UPLOAD_KNOWLEDGE_BASE_INPUT_ID}
            label={t("upload.knowledgeBases.title")}
            required={required}
            className="font-semibold"
          />
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-action">
          {query.isPending ? (
            <TimedLoadingState
              label={t("upload.knowledgeBases.loading")}
              placement="panel"
              testId="upload-knowledge-base-loading"
            >
              <Skeleton className="h-8 w-full" />
            </TimedLoadingState>
          ) : query.loadFailed ? (
            // 取得に失敗したまま（必須の利用者は）送れないため、欄の位置に失敗と再試行を出す（#4817）。
            <div className="space-y-text">
              <DataLoadFailure
                error={query.error}
                fallback={t("upload.knowledgeBases.loadError")}
                onRetry={query.refetch}
                layout="field"
                testId="upload-knowledge-base-load-failed"
              />
              <p className="text-xs text-fg-muted">
                {required
                  ? t("upload.knowledgeBases.loadErrorRequiredHint")
                  : t("upload.knowledgeBases.loadErrorHint")}
              </p>
            </div>
          ) : hasKnowledgeBases ? (
            <KnowledgeBaseMultiSelect
              id={UPLOAD_KNOWLEDGE_BASE_INPUT_ID}
              width="lg"
              label={t("upload.knowledgeBases.title")}
              labelHidden
              labelledBy={UPLOAD_KNOWLEDGE_BASE_LABEL_ID}
              required={required}
              invalid={missing}
              describedBy={missing ? errorId : undefined}
              choices={query}
              onQueryChange={setQ}
              selectedIds={selectedIds}
              onChange={onChange}
              selectedItems={selection.items}
              disabled={disabled}
            />
          ) : required ? (
            <p className="text-sm text-fg-muted">
              <MessageText text={t("upload.knowledgeBases.emptyRestrictedHint")} />
            </p>
          ) : (
            <div className="flex flex-col gap-block text-sm text-fg-muted sm:flex-row sm:items-center sm:justify-between">
              <span><MessageText text={t("upload.knowledgeBases.emptyHint")} /></span>
              {canManageKnowledgeBases ? (
                <ButtonLink
                  to={APP_ROUTES.knowledgeBases}
                  linkComponent={Link}
                  size="sm"
                  icon={Database}
                >
                  {t("upload.knowledgeBases.manage")}
                </ButtonLink>
              ) : null}
            </div>
          )}
          {/* 未選択のエラーを出している間は、同じ内容の案内を重ねない。 */}
          {hasKnowledgeBases && !missing ? (
            <p className="text-xs text-fg-muted">
              {selectedIds.length > 0
                ? t("upload.knowledgeBases.selected", { count: selectedIds.length })
                : required
                  ? t("upload.knowledgeBases.requiredHint")
                  : t("upload.knowledgeBases.defaultHint")}
            </p>
          ) : null}
          {missing ? (
            <FieldError
              id={errorId}
              message={t("upload.knowledgeBases.requiredError")}
            />
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

const STORAGE_NOTICE_CLASS =
  "flex flex-col gap-block rounded-md border border-border bg-surface px-card py-frame text-sm text-fg md:flex-row md:items-center md:justify-between";

function UploadStorageNotice() {
  const query = useUploadStorageSettings();

  // 読み込み中は案内と同じ枠・寸法の Skeleton で場所を取り、読み込み後に現れて下の欄を押し下げない。経過時間は
  // 同じ画面のナレッジベースの欄の読み込み中の表示が出すので、ここは形だけにする（#4649）。
  if (query.isPending) {
    return (
      <div className={STORAGE_NOTICE_CLASS} aria-hidden data-testid="upload-storage-notice-skeleton">
        <div className="flex items-start gap-action">
          <Skeleton className="h-9 w-9 shrink-0" />
          {/* 文字の行と同じ高さ（1lh）にする（見出しは text-sm、保存先は text-xs）。 */}
          <div className="min-w-0 flex-1 space-y-text">
            <Skeleton className="h-[1lh] w-48 max-w-full" />
            <div className="text-xs">
              <Skeleton className="h-[1lh] w-64 max-w-full" />
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (query.isError || !query.data) return null;

  return (
    <div className={STORAGE_NOTICE_CLASS}>
      <div className="flex items-start gap-action">
        <div data-surface-tint="info" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-info-subtle text-info-fg">
          {query.data.backend === "oci" ? (
            <Cloud size={20} aria-hidden />
          ) : (
            <HardDrive size={20} aria-hidden />
          )}
        </div>
        <div className="space-y-text">
          <p className="font-medium">
            {t("upload.storageNotice.title")}: {storageBackendLabel(query.data.backend)}
          </p>
          <p className="break-all text-xs text-fg-muted">
            {storageTarget(query.data)}
          </p>
        </div>
      </div>

    </div>
  );
}

function storageBackendLabel(backend: UploadStorageSettingsData["backend"]): string {
  return backend === "oci"
    ? t("settings.uploadStorage.backend.oci")
    : t("settings.uploadStorage.backend.local");
}

function storageTarget(settings: UploadStorageSettingsData): string {
  if (settings.backend === "oci") {
    return settings.object_storage_namespace && settings.object_storage_bucket
      ? `${settings.object_storage_namespace}/${settings.object_storage_bucket}`
      : t("upload.storageNotice.unset");
  }
  return settings.local_storage_dir || t("upload.storageNotice.unset");
}
