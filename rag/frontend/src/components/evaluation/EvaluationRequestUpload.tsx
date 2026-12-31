import { FileDropzone, FileImportIssues } from "@production-ready/system-settings";
import {
  Banner,
  Button,
  FormStatus,
  MessageText,
  PAGE_SIZE_OPTIONS,
  PagedDataTable,
  ProcessingIndicator,
} from "@production-ready/ui";
import { Download } from "lucide-react";

import type { EvaluationCase, EvaluationImportIssue, EvaluationImportResult, EvaluationImportRow } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useClientListPaging } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { paginationLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";

import { evaluationImportCounts, evaluationImportIssueLocation } from "./evaluation-input";

/** 評価リクエストの Excel のアップロードの欄の id（実行の検証でここへフォーカスを移す）。 */
export const EVALUATION_UPLOAD_ID = "evaluation-request-upload";

/**
 * 評価リクエストの Excel（#2065）: テンプレートのダウンロード、ファイルの選択（ドラッグ＆ドロップ・クリック・
 * キーボード）、検証中・検証の誤り（行・列・内容）・読み込んだケースのプレビューと件数。
 * 検証はファイルを選んだ時点で backend が行い（保存しない）、結果は親が持つ。
 */
export function EvaluationRequestUpload({
  fileName,
  result,
  validating,
  disabled,
  error,
  notice,
  maxRows,
  maxMegabytes,
  templateDownloading,
  templateError,
  onFile,
  onReject,
  onDownloadTemplate,
}: {
  /** 選んだファイルの名前（未選択は null）。 */
  fileName: string | null;
  result: EvaluationImportResult | null;
  validating: boolean;
  disabled: boolean;
  /** 欄の直下に出す誤り（未選択・形式・通信の失敗）。 */
  error: string | null;
  /** 検証の前提の案内（ナレッジベースが未選択・ナレッジベースを変えた）。 */
  notice: string | null;
  maxRows: number;
  maxMegabytes: number;
  templateDownloading: boolean;
  templateError: string | null;
  onFile: (file: File) => void;
  /** 選べないファイル（複数・形式違い）の理由。 */
  onReject: (message: string) => void;
  onDownloadTemplate: () => void;
}) {
  return (
    <div className="grid min-w-0 gap-2.5" data-testid="evaluation-request-upload">
      <FileDropzone
        id={EVALUATION_UPLOAD_ID}
        label={t("evaluation.import.label")}
        labelAside={
          <Button
            type="button"
            size="sm"
            variant="secondary"
            icon={Download}
            loading={templateDownloading}
            onClick={onDownloadTemplate}
          >
            {t("evaluation.import.template")}
          </Button>
        }
        hint={t("evaluation.input.description")}
        accept=".xlsx"
        formatLabel=".xlsx"
        maxRows={maxRows}
        maxBytes={maxMegabytes * 1024 * 1024}
        icon="spreadsheet"
        required
        selectedText={fileName ?? ""}
        errorText={error ?? ""}
        disabled={disabled}
        guide={<MessageText text={t("evaluation.import.templateHint")} />}
        dataTestId="evaluation-request"
        onReject={(reason) =>
          onReject(t(reason === "multiple-files" ? "evaluation.import.multiple" : "evaluation.import.invalidType"))
        }
        onFiles={([file]) => {
          if (file) onFile(file);
        }}
      />
      {templateError ? <FormStatus tone="danger" message={templateError} /> : null}

      {notice ? <Banner severity="info">{notice}</Banner> : null}
      {validating ? (
        // ファイルの検証（構造・ファイル名の照合）の間。結果はこの欄の直下に出す（messaging.md §10）。
        <ProcessingIndicator
          active
          label={t("evaluation.import.validating")}
          operationKey="evaluation-import"
          placement="action"
          testId="evaluation-import-processing"
        />
      ) : result ? (
        <EvaluationImportSummary result={result} />
      ) : null}
    </div>
  );
}

/** 共有の誤りの表に渡す形。 */
function fileImportIssues(issues: readonly EvaluationImportIssue[]) {
  return issues.map((issue) => ({ location: evaluationImportIssueLocation(issue), message: issue.message }));
}

/**
 * 検証の結果。誤りがあれば行・列・内容の表、無ければ件数と読み込んだケースのプレビュー。
 * 警告（#2086。形式に合わない位置・同じ名前の文書）は、評価できる状態のまま表で出す。
 */
function EvaluationImportSummary({ result }: { result: EvaluationImportResult }) {
  if (result.error_count > 0) {
    return (
      <div className="grid min-w-0 gap-2" data-testid="evaluation-import-errors">
        <FileImportIssues
          fileName={result.file_name}
          issues={fileImportIssues(result.errors)}
          count={result.error_count}
          hint={t("evaluation.import.fixErrors")}
        />
      </div>
    );
  }
  const counts = evaluationImportCounts(result);
  const warnings = result.warnings ?? [];
  const warningCount = result.warning_count ?? warnings.length;
  return (
    <div className="grid min-w-0 gap-2" data-testid="evaluation-import-ready">
      <div className="grid gap-0.5">
        <FormStatus
          tone="success"
          message={t("evaluation.import.ready", { file: result.file_name, total: counts.total })}
        />
        <p className="tnum text-xs text-fg-muted">{t("evaluation.import.readyDetail", counts)}</p>
        {result.source_workbook_id ? (
          <p className="text-xs text-fg-muted" data-testid="evaluation-import-stored">
            {t("evaluation.import.storedNotice")}
          </p>
        ) : null}
      </div>
      {warningCount > 0 ? (
        <div className="grid min-w-0 gap-2" data-testid="evaluation-import-warnings">
          <FileImportIssues
            fileName={result.file_name}
            issues={fileImportIssues(warnings)}
            count={warningCount}
            severity="warning"
            hint={t("evaluation.import.warningsHint")}
          />
        </div>
      ) : null}
      <EvaluationImportPreview rows={result.rows} cases={result.cases} />
    </div>
  );
}

function EvaluationImportPreview({ rows, cases }: { rows: EvaluationImportRow[]; cases: EvaluationCase[] }) {
  const answers = new Map(cases.map(item => [item.id, item.standard_answer]));
  const paging = useClientListPaging(
    "evaluation.previewPaging",
    `${rows.length}:${rows[0]?.case_id ?? ""}:${rows.at(-1)?.case_id ?? ""}`
  );
  return (
    <PagedDataTable<EvaluationImportRow>
      viewport="bounded"
      paginationLabels={paginationLabels()}
      {...paging}
      pageSizeOptions={PAGE_SIZE_OPTIONS}
      paginationAriaLabel={t("evaluation.import.paginationLabel")}
      rows={rows}
      getRowKey={(row) => row.case_id}
      scrollAriaLabel={t("evaluation.import.previewLabel")}
      scrollTestId="evaluation-import-preview"
      paginationTestId="evaluation-import-pagination"
      // 取り込む前の行のプレビュー（元の表の列を見比べる）なので、狭い画面でも横にスクロールさせる（#6297）。
      horizontalScroll
      tableClassName="w-full min-w-[90rem] text-sm"
      columns={[
        {
          key: "row",
          header: t("evaluation.import.column.row"),
          className: "tnum whitespace-nowrap text-fg-muted",
          render: (row) => row.row,
        },
        {
          key: "question",
          header: t("evaluation.import.column.question"),
          rowHeader: true,
          className: "min-w-[10rem] break-words font-medium text-fg",
          render: (row) => row.question,
        },
        {
          key: "evidence",
          header: t("evaluation.import.column.evidence"),
          className: "min-w-[12rem] break-words text-xs text-fg-muted",
          render: (row) =>
            row.evidence.length ? (
              <ul className="grid gap-0.5">
                {row.evidence.map((line, index) => (
                  <li key={`${index}:${line}`} className="break-all">
                    {line}
                  </li>
                ))}
              </ul>
            ) : (
              t("evaluation.import.noEvidenceUnanswerable")
            ),
        },
        {
          key: "standard_answer",
          header: t("evaluation.import.column.standardAnswer"),
          className: "min-w-[16rem] whitespace-pre-wrap break-words text-xs text-fg-muted",
          render: row => answers.get(row.case_id) ?? row.standard_answer_preview ?? "—",
        },
        // 任意の列は、書いた行があるときだけ出す（#7147）。
        ...(rows.some(row => row.expected_verdict) ? [{
          key: "expected_verdict",
          header: t("evaluation.import.column.verdict"),
          className: "min-w-[6rem] break-words text-xs text-fg-muted",
          render: (row: EvaluationImportRow) => row.expected_verdict || "—",
        }] : []),
      ]}
    />
  );
}
